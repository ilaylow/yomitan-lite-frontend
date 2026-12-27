// Teacher mode: minimalist Japanese UI rendered into #teacherApp.
// State machine: students-list → student-detail → deck-detail → add-word

import { authFetch, getStoredEmail } from "./auth.js";

// Mirrors MAX_STUDENTS_PER_TEACHER in the backend. Kept in sync manually —
// if the backend bumps this, bump it here too.
const MAX_STUDENTS_PER_TEACHER = 15;

//   students-list → student-detail (decks for student X) → deck-detail (words) → add-word

const TEACHER_PAGE_SIZE = 10;

const teacherState = {
  view: "students",          // 'students' | 'student' | 'deck' | 'addWord'
  studentEmail: null,
  showAllDecks: false,       // toggle on student view: false = assigned-only, true = also student-owned
  deck: null,                // { id, name, owner_email }
  addedThisSession: [],      // running list shown on add-word view
  studentsPage: 1,
  decksPage: 1,
  studentTags: [],           // student's own tags (only shown when showAllDecks)
  teacherTags: [],           // teacher's own tags (always shown)
  includeTag: null,          // single-select: tag id to require (any owner)
  excludeTags: new Set(),    // multi-select: tag ids to hide (any owner)
  deckSearchQuery: "",       // free-text name filter on deck list
  activeStudent: null,       // {email, name} — displayed as a banner on student/deck/addWord views
  studentScoresMap: null,    // Map<deckId, score> for the active student; loaded with the deck list
};

function paginate(rows, page, pageSize = TEACHER_PAGE_SIZE) {
  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = (safePage - 1) * pageSize;
  return { items: rows.slice(start, start + pageSize), page: safePage, totalPages, total };
}

function paginationHTML(page, totalPages, idPrefix) {
  if (totalPages <= 1) return "";
  return `
    <div class="teacher-pagination">
      <button class="teacher-page-btn" id="${idPrefix}Prev" ${page <= 1 ? "disabled" : ""}>← 前へ</button>
      <span class="teacher-page-info">${page} / ${totalPages}</span>
      <button class="teacher-page-btn" id="${idPrefix}Next" ${page >= totalPages ? "disabled" : ""}>次へ →</button>
    </div>
  `;
}

function wirePagination(idPrefix, totalPages, onChange) {
  const prev = document.getElementById(`${idPrefix}Prev`);
  const next = document.getElementById(`${idPrefix}Next`);
  prev?.addEventListener("click", () => onChange(-1));
  next?.addEventListener("click", () => onChange(+1));
}

export function enterTeacherMode() {
  document.getElementById("studentApp").classList.add("hidden");
  document.getElementById("authBar").classList.remove("hidden");
  document.getElementById("historySidebar")?.classList.add("hidden");
  document.getElementById("homeLink")?.classList.remove("hidden");
  const root = document.getElementById("teacherApp");
  root.classList.remove("hidden");
  teacherState.studentsPage = 1;
  teacherState.decksPage = 1;
  renderTeacherView();
}

function renderTeacherView() {
  switch (teacherState.view) {
    case "students":  return renderTeacherStudents();
    case "student":   return renderTeacherStudentDetail();
    case "deck":      return renderTeacherDeckDetail();
    case "addWord":   return renderTeacherAddWord();
  }
}

function teacherHeader({ title, backTo, subtitle }) {
  const back = backTo
    ? `<button class="teacher-back-btn" id="teacherBackBtn">← 戻る</button>`
    : "";
  const sub = subtitle ? `<span class="teacher-subtitle">${subtitle}</span>` : "";
  return `
    <div class="teacher-header">
      ${back}
      <h1 class="teacher-title">${title}</h1>
      ${sub}
    </div>
  `;
}

function wireBackButton(handler) {
  document.getElementById("teacherBackBtn")?.addEventListener("click", handler);
}

// ── Students list ────────────────────────────────────────────────────────────

async function renderTeacherStudents() {
  const root = document.getElementById("teacherApp");
  root.innerHTML = `
    ${teacherHeader({ title: "生徒一覧" })}
    <div id="teacherStudentsList" class="teacher-list">
      <div class="teacher-empty">読み込み中...</div>
    </div>
    <div class="teacher-section">
      <div class="teacher-section-title-row">
        <span class="teacher-section-title">新しい生徒を追加</span>
        <span id="teacherStudentCount" class="teacher-cap-counter"></span>
      </div>
      <div class="teacher-form-row">
        <label class="teacher-form-label">名前</label>
        <input type="text" id="teacherAddStudentName" class="teacher-form-input" placeholder="生徒の名前" autocomplete="off" />
      </div>
      <div class="teacher-form-row">
        <label class="teacher-form-label">メールアドレス</label>
        <input type="email" id="teacherAddStudentEmail" class="teacher-form-input" placeholder="student@example.com" autocomplete="off" />
      </div>
      <button class="teacher-primary-btn" id="teacherAddStudentBtn">追加</button>
      <div class="teacher-error hidden" id="teacherAddStudentError"></div>
    </div>
  `;

  await loadTeacherStudents();

  document.getElementById("teacherAddStudentBtn").addEventListener("click", async () => {
    const email = document.getElementById("teacherAddStudentEmail").value.trim();
    const name = document.getElementById("teacherAddStudentName").value.trim();
    const errEl = document.getElementById("teacherAddStudentError");
    errEl.classList.add("hidden");
    if (!email || !name) {
      errEl.textContent = "名前とメールアドレスの両方を入力してください";
      errEl.classList.remove("hidden");
      return;
    }
    const res = await authFetch("/yomitan/api/teacher/students", {
      method: "POST",
      body: JSON.stringify({ student_email: email, student_name: name }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      // Map common backend errors to Japanese.
      const map = {
        "Student not found": "この生徒は登録されていません（先にログインしてもらってください）",
        "Target user is not a student": "このユーザーは生徒ではありません",
        "Student already has a teacher": "この生徒は既に他の先生に登録されています",
        "Cannot link self": "自分自身は登録できません",
        "student_email required": "メールアドレスが必要です",
        [`Teacher cap of ${MAX_STUDENTS_PER_TEACHER} students reached`]:
          `上限の${MAX_STUDENTS_PER_TEACHER}人に達しました`,
      };
      errEl.textContent = map[err.error] || err.error || "追加できませんでした";
      errEl.classList.remove("hidden");
      return;
    }
    document.getElementById("teacherAddStudentEmail").value = "";
    document.getElementById("teacherAddStudentName").value = "";
    await loadTeacherStudents();
  });
}

function updateStudentCountUI(count) {
  const counterEl = document.getElementById("teacherStudentCount");
  const addBtn = document.getElementById("teacherAddStudentBtn");
  if (counterEl) {
    counterEl.textContent = `${count} / ${MAX_STUDENTS_PER_TEACHER} 生徒`;
    counterEl.classList.toggle("cap-reached", count >= MAX_STUDENTS_PER_TEACHER);
  }
  if (addBtn) {
    const atCap = count >= MAX_STUDENTS_PER_TEACHER;
    addBtn.disabled = atCap;
    addBtn.title = atCap ? `上限の${MAX_STUDENTS_PER_TEACHER}人に達しました` : "";
  }
}

async function loadTeacherStudents() {
  const listEl = document.getElementById("teacherStudentsList");
  // Clear any stale pagination from a previous render.
  listEl.nextElementSibling?.classList.contains("teacher-pagination") && listEl.nextElementSibling.remove();
  const res = await authFetch("/yomitan/api/teacher/students");
  if (!res.ok) {
    listEl.innerHTML = `<div class="teacher-empty">読み込みに失敗しました</div>`;
    return;
  }
  const { students } = await res.json();
  updateStudentCountUI(students.length);
  if (students.length === 0) {
    listEl.innerHTML = `<div class="teacher-empty">まだ生徒がいません</div>`;
    return;
  }
  const { items, page, totalPages } = paginate(students, teacherState.studentsPage);
  listEl.innerHTML = items.map((s) => `
    <div class="teacher-list-item" data-email="${s.student_email}" data-name="${s.display_name || ""}" data-status="${s.status || "enrolled"}">
      <div>
        <div class="teacher-list-item-main">${s.display_name || s.student_email}</div>
        ${s.display_name ? `<div class="teacher-list-item-sub">${s.student_email}</div>` : ""}
      </div>
      <div class="teacher-list-item-right">
        <span class="student-status-pill student-status-${s.status || "enrolled"}">
          ${s.status === "invited" ? "Invited" : "Enrolled"}
        </span>
        <button class="teacher-unenroll-btn" data-email="${s.student_email}" data-name="${s.display_name || s.student_email}" title="登録解除">×</button>
      </div>
    </div>
  `).join("");
  listEl.querySelectorAll(".teacher-list-item").forEach((item) => {
    item.addEventListener("click", (e) => {
      if (e.target.closest(".teacher-unenroll-btn")) return;
      // Invited students have no data yet — clicking is a no-op.
      if (item.dataset.status === "invited") return;
      teacherState.view = "student";
      teacherState.studentEmail = item.dataset.email;
      teacherState.activeStudent = {
        email: item.dataset.email,
        name: item.dataset.name || item.dataset.email,
      };
      teacherState.showAllDecks = false;
      teacherState.decksPage = 1;
      teacherState.includeTag = null;
      teacherState.excludeTags = new Set();
      teacherState.studentTags = [];
      teacherState.deckSearchQuery = "";
      teacherState.studentScoresMap = null;
      renderTeacherView();
    });
  });
  listEl.querySelectorAll(".teacher-unenroll-btn").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const email = btn.dataset.email;
      const name = btn.dataset.name;
      if (!confirm(`${name} の登録を解除しますか？\n（割り当て済みのデッキへのアクセスは取り消されません）`)) return;
      const res = await authFetch(`/yomitan/api/teacher/students/${encodeURIComponent(email)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(err.error || "登録解除に失敗しました");
        return;
      }
      await loadTeacherStudents();
    });
  });

  listEl.insertAdjacentHTML("afterend", paginationHTML(page, totalPages, "teacherStudents"));
  wirePagination("teacherStudents", totalPages, (delta) => {
    teacherState.studentsPage = page + delta;
    listEl.nextElementSibling?.remove();
    loadTeacherStudents();
  });
}

// ── Student detail (decks for this student) ─────────────────────────────────

async function renderTeacherStudentDetail() {
  const root = document.getElementById("teacherApp");
  const email = teacherState.studentEmail;

  // Fetch student tags upfront for the filter bars.
  if (teacherState.studentTags.length === 0) {
    const tagsRes = await authFetch(`/yomitan/api/teacher/students/${encodeURIComponent(email)}/tags`);
    if (tagsRes.ok) {
      const { tags } = await tagsRes.json();
      teacherState.studentTags = tags || [];
    }
  }
  // Fetch teacher's own tags (always re-fetch — they can be created from here).
  {
    const tagsRes = await authFetch("/yomitan/api/tags");
    if (tagsRes.ok) {
      const { tags } = await tagsRes.json();
      teacherState.teacherTags = tags || [];
    }
  }

  // Show teacher tags always; mix in student tags only when student decks
  // are also visible (otherwise filtering by student tags can't match anything).
  const visibleTags = teacherState.showAllDecks
    ? [...teacherState.teacherTags, ...teacherState.studentTags]
    : teacherState.teacherTags;
  // De-duplicate by id in case of overlap.
  const seen = new Set();
  const uniqueTags = visibleTags.filter((t) => (seen.has(t.id) ? false : seen.add(t.id)));

  const tagButtons = (cls) => uniqueTags.length
    ? uniqueTags.map((t) => `
        <button class="tag-filter-btn ${cls}" data-tag-id="${t.id}" style="--tag-color: ${t.color}">${t.name}</button>
      `).join("")
    : `<span class="tag-filter-empty">タグがありません</span>`;

  const studentName = teacherState.activeStudent?.name || email;
  root.innerHTML = `
    ${teacherHeader({ title: studentName, backTo: true, subtitle: "生徒のデッキ" })}
    <div class="teacher-toggle-row">
      <label>
        <input type="checkbox" id="teacherDecksToggle" ${teacherState.showAllDecks ? "" : "checked"} />
        自分が割り当てたデッキのみ表示
      </label>
    </div>
    <div class="teacher-search-row">
      <input type="text" id="teacherDeckSearch" class="teacher-search-input"
             placeholder="デッキ名で検索…" value="${teacherState.deckSearchQuery.replace(/"/g, "&quot;")}" />
    </div>
    <div class="teacher-filter-row">
      <div class="teacher-filter-label">
        タグで絞り込み
        <button class="teacher-inline-btn" id="teacherNewTagBtn" title="新しいタグを作成">+ 新しいタグ</button>
      </div>
      <div class="tag-filter-bar" id="teacherIncludeTagBar">${tagButtons("")}</div>
    </div>
    <div class="teacher-filter-row">
      <div class="teacher-filter-label">タグで除外</div>
      <div class="tag-filter-bar" id="teacherExcludeTagBar">${tagButtons("tag-exclude-btn")}</div>
    </div>
    <div id="teacherDecksList" class="teacher-list">
      <div class="teacher-empty">読み込み中...</div>
    </div>
    <div class="teacher-section">
      <button class="teacher-primary-btn" id="teacherNewDeckBtn">+ 新しいデッキを作成</button>
    </div>
  `;

  // Unified tag-filter wiring (include + exclude over the visibleTags set).
  document.querySelectorAll("#teacherIncludeTagBar .tag-filter-btn").forEach((b) => {
    if (Number(b.dataset.tagId) === teacherState.includeTag) b.classList.add("active");
    b.addEventListener("click", () => {
      const tagId = Number(b.dataset.tagId);
      if (teacherState.includeTag === tagId) {
        teacherState.includeTag = null;
        b.classList.remove("active");
      } else {
        teacherState.includeTag = tagId;
        document.querySelectorAll("#teacherIncludeTagBar .tag-filter-btn").forEach((x) => x.classList.remove("active"));
        b.classList.add("active");
      }
      teacherState.decksPage = 1;
      loadTeacherStudentDecks();
    });
  });

  document.querySelectorAll("#teacherExcludeTagBar .tag-exclude-btn").forEach((b) => {
    if (teacherState.excludeTags.has(Number(b.dataset.tagId))) b.classList.add("active");
    b.addEventListener("click", () => {
      const tagId = Number(b.dataset.tagId);
      if (teacherState.excludeTags.has(tagId)) {
        teacherState.excludeTags.delete(tagId);
        b.classList.remove("active");
      } else {
        teacherState.excludeTags.add(tagId);
        b.classList.add("active");
      }
      teacherState.decksPage = 1;
      loadTeacherStudentDecks();
    });
  });

  // Search input — debounce so we don't spam reloads on every keystroke.
  const searchInput = document.getElementById("teacherDeckSearch");
  let searchDebounce;
  searchInput.addEventListener("input", (e) => {
    teacherState.deckSearchQuery = e.target.value;
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => {
      teacherState.decksPage = 1;
      loadTeacherStudentDecks();
    }, 180);
  });

  // "+ New tag" button — minimal prompt for now.
  document.getElementById("teacherNewTagBtn").addEventListener("click", async () => {
    const name = prompt("タグ名を入力してください:");
    if (!name || !name.trim()) return;
    const res = await authFetch("/yomitan/api/tags", {
      method: "POST",
      body: JSON.stringify({ name: name.trim() }),
    });
    if (!res.ok) {
      alert("タグの作成に失敗しました");
      return;
    }
    teacherState.teacherTags = [];
    renderTeacherStudentDetail();
  });

  wireBackButton(() => {
    teacherState.view = "students";
    teacherState.activeStudent = null;
    renderTeacherView();
  });

  document.getElementById("teacherDecksToggle").addEventListener("change", (e) => {
    teacherState.showAllDecks = !e.target.checked;
    teacherState.decksPage = 1;
    // Clear active filter if its tag is no longer in the visible set, to avoid
    // a silent "no results" state when toggling off student decks.
    const visibleIds = new Set(
      (teacherState.showAllDecks
        ? [...teacherState.teacherTags, ...teacherState.studentTags]
        : teacherState.teacherTags
      ).map((t) => t.id),
    );
    if (teacherState.includeTag != null && !visibleIds.has(teacherState.includeTag)) {
      teacherState.includeTag = null;
    }
    for (const id of [...teacherState.excludeTags]) {
      if (!visibleIds.has(id)) teacherState.excludeTags.delete(id);
    }
    renderTeacherStudentDetail();
  });

  document.getElementById("teacherNewDeckBtn").addEventListener("click", async () => {
    const name = prompt("デッキ名を入力してください:");
    if (!name || !name.trim()) return;
    const createRes = await authFetch("/yomitan/api/decks", {
      method: "POST",
      body: JSON.stringify({ name: name.trim() }),
    });
    if (!createRes.ok) {
      const err = await createRes.json().catch(() => ({}));
      alert(err.error || "デッキを作成できませんでした");
      return;
    }
    const { deck } = await createRes.json();
    // Auto-assign to the student
    const assignRes = await authFetch(`/yomitan/api/decks/${deck.id}/assign`, {
      method: "POST",
      body: JSON.stringify({ user_email: email, access_type: "assigned" }),
    });
    if (!assignRes.ok) {
      const err = await assignRes.json().catch(() => ({}));
      alert(err.error || "割り当てに失敗しました");
      return;
    }
    // Jump straight into add-word for the new deck
    teacherState.view = "addWord";
    teacherState.deck = { id: deck.id, name: deck.name, owner_email: deck.user_email };
    teacherState.addedThisSession = [];
    renderTeacherView();
  });

  await loadTeacherStudentDecks();
}

async function loadTeacherStudentDecks() {
  const listEl = document.getElementById("teacherDecksList");
  const email = teacherState.studentEmail;
  listEl.innerHTML = `<div class="teacher-empty">読み込み中...</div>`;

  // Load student's latest scores once per student-detail visit; key by deck_id for O(1) lookup.
  if (!teacherState.studentScoresMap) {
    const scoresRes = await authFetch(`/yomitan/api/teacher/students/${encodeURIComponent(email)}/quiz-scores/latest`);
    teacherState.studentScoresMap = new Map();
    if (scoresRes.ok) {
      const { scores } = await scoresRes.json();
      for (const s of scores || []) teacherState.studentScoresMap.set(s.deck_id, s);
    }
  }

  const me = getStoredEmail();

  // 1. Get student's owned decks (always fetched; teacher's view of those is read-only)
  const studentDecksRes = await authFetch(`/yomitan/api/teacher/students/${encodeURIComponent(email)}/decks`);
  if (!studentDecksRes.ok) {
    listEl.innerHTML = `<div class="teacher-empty">読み込みに失敗しました</div>`;
    return;
  }
  const studentDecks = (await studentDecksRes.json()).decks || [];

  // 2. Get all decks I own, then for each check if it's assigned to this student.
  const myDecksRes = await authFetch("/yomitan/api/decks");
  if (!myDecksRes.ok) {
    listEl.innerHTML = `<div class="teacher-empty">読み込みに失敗しました</div>`;
    return;
  }
  const myDecks = ((await myDecksRes.json()).decks || []).filter((d) => d.owned);
  // Preserve myDecks' created_at-desc order — return values from the map so
  // Promise.all keeps positional order instead of accumulating via .push() in
  // completion order (which produced an effectively random sort).
  const assignedToStudent = (
    await Promise.all(myDecks.map(async (d) => {
      const r = await authFetch(`/yomitan/api/decks/${d.id}/assignments`);
      if (!r.ok) return null;
      const { assignments } = await r.json();
      return assignments.some((a) => a.user_email === email)
        ? { ...d, source: "owned" }
        : null;
    }))
  ).filter(Boolean);

  // Clear any stale pagination from a previous render.
  listEl.nextElementSibling?.classList.contains("teacher-pagination") && listEl.nextElementSibling.remove();

  const allRows = teacherState.showAllDecks
    ? [...assignedToStudent, ...studentDecks.map((d) => ({ ...d, source: "student" }))]
    : assignedToStudent;

  const tagFilterActive =
    teacherState.includeTag != null || teacherState.excludeTags.size > 0;
  const searchQuery = teacherState.deckSearchQuery.trim().toLowerCase();

  // Tags fetch: when a tag filter is active, we need tags for ALL rows to
  // filter accurately. Otherwise just the page we're about to show.
  const deckTagsMap = new Map();
  if (tagFilterActive) {
    await Promise.all(allRows.map(async (d) => {
      const r = await authFetch(`/yomitan/api/decks/${d.id}/tags`);
      deckTagsMap.set(d.id, r.ok ? ((await r.json()).tags || []) : []);
    }));
  }

  // Apply name search + unified include/exclude tag filter.
  const rows = allRows.filter((d) => {
    if (searchQuery && !d.name.toLowerCase().includes(searchQuery)) return false;
    if (!tagFilterActive) return true;
    const tagIds = (deckTagsMap.get(d.id) || []).map((t) => t.id);
    if (teacherState.includeTag != null && !tagIds.includes(teacherState.includeTag)) return false;
    if ([...teacherState.excludeTags].some((id) => tagIds.includes(id))) return false;
    return true;
  });

  if (rows.length === 0) {
    listEl.innerHTML = `<div class="teacher-empty">${
      searchQuery || tagFilterActive
        ? "フィルターに一致するデッキがありません"
        : teacherState.showAllDecks ? "デッキがありません" : "割り当てたデッキがありません"
    }</div>`;
    return;
  }

  const { items, page, totalPages } = paginate(rows, teacherState.decksPage);

  // Fetch tags for any page rows not already cached.
  await Promise.all(items.map(async (d) => {
    if (deckTagsMap.has(d.id)) return;
    const r = await authFetch(`/yomitan/api/decks/${d.id}/tags`);
    deckTagsMap.set(d.id, r.ok ? ((await r.json()).tags || []) : []);
  }));

  listEl.innerHTML = items.map((d) => {
    const tags = deckTagsMap.get(d.id) || [];
    const isOwned = d.source === "owned";
    // On teacher-owned decks, render an × on each pill to remove the tag,
    // plus a "+ タグ" button at the end of the row to attach one.
    const tagPills = tags.map((t) => {
      const removeBtn = isOwned
        ? `<button class="teacher-tag-remove" data-deck-id="${d.id}" data-tag-id="${t.id}" title="タグを削除">×</button>`
        : "";
      return `<span class="teacher-tag-pill" style="--tag-color: ${t.color}">${t.name}${removeBtn}</span>`;
    }).join("");
    const addTagBtn = isOwned
      ? `<button class="teacher-add-tag-btn" data-deck-id="${d.id}">+ タグ</button>`
      : "";
    const tagsRow = (tags.length || isOwned)
      ? `<div class="teacher-list-item-tags">${tagPills}${addTagBtn}</div>`
      : "";
    const score = teacherState.studentScoresMap?.get(d.id);
    const scorePill = score
      ? `<span class="teacher-score-pill" title="生徒の最新スコア">読み ${Math.round((score.reading_score / score.total) * 100)}% ・ 意味 ${Math.round((score.meaning_score / score.total) * 100)}%</span>`
      : `<span class="teacher-score-pill teacher-score-none">未受験</span>`;
    const deleteBtn = isOwned
      ? `<button class="teacher-unenroll-btn teacher-delete-deck-btn" data-deck-id="${d.id}" data-name="${d.name}" title="デッキを削除">×</button>`
      : "";
    return `
    <div class="teacher-list-item" data-deck-id="${d.id}" data-owner="${d.owner_email}" data-name="${d.name}" data-source="${d.source}">
      <div>
        <div class="teacher-list-item-main">${d.name}</div>
        <div class="teacher-list-item-sub">${d.word_count}語 ・ ${isOwned ? "割り当て済み" : "生徒のデッキ"} ・ ${scorePill}</div>
        ${tagsRow}
      </div>
      ${deleteBtn}
    </div>
  `;
  }).join("");

  // Per-deck "+ タグ" picker — opens an inline list of teacher tags not yet attached.
  listEl.querySelectorAll(".teacher-add-tag-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const deckId = Number(btn.dataset.deckId);
      document.querySelectorAll(".teacher-tag-picker").forEach((p) => p.remove());
      const attachedIds = new Set((deckTagsMap.get(deckId) || []).map((t) => t.id));
      const available = teacherState.teacherTags.filter(
        (t) => !attachedIds.has(t.id) && t.user_email === getStoredEmail(),
      );
      const picker = document.createElement("div");
      picker.className = "teacher-tag-picker";
      picker.innerHTML = available.length
        ? available.map((t) => `<button class="teacher-tag-pick-btn" style="--tag-color: ${t.color}" data-tag-id="${t.id}">${t.name}</button>`).join("")
        : `<span class="tag-filter-empty">追加できるタグがありません</span>`;
      btn.parentElement.appendChild(picker);
      picker.querySelectorAll(".teacher-tag-pick-btn").forEach((pickBtn) => {
        pickBtn.addEventListener("click", async (ev) => {
          ev.stopPropagation();
          const tagId = Number(pickBtn.dataset.tagId);
          const res = await authFetch(`/yomitan/api/decks/${deckId}/tags`, {
            method: "POST",
            body: JSON.stringify({ tagId }),
          });
          if (res.ok) loadTeacherStudentDecks();
        });
      });

      // Close on click outside the picker. setTimeout so the current click
      // that opened it doesn't immediately trigger the close.
      setTimeout(() => {
        document.addEventListener("click", function closer(e) {
          if (!picker.contains(e.target) && e.target !== btn) {
            picker.remove();
            document.removeEventListener("click", closer);
          }
        });
      }, 0);
    });
  });

  // Per-pill remove (×) — teacher removes their tag from a deck they own.
  listEl.querySelectorAll(".teacher-tag-remove").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const { deckId, tagId } = btn.dataset;
      const res = await authFetch(`/yomitan/api/decks/${deckId}/tags/${tagId}`, { method: "DELETE" });
      if (res.ok) loadTeacherStudentDecks();
    });
  });

  listEl.querySelectorAll(".teacher-list-item").forEach((item) => {
    item.addEventListener("click", (e) => {
      if (e.target.closest(".teacher-delete-deck-btn")) return;
      teacherState.view = "deck";
      teacherState.deck = {
        id: Number(item.dataset.deckId),
        name: item.dataset.name,
        owner_email: item.dataset.owner,
        source: item.dataset.source,
      };
      renderTeacherView();
    });
  });

  listEl.querySelectorAll(".teacher-delete-deck-btn").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const deckId = btn.dataset.deckId;
      const name = btn.dataset.name;
      if (!confirm(`「${name}」を削除しますか？\nこのデッキ内のすべての単語の関連付けが削除されます。`)) return;
      const res = await authFetch(`/yomitan/api/decks/${deckId}`, { method: "DELETE" });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(err.error || "削除に失敗しました");
        return;
      }
      // Reload to refresh pagination/counts; also bust the score cache for this student.
      teacherState.studentScoresMap = null;
      loadTeacherStudentDecks();
    });
  });

  listEl.insertAdjacentHTML("afterend", paginationHTML(page, totalPages, "teacherDecks"));
  wirePagination("teacherDecks", totalPages, (delta) => {
    teacherState.decksPage = page + delta;
    loadTeacherStudentDecks();
  });
}

// ── Deck detail (list words in the deck) ────────────────────────────────────

async function renderTeacherDeckDetail() {
  const root = document.getElementById("teacherApp");
  const { id, name, source } = teacherState.deck;
  const isOwned = source === "owned";

  // Fetch tags + the student's latest score for this deck in parallel.
  const [tagsRes, scoreRes] = await Promise.all([
    authFetch(`/yomitan/api/decks/${id}/tags`),
    authFetch(`/yomitan/api/teacher/students/${encodeURIComponent(teacherState.studentEmail)}/decks/${id}/quiz-score`),
  ]);
  const deckTags = tagsRes.ok ? ((await tagsRes.json()).tags || []) : [];
  const score = scoreRes.ok ? (await scoreRes.json()).score : null;

  const tagsHTML = deckTags.length
    ? `<div class="teacher-list-item-tags">${deckTags.map((t) => `<span class="teacher-tag-pill" style="--tag-color: ${t.color}">${t.name}</span>`).join("")}</div>`
    : "";

  const scoreHTML = score
    ? `<div class="teacher-score-card">
         <div class="teacher-score-card-title">生徒の最新スコア</div>
         <div class="teacher-score-row"><span>読み</span><strong>${score.reading_score} / ${score.total} (${Math.round((score.reading_score / score.total) * 100)}%)</strong></div>
         <div class="teacher-score-row"><span>意味</span><strong>${score.meaning_score} / ${score.total} (${Math.round((score.meaning_score / score.total) * 100)}%)</strong></div>
       </div>`
    : `<div class="teacher-score-card teacher-score-empty">生徒はまだこのデッキで問題を解いていません</div>`;

  root.innerHTML = `
    ${teacherHeader({ title: name, backTo: true, subtitle: teacherState.activeStudent?.name || teacherState.studentEmail })}
    ${tagsHTML}
    ${scoreHTML}
    <div id="teacherDeckWords" class="teacher-list">
      <div class="teacher-empty">読み込み中...</div>
    </div>
    ${isOwned ? `
      <div class="teacher-section">
        <div class="teacher-actions">
          <button class="teacher-primary-btn" id="teacherAddWordBtn">+ 単語を追加</button>
          <button class="teacher-danger-btn" id="teacherDeleteDeckBtn">デッキを削除</button>
        </div>
      </div>
    ` : ""}
  `;

  wireBackButton(() => {
    teacherState.view = "student";
    renderTeacherView();
  });

  document.getElementById("teacherAddWordBtn")?.addEventListener("click", () => {
    teacherState.view = "addWord";
    teacherState.addedThisSession = [];
    renderTeacherView();
  });

  document.getElementById("teacherDeleteDeckBtn")?.addEventListener("click", async () => {
    if (!confirm(`「${name}」を削除しますか？\nこのデッキ内のすべての単語の関連付けが削除されます。`)) return;
    const res = await authFetch(`/yomitan/api/decks/${id}`, { method: "DELETE" });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      alert(err.error || "削除に失敗しました");
      return;
    }
    teacherState.view = "student";
    renderTeacherView();
  });

  // Fetch words via the word-results endpoint so we get the student's per-word
  // right/wrong overlay for free in the same call.
  const res = await authFetch(
    `/yomitan/api/teacher/students/${encodeURIComponent(teacherState.studentEmail)}/decks/${id}/word-results`,
  );
  const listEl = document.getElementById("teacherDeckWords");
  if (!res.ok) {
    listEl.innerHTML = `<div class="teacher-empty">読み込みに失敗しました</div>`;
    return;
  }
  const { results: words } = await res.json();
  if (words.length === 0) {
    listEl.innerHTML = `<div class="teacher-empty">まだ単語がありません</div>`;
    return;
  }
  // ✓ / ✗ / — (— means the student hasn't attempted this word yet)
  const mark = (v) =>
    v === 1 ? `<span class="teacher-mark-correct">✓</span>` :
    v === 0 ? `<span class="teacher-mark-incorrect">✗</span>` :
              `<span class="teacher-mark-pending">—</span>`;
  listEl.innerHTML = words.map((w) => `
    <div class="teacher-list-item" data-word-id="${w.word_id}" data-term="${w.term}" style="cursor: default">
      <div>
        <div class="teacher-list-item-main">${w.term} <span style="color:#888;font-size:0.85em">[${w.reading}]</span></div>
        <div class="teacher-list-item-sub">${w.glossary.slice(0, 3).join(" / ")}${w.dictionary === "custom" ? " ・ カスタム" : ""}</div>
        <div class="teacher-word-marks">
          <span class="teacher-word-mark"><span class="teacher-mark-label">意味</span> ${mark(w.meaning_correct)}</span>
          <span class="teacher-word-mark"><span class="teacher-mark-label">読み</span> ${mark(w.reading_correct)}</span>
        </div>
      </div>
      ${isOwned ? `<button class="teacher-unenroll-btn" data-word-id="${w.word_id}" data-term="${w.term}" title="削除">×</button>` : ""}
    </div>
  `).join("");

  if (isOwned) {
    listEl.querySelectorAll(".teacher-unenroll-btn").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const wordId = btn.dataset.wordId;
        const term = btn.dataset.term;
        if (!confirm(`「${term}」をデッキから削除しますか？`)) return;
        const res = await authFetch(`/yomitan/api/decks/${id}/words/${wordId}`, {
          method: "DELETE",
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          alert(err.error || "削除に失敗しました");
          return;
        }
        btn.closest(".teacher-list-item").remove();
        if (listEl.querySelectorAll(".teacher-list-item").length === 0) {
          listEl.innerHTML = `<div class="teacher-empty">まだ単語がありません</div>`;
        }
      });
    });
  }
}

// ── Add word to deck (dictionary lookup + manual fallback) ──────────────────

async function renderTeacherAddWord() {
  const root = document.getElementById("teacherApp");
  const { id: deckId, name: deckName } = teacherState.deck;

  root.innerHTML = `
    ${teacherHeader({ title: deckName, backTo: true, subtitle: "単語を追加" })}
    <div class="teacher-form-row">
      <label class="teacher-form-label">単語または表現</label>
      <input type="text" id="teacherWordInput" class="teacher-form-input" placeholder="例: 学校" autocomplete="off" />
    </div>
    <div id="teacherLookupStatus"></div>
    <div class="teacher-form-row">
      <label class="teacher-form-label">読み方</label>
      <input type="text" id="teacherReadingInput" class="teacher-form-input" placeholder="ひらがな" autocomplete="off" />
    </div>
    <div class="teacher-form-row">
      <label class="teacher-form-label">意味</label>
      <textarea id="teacherMeaningInput" class="teacher-form-textarea" placeholder="意味を入力（複数行可）"></textarea>
    </div>
    <div class="teacher-actions">
      <button class="teacher-primary-btn" id="teacherSaveWordBtn">保存</button>
      <button class="teacher-back-btn" id="teacherDoneBtn">完了</button>
    </div>
    <div class="teacher-error hidden" id="teacherSaveError"></div>
    <div class="teacher-running-list hidden" id="teacherRunningList"></div>
  `;

  wireBackButton(() => {
    teacherState.view = "deck";
    renderTeacherView();
  });

  const wordInput = document.getElementById("teacherWordInput");
  const readingInput = document.getElementById("teacherReadingInput");
  const meaningInput = document.getElementById("teacherMeaningInput");
  const statusEl = document.getElementById("teacherLookupStatus");
  const errEl = document.getElementById("teacherSaveError");

  // State for the current entry: whether the lookup confirmed it.
  let lookupState = { found: false, term: "", reading: "", glossary: [], dictionary: "custom" };

  let lookupTimer = null;
  wordInput.addEventListener("input", () => {
    statusEl.innerHTML = "";
    const term = wordInput.value.trim();
    if (lookupTimer) clearTimeout(lookupTimer);
    if (!term) return;
    lookupTimer = setTimeout(() => doLookup(term), 250);
  });

  async function doLookup(term) {
    const res = await authFetch(`/yomitan/api/term/simple/${encodeURIComponent(term)}`);
    if (!res.ok) {
      statusEl.innerHTML = `<div class="teacher-status-notfound">辞書にありません ・ 手動で入力してください</div>`;
      lookupState = { found: false, term, reading: "", glossary: [], dictionary: "custom" };
      return;
    }
    const data = await res.json();
    const results = data?.results || [];
    const match = results.find((e) => e?.term === term) || results[0];
    if (!match) {
      statusEl.innerHTML = `<div class="teacher-status-notfound">辞書にありません ・ 手動で入力してください</div>`;
      lookupState = { found: false, term, reading: "", glossary: [], dictionary: "custom" };
      return;
    }
    // Flatten all senses' glossaries; cap at top 5 to avoid wall-of-text on polysemous words.
    const glossary = (match.senses || []).flatMap((s) => s.glossary || []);
    statusEl.innerHTML = `<div class="teacher-status-found">✓ 辞書から自動入力しました (${match.dictionary || ""})</div>`;
    readingInput.value = match.reading || "";
    meaningInput.value = glossary.join("\n");
    lookupState = {
      found: true,
      term: match.term,
      reading: match.reading || "",
      glossary,
      dictionary: match.dictionary || "custom",
    };
  }

  document.getElementById("teacherSaveWordBtn").addEventListener("click", async () => {
    errEl.classList.add("hidden");
    const term = wordInput.value.trim();
    const reading = readingInput.value.trim();
    const meaningRaw = meaningInput.value.trim();
    if (!term || !reading || !meaningRaw) {
      errEl.textContent = "すべての項目を入力してください";
      errEl.classList.remove("hidden");
      return;
    }
    const glossary = meaningRaw.split("\n").map((l) => l.trim()).filter(Boolean);
    // If the user edited the term or reading after a successful lookup, treat as custom.
    const isCustom = !lookupState.found || lookupState.term !== term || lookupState.reading !== reading;
    const dictionary = isCustom ? "custom" : lookupState.dictionary;

    const res = await authFetch("/yomitan/api/words", {
      method: "POST",
      body: JSON.stringify({ term, reading, dictionary, glossary, deckId }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      errEl.textContent = err.error || "保存に失敗しました";
      errEl.classList.remove("hidden");
      return;
    }

    teacherState.studentScoresMap = null;
    teacherState.addedThisSession.unshift({ term, reading, glossary, custom: isCustom });
    renderRunningList();

    wordInput.value = "";
    readingInput.value = "";
    meaningInput.value = "";
    statusEl.innerHTML = "";
    lookupState = { found: false, term: "", reading: "", glossary: [], dictionary: "custom" };
    wordInput.focus();
  });

  document.getElementById("teacherDoneBtn").addEventListener("click", () => {
    teacherState.view = "deck";
    renderTeacherView();
  });

  renderRunningList();
  wordInput.focus();
}

function renderRunningList() {
  const el = document.getElementById("teacherRunningList");
  if (!el) return;
  const items = teacherState.addedThisSession;
  if (items.length === 0) {
    el.classList.add("hidden");
    el.innerHTML = "";
    return;
  }
  el.classList.remove("hidden");
  el.innerHTML = `
    <div class="teacher-section-title">このセッションで追加した単語 (${items.length})</div>
    ${items.map((w) => `
      <div class="teacher-running-item">
        <span>${w.term} <span style="color:#666">[${w.reading}]</span>${w.custom ? ' <span style="color:#fbbf24;font-size:0.8em">カスタム</span>' : ""}</span>
        <span style="color:#888;font-size:0.85em">${w.glossary[0] || ""}</span>
      </div>
    `).join("")}
  `;
}
