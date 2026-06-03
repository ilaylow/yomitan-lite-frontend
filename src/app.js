import * as wanakana from "wanakana";

const searchInput = document.getElementById("searchInput");
const searchBtn = document.getElementById("searchBtn");
const resultsContainer = document.getElementById("results");
const clipboardToggle = document.getElementById("clipboardToggle");
const historyList = document.getElementById("historyList");

// Bind wanakana to convert romaji to hiragana as you type
wanakana.bind(searchInput, { IMEMode: true });

// ── Auth ───────────────────────────────────────────────────────────────────────

const AUTH_TOKEN_KEY = "authToken";
const AUTH_EMAIL_KEY = "authEmail";
const AUTH_ROLE_KEY = "authRole";

function getRole() {
  return localStorage.getItem(AUTH_ROLE_KEY);
}

function getStoredToken() {
  const token = localStorage.getItem(AUTH_TOKEN_KEY);
  if (!token) return null;
  try {
    const payload = JSON.parse(atob(token.split(".")[1]));
    if (payload.exp * 1000 < Date.now()) {
      localStorage.removeItem(AUTH_TOKEN_KEY);
      localStorage.removeItem(AUTH_EMAIL_KEY);
      return null;
    }
    return token;
  } catch {
    return null;
  }
}

function isLoggedIn() {
  return !!getStoredToken();
}

function signOut() {
  localStorage.removeItem(AUTH_TOKEN_KEY);
  localStorage.removeItem(AUTH_EMAIL_KEY);
  localStorage.removeItem(AUTH_ROLE_KEY);
  // Revoke Google session so the One Tap doesn't auto-sign back in
  if (window.google?.accounts?.id) {
    google.accounts.id.disableAutoSelect();
  }
  showLoginOverlay();
}

function showRolePicker() {
  document.getElementById("rolePickerOverlay").classList.remove("hidden");
  document.getElementById("loginOverlay").classList.add("hidden");
}

function hideRolePicker() {
  document.getElementById("rolePickerOverlay").classList.add("hidden");
}

async function submitRole(role) {
  const res = await authFetch("/yomitan/auth/role", {
    method: "POST",
    body: JSON.stringify({ role }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    alert(err.error || "Failed to set role");
    return;
  }
  const { token, email, role: confirmedRole } = await res.json();
  localStorage.setItem(AUTH_TOKEN_KEY, token);
  localStorage.setItem(AUTH_EMAIL_KEY, email);
  localStorage.setItem(AUTH_ROLE_KEY, confirmedRole);
  hideRolePicker();
  hideLoginOverlay();
  if (confirmedRole === "teacher") {
    enterTeacherMode();
  } else {
    enterStudentMode();
    await loadSavedWords();
    renderResults([]);
  }
}

document.querySelectorAll(".role-picker-btn").forEach((btn) => {
  btn.addEventListener("click", () => submitRole(btn.dataset.role));
});

function showLoginOverlay() {
  document.getElementById("loginOverlay").classList.remove("hidden");
  document.getElementById("authBar").classList.add("hidden");
}

function hideLoginOverlay() {
  document.getElementById("loginOverlay").classList.add("hidden");
  const email = localStorage.getItem(AUTH_EMAIL_KEY) || "";
  document.getElementById("authEmail").textContent = email;
  document.getElementById("authBar").classList.remove("hidden");
}

/** Called by Google GSI via data-callback attribute in HTML */
window.handleGoogleCredential = async function (response) {
  try {
    const res = await fetch("/yomitan/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: response.credential }),
    });

    if (!res.ok) {
      const err = await res.json();
      alert(err.error || "Sign-in failed");
      return;
    }

    const { token, email, role, needs_role } = await res.json();
    localStorage.setItem(AUTH_TOKEN_KEY, token);
    localStorage.setItem(AUTH_EMAIL_KEY, email);
    if (needs_role) {
      // Short-lived token; user must pick a role before doing anything else.
      localStorage.removeItem(AUTH_ROLE_KEY);
      showRolePicker();
      return;
    }
    if (role) localStorage.setItem(AUTH_ROLE_KEY, role);
    hideLoginOverlay();
    if (role === "teacher") {
      enterTeacherMode();
      return;
    }
    enterStudentMode();
    // Refresh saved words cache after login
    await loadSavedWords();
    renderResults([]); // clear stale results
  } catch {
    alert("Sign-in failed. Is the server running?");
  }
};

document.getElementById("signOutBtn").addEventListener("click", signOut);

// ── Saved words ────────────────────────────────────────────────────────────────

/** In-memory set of saved terms for O(1) lookup in the UI */
let savedTerms = new Set();

async function authFetch(url, options = {}) {
  const token = getStoredToken();
  const headers = {
    ...(options.headers || {}),
    Authorization: `Bearer ${token}`,
  };
  if (options.body) {
    headers["Content-Type"] = "application/json";
  }
  return fetch(url, {
    ...options,
    headers,
  });
}

async function loadSavedWords() {
  if (!isLoggedIn()) return;
  try {
    const res = await authFetch("/yomitan/api/words");
    if (!res.ok) return;
    const { words } = await res.json();
    savedTerms = new Set(words.map((w) => w.term));
    return words;
  } catch {
    return [];
  }
}

async function saveWord(term, reading, dictionary, glossary) {
  const res = await authFetch("/yomitan/api/words", {
    method: "POST",
    body: JSON.stringify({ term, reading, dictionary, glossary }),
  });
  if (res.ok) {
    savedTerms.add(term);
  }
  return res.ok;
}

async function unsaveWord(term) {
  // Find the id from the server list
  const res = await authFetch("/yomitan/api/words");
  if (!res.ok) return false;
  const { words } = await res.json();
  const word = words.find((w) => w.term === term);
  if (!word) return false;

  const delRes = await authFetch(`/yomitan/api/words/${word.id}`, {
    method: "DELETE",
  });
  if (delRes.ok) {
    savedTerms.delete(term);
  }
  return delRes.ok;
}

// ── Tags ──────────────────────────────────────────────────────────────────────

const TAG_COLORS = [
  "#e94560", "#667eea", "#2ecc71", "#f39c12", "#9b59b6",
  "#1abc9c", "#e67e22", "#3498db", "#e74c3c", "#00cec9",
  "#fd79a8", "#6c5ce7", "#00b894", "#fdcb6e", "#a29bfe",
];

let allTags = [];
let selectedTagFilter = null;
let excludedTagFilters = new Set();
// Synthetic "assigned by" filters — derived from deck owner_email, not a real tag.
let selectedAssignerFilter = null;
let excludedAssignerFilters = new Set();

/** Render assigner filter chips for any decks the caller doesn't own.
 *  Returns "" if there are no assigned decks. */
function assignerChipsHTML(decks, { exclude = false } = {}) {
  const assigners = [...new Set(
    decks.filter((d) => !(d.owned === undefined ? true : !!d.owned)).map((d) => d.owner_email),
  )].filter(Boolean);
  if (assigners.length === 0) return "";
  return assigners.map((email) => `
    <button class="tag-filter-btn assigner-chip${exclude ? " tag-exclude-btn" : ""}" data-assigner="${email}" title="Assigned by ${email}">
      assigned by: ${email}
    </button>
  `).join("");
}

async function loadAllTags() {
  if (!isLoggedIn()) return;
  try {
    const res = await authFetch("/yomitan/api/tags");
    if (res.ok) {
      const data = await res.json();
      allTags = data.tags;
    }
  } catch { /* ignore */ }
}

async function loadRecentTags() {
  if (!isLoggedIn()) return [];
  try {
    const res = await authFetch("/yomitan/api/tags?limit=10");
    if (res.ok) {
      const data = await res.json();
      return data.tags;
    }
  } catch { /* ignore */ }
  return [];
}

async function createTag(name, color) {
  const res = await authFetch("/yomitan/api/tags", {
    method: "POST",
    body: JSON.stringify({ name, color }),
  });
  if (res.ok) {
    const data = await res.json();
    await loadAllTags();
    return data.tag;
  }
  return null;
}

async function addTagToDeck(deckId, tagId) {
  return authFetch(`/yomitan/api/decks/${deckId}/tags`, {
    method: "POST",
    body: JSON.stringify({ tagId }),
  });
}

async function removeTagFromDeck(deckId, tagId) {
  return authFetch(`/yomitan/api/decks/${deckId}/tags/${tagId}`, {
    method: "DELETE",
  });
}

async function getDeckTags(deckId) {
  try {
    const res = await authFetch(`/yomitan/api/decks/${deckId}/tags`);
    if (res.ok) {
      const data = await res.json();
      return data.tags;
    }
  } catch { /* ignore */ }
  return [];
}

async function deleteTag(tagId) {
  const res = await authFetch(`/yomitan/api/tags/${tagId}`, { method: "DELETE" });
  if (res.ok) await loadAllTags();
  return res.ok;
}

function nextTagColor() {
  const usedColors = allTags.map((t) => t.color);
  return TAG_COLORS.find((c) => !usedColors.includes(c)) || TAG_COLORS[Math.floor(Math.random() * TAG_COLORS.length)];
}

// ── Decks view ────────────────────────────────────────────────────────────────

let allDecks = [];
const DECKS_PAGE_SIZE = 8;
let decksCurrentPage = 0;

async function renderDecksView() {
  const container = document.getElementById("decksList");
  container.innerHTML =
    '<div class="loading"><div class="spinner"></div></div>';

  try {
    const [decksRes] = await Promise.all([
      authFetch("/yomitan/api/decks"),
      loadAllTags(),
    ]);
    if (!decksRes.ok) {
      container.innerHTML = '<div class="error">Failed to load decks</div>';
      return;
    }
    const { decks } = await decksRes.json();

    if (!decks || decks.length === 0) {
      container.innerHTML =
        '<div class="no-results">No decks yet. Save words from search results to create date-based decks.</div>';
      return;
    }

    allDecks = decks;
    selectedTagFilter = null;
    excludedTagFilters.clear();
    renderDecksUI();
  } catch {
    container.innerHTML = '<div class="error">Failed to load decks</div>';
  }
}

function renderDecksUI() {
  const container = document.getElementById("decksList");

  const recentTags = allTags.slice(0, 10);

  container.innerHTML = `
    <div class="quiz-filters">
      <div class="quiz-filter-row">
        <label class="quiz-filter-label">Filter by tag</label>
        <div class="tag-filter-bar" id="decksTagFilterBar">
          ${recentTags.length > 0
            ? recentTags.map((t) => `
              <button class="tag-filter-btn" data-tag-id="${t.id}" style="--tag-color: ${t.color}">
                ${t.name}
              </button>`).join("")
            : ''
          }
          ${assignerChipsHTML(allDecks)}
          ${recentTags.length === 0 && !allDecks.some((d) => !d.owned) ? '<span class="tag-filter-empty">No tags yet</span>' : ''}
        </div>
      </div>
      <div class="quiz-filter-row">
        <label class="quiz-filter-label">Exclude by tag</label>
        <div class="tag-filter-bar" id="decksExcludeTagBar">
          ${recentTags.length > 0
            ? recentTags.map((t) => `
              <button class="tag-filter-btn tag-exclude-btn" data-tag-id="${t.id}" style="--tag-color: ${t.color}">
                ${t.name}
              </button>`).join("")
            : ''
          }
          ${assignerChipsHTML(allDecks, { exclude: true })}
          ${recentTags.length === 0 && !allDecks.some((d) => !d.owned) ? '<span class="tag-filter-empty">No tags yet</span>' : ''}
        </div>
      </div>
      <div class="quiz-filter-row">
        <label class="quiz-filter-label">Search by deck name</label>
        <input type="text" id="decksNameSearch" class="quiz-word-input" placeholder="デッキの名前" autocomplete="off" />
      </div>
      <div class="quiz-filter-row">
        <label class="quiz-filter-label">Date range</label>
        <div class="quiz-date-inputs">
          <input type="date" id="decksDateFrom" class="quiz-date-input" />
          <span class="quiz-date-separator">to</span>
          <input type="date" id="decksDateTo" class="quiz-date-input" />
        </div>
      </div>
      <div class="quiz-filter-row">
        <label class="quiz-filter-label">Search by word</label>
        <div class="quiz-word-search-row">
          <input type="text" id="decksWordSearch" class="quiz-word-input" placeholder="漢字、ひらがな..." autocomplete="off" />
          <button class="quiz-word-search-btn" id="decksWordSearchBtn">Search</button>
        </div>
      </div>
      <button class="quiz-clear-filters-btn" id="decksClearFilters">Clear filters</button>
    </div>
    <div id="decksFilteredList"></div>
    <div class="deck-pagination" id="decksPagination"></div>
  `;

  // Tag filter listeners (include — single-select across both real tags and assigner chips)
  container.querySelectorAll("#decksTagFilterBar .tag-filter-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const clearAllActive = () => container
        .querySelectorAll("#decksTagFilterBar .tag-filter-btn")
        .forEach((b) => b.classList.remove("active"));

      if (btn.dataset.assigner) {
        const email = btn.dataset.assigner;
        if (selectedAssignerFilter === email) {
          selectedAssignerFilter = null;
          btn.classList.remove("active");
        } else {
          selectedAssignerFilter = email;
          selectedTagFilter = null;
          clearAllActive();
          btn.classList.add("active");
        }
        applyAllDecksFilters();
        return;
      }
      const tagId = Number(btn.dataset.tagId);
      if (selectedTagFilter === tagId) {
        selectedTagFilter = null;
        btn.classList.remove("active");
      } else {
        selectedTagFilter = tagId;
        selectedAssignerFilter = null;
        clearAllActive();
        btn.classList.add("active");
      }
      applyAllDecksFilters();
    });
  });

  // Exclude tag listeners (multi-select)
  container.querySelectorAll("#decksExcludeTagBar .tag-exclude-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      // Assigner chips (synthetic) — branch on data-assigner.
      if (btn.dataset.assigner) {
        const email = btn.dataset.assigner;
        if (excludedAssignerFilters.has(email)) {
          excludedAssignerFilters.delete(email);
          btn.classList.remove("active");
        } else {
          excludedAssignerFilters.add(email);
          btn.classList.add("active");
        }
        applyAllDecksFilters();
        return;
      }
      const tagId = Number(btn.dataset.tagId);
      if (excludedTagFilters.has(tagId)) {
        excludedTagFilters.delete(tagId);
        btn.classList.remove("active");
      } else {
        excludedTagFilters.add(tagId);
        btn.classList.add("active");
      }
      applyAllDecksFilters();
    });
  });

  document.getElementById("decksNameSearch").addEventListener("input", applyAllDecksFilters);

  const wordInput = document.getElementById("decksWordSearch");
  wanakana.bind(wordInput, { IMEMode: true });

  const dates = allDecks.map((d) => d.name).filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n)).sort();
  if (dates.length > 0) {
    document.getElementById("decksDateFrom").min = dates[0];
    document.getElementById("decksDateTo").max = dates[dates.length - 1];
  }

  renderFilteredDeckEntries(allDecks);

  document.getElementById("decksDateFrom").addEventListener("change", applyAllDecksFilters);
  document.getElementById("decksDateTo").addEventListener("change", applyAllDecksFilters);

  document.getElementById("decksWordSearchBtn").addEventListener("click", applyDecksWordFilter);
  wordInput.addEventListener("keypress", (e) => {
    if (e.key === "Enter") applyDecksWordFilter();
  });

  document.getElementById("decksClearFilters").addEventListener("click", () => {
    document.getElementById("decksNameSearch").value = "";
    document.getElementById("decksDateFrom").value = "";
    document.getElementById("decksDateTo").value = "";
    const ws = document.getElementById("decksWordSearch");
    wanakana.unbind(ws);
    ws.value = "";
    wanakana.bind(ws, { IMEMode: true });
    selectedTagFilter = null;
    excludedTagFilters.clear();
    selectedAssignerFilter = null;
    excludedAssignerFilters.clear();
    container.querySelectorAll(".tag-filter-btn").forEach((b) => b.classList.remove("active"));
    container.querySelectorAll(".tag-exclude-btn").forEach((b) => b.classList.remove("active"));
    renderFilteredDeckEntries(allDecks);
  });
}

async function applyAllDecksFilters() {
  const from = document.getElementById("decksDateFrom").value;
  const to = document.getElementById("decksDateTo").value;
  const nameQuery = (document.getElementById("decksNameSearch")?.value || "").trim().toLowerCase();
  const listContainer = document.getElementById("decksFilteredList");
  listContainer.innerHTML = '<div class="loading"><div class="spinner"></div></div>';

  try {
    // If tag filter is active, fetch filtered decks from server
    let baseDeckList = allDecks;
    if (selectedTagFilter) {
      const res = await authFetch(`/yomitan/api/decks?tag=${selectedTagFilter}`);
      if (res.ok) {
        const { decks } = await res.json();
        const tagDeckIds = new Set(decks.map((d) => d.id));
        baseDeckList = allDecks.filter((d) => tagDeckIds.has(d.id));
      }
    }

    let filtered = baseDeckList;
    if (nameQuery) filtered = filtered.filter((d) => d.name.toLowerCase().includes(nameQuery));
    if (from) filtered = filtered.filter((d) => d.name >= from);
    if (to) filtered = filtered.filter((d) => d.name <= to);

    // Synthetic assigner filters — purely client-side on owner_email.
    if (selectedAssignerFilter) {
      filtered = filtered.filter((d) => !d.owned && d.owner_email === selectedAssignerFilter);
    }
    if (excludedAssignerFilters.size > 0) {
      filtered = filtered.filter((d) => d.owned || !excludedAssignerFilters.has(d.owner_email));
    }

    // Exclude by tags (multi-select)
    if (excludedTagFilters.size > 0) {
      const excludeSets = await Promise.all(
        [...excludedTagFilters].map(async (tagId) => {
          const res = await authFetch(`/yomitan/api/decks?tag=${tagId}`);
          if (res.ok) {
            const { decks } = await res.json();
            return new Set(decks.map((d) => d.id));
          }
          return new Set();
        }),
      );
      const allExcludedIds = new Set(excludeSets.flatMap((s) => [...s]));
      filtered = filtered.filter((d) => !allExcludedIds.has(d.id));
    }

    renderFilteredDeckEntries(filtered);
  } catch {
    renderFilteredDeckEntries([]);
  }
}

async function applyDecksWordFilter() {
  const term = document.getElementById("decksWordSearch").value.trim();
  if (!term) {
    applyAllDecksFilters();
    return;
  }

  const listContainer = document.getElementById("decksFilteredList");
  listContainer.innerHTML = '<div class="loading"><div class="spinner"></div></div>';

  try {
    const res = await authFetch(`/yomitan/api/words/${encodeURIComponent(term)}/decks`);
    if (!res.ok) {
      renderFilteredDeckEntries([]);
      return;
    }
    const { decks: matchingDecks } = await res.json();
    const matchingIds = new Set(matchingDecks.map((d) => d.id));

    const from = document.getElementById("decksDateFrom").value;
    const to = document.getElementById("decksDateTo").value;
    const nameQuery = (document.getElementById("decksNameSearch")?.value || "").trim().toLowerCase();
    let filtered = allDecks.filter((d) => matchingIds.has(d.id));
    if (nameQuery) filtered = filtered.filter((d) => d.name.toLowerCase().includes(nameQuery));
    if (from) filtered = filtered.filter((d) => d.name >= from);
    if (to) filtered = filtered.filter((d) => d.name <= to);

    if (selectedTagFilter) {
      try {
        const tagRes = await authFetch(`/yomitan/api/decks?tag=${selectedTagFilter}`);
        if (tagRes.ok) {
          const { decks: tagDecks } = await tagRes.json();
          const tagDeckIds = new Set(tagDecks.map((d) => d.id));
          filtered = filtered.filter((d) => tagDeckIds.has(d.id));
        }
      } catch { /* ignore */ }
    }

    // Assigner filters (synthetic)
    if (selectedAssignerFilter) {
      filtered = filtered.filter((d) => !d.owned && d.owner_email === selectedAssignerFilter);
    }
    if (excludedAssignerFilters.size > 0) {
      filtered = filtered.filter((d) => d.owned || !excludedAssignerFilters.has(d.owner_email));
    }

    // Exclude by tags
    if (excludedTagFilters.size > 0) {
      const excludeSets = await Promise.all(
        [...excludedTagFilters].map(async (tagId) => {
          const res2 = await authFetch(`/yomitan/api/decks?tag=${tagId}`);
          if (res2.ok) {
            const { decks } = await res2.json();
            return new Set(decks.map((d) => d.id));
          }
          return new Set();
        }),
      );
      const allExcludedIds = new Set(excludeSets.flatMap((s) => [...s]));
      filtered = filtered.filter((d) => !allExcludedIds.has(d.id));
    }

    renderFilteredDeckEntries(filtered);
  } catch {
    renderFilteredDeckEntries([]);
  }
}

let lastFilteredDecks = [];

async function renderFilteredDeckEntries(decks, resetPage = true) {
  const listContainer = document.getElementById("decksFilteredList");
  const paginationContainer = document.getElementById("decksPagination");

  if (decks.length === 0) {
    listContainer.innerHTML = '<div class="no-results">No decks match your filters.</div>';
    if (paginationContainer) paginationContainer.innerHTML = "";
    return;
  }

  lastFilteredDecks = decks;
  if (resetPage) decksCurrentPage = 0;

  const totalPages = Math.ceil(decks.length / DECKS_PAGE_SIZE);
  if (decksCurrentPage >= totalPages) decksCurrentPage = totalPages - 1;
  const pageDecks = decks.slice(decksCurrentPage * DECKS_PAGE_SIZE, (decksCurrentPage + 1) * DECKS_PAGE_SIZE);

  // Render pagination
  if (paginationContainer) {
    if (totalPages > 1) {
      paginationContainer.innerHTML = `
        <button class="deck-page-btn" id="decksPrev" ${decksCurrentPage === 0 ? "disabled" : ""}>Prev</button>
        <span class="deck-page-info">${decksCurrentPage + 1} / ${totalPages}</span>
        <button class="deck-page-btn" id="decksNext" ${decksCurrentPage >= totalPages - 1 ? "disabled" : ""}>Next</button>
      `;
      document.getElementById("decksPrev")?.addEventListener("click", () => {
        decksCurrentPage--;
        renderFilteredDeckEntries(lastFilteredDecks, false);
      });
      document.getElementById("decksNext")?.addEventListener("click", () => {
        decksCurrentPage++;
        renderFilteredDeckEntries(lastFilteredDecks, false);
      });
    } else {
      paginationContainer.innerHTML = "";
    }
  }

  // Fetch tags for visible page decks in parallel
  const deckTagsMap = new Map();
  await Promise.all(
    pageDecks.map(async (d) => {
      const tags = await getDeckTags(d.id);
      deckTagsMap.set(d.id, tags);
    }),
  );

  listContainer.innerHTML = pageDecks
    .map(
      (d) => {
        const tags = deckTagsMap.get(d.id) || [];
        // SQLite returns 0/1 for the CTE's `owned` column; treat undefined as owned for back-compat.
        const owned = d.owned === undefined ? true : !!d.owned;
        const ownerOnlyButtons = owned
          ? `<button class="deck-merge-btn" data-deck-id="${d.id}" data-deck-name="${d.name}" title="Merge into another deck">⤵</button>
             <button class="deck-delete-btn" data-deck-id="${d.id}" title="Delete deck">🗑</button>`
          : "";
        const tagPill = (t) => owned
          ? `<span class="deck-tag-pill" style="--tag-color: ${t.color}" data-tag-id="${t.id}" data-deck-id="${d.id}">
               ${t.name}
               <button class="tag-remove-x" data-tag-id="${t.id}" data-deck-id="${d.id}">×</button>
             </span>`
          : `<span class="deck-tag-pill" style="--tag-color: ${t.color}" data-tag-id="${t.id}" data-deck-id="${d.id}">${t.name}</span>`;
        const addTagBtn = owned
          ? `<button class="deck-add-tag-btn" data-deck-id="${d.id}" title="Add tag">+ tag</button>`
          : "";
        const assignedByPill = !owned
          ? `<span class="deck-assigned-by-pill" title="Assigned by ${d.owner_email}">assigned by: ${d.owner_email}</span>`
          : "";
        return `
      <div class="deck-entry${owned ? "" : " deck-assigned"}" data-deck-id="${d.id}" data-owned="${owned ? 1 : 0}">
        <div class="deck-header">
          <span class="deck-name">${d.name}</span>
          <span class="deck-count">${d.word_count} word${d.word_count !== 1 ? "s" : ""}</span>
          ${ownerOnlyButtons}
          <button class="deck-toggle-btn" data-deck-id="${d.id}" title="Expand">▸</button>
        </div>
        <div class="deck-tags-row" data-deck-id="${d.id}">
          ${assignedByPill}
          ${tags.map(tagPill).join("")}
          ${addTagBtn}
        </div>
        <div class="deck-words" id="deckWords-${d.id}"></div>
      </div>
    `;
      },
    )
    .join("");

  listContainer.querySelectorAll(".deck-toggle-btn").forEach((btn) => {
    btn.addEventListener("click", () => toggleDeck(btn));
  });
  listContainer.querySelectorAll(".deck-delete-btn").forEach((btn) => {
    btn.addEventListener("click", () => deleteDeck(btn.dataset.deckId));
  });
  listContainer.querySelectorAll(".deck-merge-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      showMergePicker(btn, Number(btn.dataset.deckId), btn.dataset.deckName);
    });
  });
  listContainer.querySelectorAll(".deck-header").forEach((header) => {
    header.addEventListener("click", (e) => {
      if (e.target.closest(".deck-toggle-btn") || e.target.closest(".deck-delete-btn") || e.target.closest(".deck-merge-btn")) return;
      toggleDeck(header.querySelector(".deck-toggle-btn"));
    });
  });

  // Tag remove buttons
  listContainer.querySelectorAll(".tag-remove-x").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const { tagId, deckId } = btn.dataset;
      const res = await removeTagFromDeck(deckId, tagId);
      if (res.ok) {
        btn.closest(".deck-tag-pill").remove();
      }
    });
  });

  // Add tag buttons
  listContainer.querySelectorAll(".deck-add-tag-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      showTagPicker(btn, Number(btn.dataset.deckId));
    });
  });
}

function showMergePicker(anchorBtn, sourceId, sourceName) {
  // Remove any existing merge picker
  document.querySelectorAll(".merge-picker-dropdown").forEach((el) => el.remove());

  const otherDecks = allDecks.filter((d) => d.id !== sourceId);
  if (otherDecks.length === 0) return;

  const dropdown = document.createElement("div");
  dropdown.className = "merge-picker-dropdown";
  dropdown.innerHTML = `
    <div class="merge-picker-header">Merge "${sourceName}" into:</div>
    <input type="text" class="merge-picker-search" placeholder="Search decks..." autocomplete="off" />
    <div class="merge-picker-list">
      ${otherDecks.map((d) => `
        <button class="merge-picker-item" data-dest-id="${d.id}" data-dest-name="${d.name}">
          ${d.name} <span class="merge-picker-count">${d.word_count} words</span>
        </button>
      `).join("")}
    </div>
  `;

  anchorBtn.closest(".deck-header").appendChild(dropdown);

  // Search filter
  const searchInput = dropdown.querySelector(".merge-picker-search");
  searchInput.addEventListener("input", () => {
    const q = searchInput.value.trim().toLowerCase();
    dropdown.querySelectorAll(".merge-picker-item").forEach((item) => {
      item.style.display = item.dataset.destName.toLowerCase().includes(q) ? "" : "none";
    });
  });

  // Merge on click
  dropdown.querySelectorAll(".merge-picker-item").forEach((item) => {
    item.addEventListener("click", async () => {
      const destId = Number(item.dataset.destId);
      const destName = item.dataset.destName;
      if (!confirm(`Merge "${sourceName}" into "${destName}"? This will move all words and delete "${sourceName}".`)) return;

      item.disabled = true;
      item.textContent = "Merging...";

      const res = await authFetch(`/yomitan/api/decks/${destId}/merge/${sourceId}`, { method: "POST" });
      if (res.ok) {
        dropdown.remove();
        // Refresh the decks view
        await renderDecksView();
      } else {
        alert("Merge failed. Please try again.");
        item.disabled = false;
        item.textContent = `${destName}`;
      }
    });
  });

  // Close on outside click
  setTimeout(() => {
    document.addEventListener("click", function closer(e) {
      if (!dropdown.contains(e.target) && e.target !== anchorBtn) {
        dropdown.remove();
        document.removeEventListener("click", closer);
      }
    });
  }, 0);

  searchInput.focus();
}

function showTagPicker(anchorBtn, deckId) {
  // Remove any existing picker
  document.querySelectorAll(".tag-picker-dropdown").forEach((el) => el.remove());

  const dropdown = document.createElement("div");
  dropdown.className = "tag-picker-dropdown";

  const existingTagIds = new Set(
    [...anchorBtn.parentElement.querySelectorAll(".deck-tag-pill")].map((p) =>
      Number(p.dataset.tagId),
    ),
  );

  const availableTags = allTags.filter((t) => !existingTagIds.has(t.id));

  dropdown.innerHTML = `
    <div class="tag-picker-create">
      <input type="text" class="tag-picker-input" placeholder="New tag name..." />
      <div class="tag-picker-colors">
        ${TAG_COLORS.map((c) => `<button class="tag-color-swatch" data-color="${c}" style="background: ${c}"></button>`).join("")}
      </div>
      <button class="tag-picker-create-btn">Create</button>
    </div>
    ${availableTags.length > 0 ? `
      <div class="tag-picker-divider"></div>
      <div class="tag-picker-list">
        ${availableTags.map((t) => `
          <button class="tag-picker-item" data-tag-id="${t.id}" style="--tag-color: ${t.color}">
            ${t.name}
          </button>
        `).join("")}
      </div>
    ` : ""}
  `;

  anchorBtn.parentElement.appendChild(dropdown);

  let selectedColor = nextTagColor();
  const swatches = dropdown.querySelectorAll(".tag-color-swatch");
  swatches.forEach((s) => {
    if (s.dataset.color === selectedColor) s.classList.add("active");
    s.addEventListener("click", () => {
      swatches.forEach((sw) => sw.classList.remove("active"));
      s.classList.add("active");
      selectedColor = s.dataset.color;
    });
  });

  // Create new tag and add to deck
  dropdown.querySelector(".tag-picker-create-btn").addEventListener("click", async () => {
    const input = dropdown.querySelector(".tag-picker-input");
    const name = input.value.trim();
    if (!name) return;
    const tag = await createTag(name, selectedColor);
    if (tag) {
      await addTagToDeck(deckId, tag.id);
      dropdown.remove();
      // Re-render this deck's tags
      await refreshDeckTags(deckId);
    }
  });

  dropdown.querySelector(".tag-picker-input").addEventListener("keypress", (e) => {
    if (e.key === "Enter") dropdown.querySelector(".tag-picker-create-btn").click();
  });

  // Add existing tag to deck
  dropdown.querySelectorAll(".tag-picker-item").forEach((item) => {
    item.addEventListener("click", async () => {
      await addTagToDeck(deckId, Number(item.dataset.tagId));
      dropdown.remove();
      await refreshDeckTags(deckId);
    });
  });

  // Close on outside click
  setTimeout(() => {
    document.addEventListener("click", function closer(e) {
      if (!dropdown.contains(e.target) && e.target !== anchorBtn) {
        dropdown.remove();
        document.removeEventListener("click", closer);
      }
    });
  }, 0);

  dropdown.querySelector(".tag-picker-input").focus();
}

async function refreshDeckTags(deckId) {
  const row = document.querySelector(`.deck-tags-row[data-deck-id="${deckId}"]`);
  if (!row) return;

  const tags = await getDeckTags(deckId);
  const addBtn = row.querySelector(".deck-add-tag-btn");

  // Remove old pills
  row.querySelectorAll(".deck-tag-pill").forEach((p) => p.remove());

  // Insert new pills before the add button
  tags.forEach((t) => {
    const pill = document.createElement("span");
    pill.className = "deck-tag-pill";
    pill.style.setProperty("--tag-color", t.color);
    pill.dataset.tagId = t.id;
    pill.dataset.deckId = deckId;
    pill.innerHTML = `${t.name} <button class="tag-remove-x" data-tag-id="${t.id}" data-deck-id="${deckId}">×</button>`;
    pill.querySelector(".tag-remove-x").addEventListener("click", async (e) => {
      e.stopPropagation();
      const res = await removeTagFromDeck(deckId, t.id);
      if (res.ok) pill.remove();
    });
    row.insertBefore(pill, addBtn);
  });

  // Refresh the tag filter bar too
  await loadAllTags();
  refreshTagFilterBar();
}

function refreshTagFilterBar() {
  const bar = document.getElementById("decksTagFilterBar");
  if (!bar) return;
  const recentTags = allTags.slice(0, 10);
  bar.innerHTML = recentTags.length > 0
    ? recentTags.map((t) => `
        <button class="tag-filter-btn${selectedTagFilter === t.id ? " active" : ""}" data-tag-id="${t.id}" style="--tag-color: ${t.color}">
          ${t.name}
        </button>`).join("")
    : '<span class="tag-filter-empty">No tags yet</span>';

  bar.querySelectorAll(".tag-filter-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tagId = Number(btn.dataset.tagId);
      if (selectedTagFilter === tagId) {
        selectedTagFilter = null;
        btn.classList.remove("active");
      } else {
        selectedTagFilter = tagId;
        bar.querySelectorAll(".tag-filter-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
      }
      applyAllDecksFilters();
    });
  });
}

async function deleteDeck(deckId) {
  if (!confirm("Delete this deck and remove all its words?")) return;
  try {
    const res = await authFetch(`/yomitan/api/decks/${deckId}`, { method: "DELETE" });
    if (res.ok) {
      const entry = document.querySelector(`.deck-entry[data-deck-id="${deckId}"]`);
      entry.remove();
      // Remove from in-memory list too
      allDecks = allDecks.filter((d) => String(d.id) !== String(deckId));
      const remaining = document.querySelectorAll(".deck-entry").length;
      if (remaining === 0) {
        const listContainer = document.getElementById("decksFilteredList");
        if (listContainer) {
          listContainer.innerHTML = '<div class="no-results">No decks match your filters.</div>';
        }
      }
    } else {
      alert("Failed to delete deck. Please try again.");
    }
  } catch {
    alert("Failed to delete deck. Please try again.");
  }
}

async function toggleDeck(btn) {
  const deckId = btn.dataset.deckId;
  const wordsContainer = document.getElementById(`deckWords-${deckId}`);
  const isOpen = wordsContainer.classList.contains("open");

  if (isOpen) {
    wordsContainer.classList.remove("open");
    wordsContainer.innerHTML = "";
    btn.textContent = "▸";
    return;
  }

  btn.textContent = "▾";
  wordsContainer.classList.add("open");
  wordsContainer.innerHTML =
    '<div class="loading"><div class="spinner"></div></div>';

  try {
    const res = await authFetch(`/yomitan/api/decks/${deckId}/words`);
    if (!res.ok) {
      wordsContainer.innerHTML = '<div class="error">Failed to load words</div>';
      return;
    }
    const { words, access } = await res.json();
    const owned = access ? !!access.owned : true;

    if (words.length === 0) {
      wordsContainer.innerHTML = '<div class="no-results">No words in this deck</div>';
      return;
    }

    wordsContainer.innerHTML = words
      .map(
        (w) => `
        <div class="saved-word-entry" data-term="${w.term}" data-id="${w.id}">
          <div class="saved-word-header">
            <span class="term">${w.term}</span>
            <span class="reading">${w.reading}</span>
            ${owned ? `<button class="deck-remove-btn" data-deck-id="${deckId}" data-word-id="${w.id}" data-term="${w.term}" title="Remove from deck">✕</button>` : ""}
          </div>
          <div class="dictionary">${w.dictionary}</div>
          <ul class="glossary saved-glossary">
            ${w.glossary.map((g) => `<li>${g}</li>`).join("")}
          </ul>
        </div>
      `,
      )
      .join("");

    wordsContainer.querySelectorAll(".deck-remove-btn").forEach((rbtn) => {
      rbtn.addEventListener("click", async () => {
        const { deckId: dId, wordId, term } = rbtn.dataset;
        const res = await authFetch(`/yomitan/api/decks/${dId}/words/${wordId}`, {
          method: "DELETE",
        });
        if (res.ok) {
          rbtn.closest(".saved-word-entry").remove();
          // Update the count in the deck header
          const deckEntry = document.querySelector(`.deck-entry[data-deck-id="${dId}"]`);
          const countEl = deckEntry.querySelector(".deck-count");
          const remaining = wordsContainer.querySelectorAll(".saved-word-entry").length;
          countEl.textContent = `${remaining} word${remaining !== 1 ? "s" : ""}`;
          if (remaining === 0) {
            wordsContainer.innerHTML = '<div class="no-results">No words in this deck</div>';
          }
        }
      });
    });
  } catch {
    wordsContainer.innerHTML = '<div class="error">Failed to load words</div>';
  }
}

// ── Quiz ──────────────────────────────────────────────────────────────────────

let quizWords = [];
let quizIndex = 0;
let quizScore = { reading: 0, meaning: 0, total: 0 };
let quizReadingInput = null;
let currentQuizDeckId = null;
let selectedQuizTagFilter = null;
let excludedQuizTagFilters = new Set();
let selectedQuizAssignerFilter = null;
let excludedQuizAssignerFilters = new Set();

function shuffleArray(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

let allQuizDecks = [];
let quizDeckScores = new Map();
const QUIZ_PAGE_SIZE = 8;
let quizCurrentPage = 0;
let lastFilteredQuizDecks = [];

async function renderQuizDeckPicker() {
  const container = document.getElementById("quizContent");
  container.innerHTML = '<div class="loading"><div class="spinner"></div></div>';

  try {
    const [decksRes, scoresRes] = await Promise.all([
      authFetch("/yomitan/api/decks"),
      authFetch("/yomitan/api/quiz/scores/latest"),
      loadAllTags(),
    ]);
    if (!decksRes.ok) {
      container.innerHTML = '<div class="error">Failed to load decks</div>';
      return;
    }
    const { decks } = await decksRes.json();

    // Build scores map
    quizDeckScores = new Map();
    if (scoresRes.ok) {
      const { scores } = await scoresRes.json();
      for (const s of scores) {
        quizDeckScores.set(s.deck_id, s);
      }
    }

    if (!decks || decks.length === 0) {
      container.innerHTML = '<div class="no-results">No decks available. Save some words first!</div>';
      return;
    }

    allQuizDecks = decks;
    selectedQuizTagFilter = null;
    excludedQuizTagFilters.clear();
    selectedQuizAssignerFilter = null;
    excludedQuizAssignerFilters.clear();
    renderQuizPickerUI();
  } catch {
    container.innerHTML = '<div class="error">Failed to load decks</div>';
  }
}

function renderQuizPickerUI() {
  const container = document.getElementById("quizContent");

  const recentTags = allTags.slice(0, 10);

  container.innerHTML = `
    <div class="quiz-deck-picker">
      <h2 class="quiz-title">Choose a deck to quiz</h2>
      <div class="quiz-filters">
        <div class="quiz-filter-row">
          <label class="quiz-filter-label">Filter by tag</label>
          <div class="tag-filter-bar" id="quizTagFilterBar">
            ${recentTags.length > 0
              ? recentTags.map((t) => `
                <button class="tag-filter-btn" data-tag-id="${t.id}" style="--tag-color: ${t.color}">
                  ${t.name}
                </button>`).join("")
              : ''
            }
            ${assignerChipsHTML(allQuizDecks)}
            ${recentTags.length === 0 && !allQuizDecks.some((d) => !d.owned) ? '<span class="tag-filter-empty">No tags yet</span>' : ''}
          </div>
        </div>
        <div class="quiz-filter-row">
          <label class="quiz-filter-label">Exclude by tag</label>
          <div class="tag-filter-bar" id="quizExcludeTagBar">
            ${recentTags.length > 0
              ? recentTags.map((t) => `
                <button class="tag-filter-btn tag-exclude-btn" data-tag-id="${t.id}" style="--tag-color: ${t.color}">
                  ${t.name}
                </button>`).join("")
              : ''
            }
            ${assignerChipsHTML(allQuizDecks, { exclude: true })}
            ${recentTags.length === 0 && !allQuizDecks.some((d) => !d.owned) ? '<span class="tag-filter-empty">No tags yet</span>' : ''}
          </div>
        </div>
        <div class="quiz-filter-row">
          <label class="quiz-filter-label">Search by deck name</label>
          <input type="text" id="quizNameSearch" class="quiz-word-input" placeholder="デッキの名前" autocomplete="off" />
        </div>
        <div class="quiz-filter-row">
          <label class="quiz-filter-label">Date range</label>
          <div class="quiz-date-inputs">
            <input type="date" id="quizDateFrom" class="quiz-date-input" />
            <span class="quiz-date-separator">to</span>
            <input type="date" id="quizDateTo" class="quiz-date-input" />
          </div>
        </div>
        <div class="quiz-filter-row">
          <label class="quiz-filter-label">Search by word</label>
          <div class="quiz-word-search-row">
            <input type="text" id="quizWordSearch" class="quiz-word-input" placeholder="漢字、ひらがな..." autocomplete="off" />
            <button class="quiz-word-search-btn" id="quizWordSearchBtn">Search</button>
          </div>
        </div>
        <div class="quiz-filter-row">
          <label class="quiz-filter-label">Below score %</label>
          <input type="number" id="quizMaxScore" class="quiz-score-input" min="0" max="100" placeholder="e.g. 80" autocomplete="off" />
        </div>
        <div class="quiz-filter-row">
          <label class="quiz-toggle-label">
            <input type="checkbox" id="quizUnattemptedToggle" />
            <span class="quiz-toggle-text">Show unattempted only</span>
          </label>
        </div>
        <div class="quiz-filter-row">
          <label class="quiz-toggle-label">
            <input type="checkbox" id="quizHideUnattempted" />
            <span class="quiz-toggle-text">Hide unattempted</span>
          </label>
        </div>
        <button class="quiz-clear-filters-btn" id="quizClearFilters">Clear filters</button>
      </div>
      <div class="quiz-deck-list" id="quizDeckList"></div>
      <div class="deck-pagination" id="quizPagination"></div>
    </div>
  `;

  // Tag filter listeners (include — single-select across real tags + assigner chips)
  container.querySelectorAll("#quizTagFilterBar .tag-filter-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const clearActive = () => container
        .querySelectorAll("#quizTagFilterBar .tag-filter-btn")
        .forEach((b) => b.classList.remove("active"));

      if (btn.dataset.assigner) {
        const email = btn.dataset.assigner;
        if (selectedQuizAssignerFilter === email) {
          selectedQuizAssignerFilter = null;
          btn.classList.remove("active");
        } else {
          selectedQuizAssignerFilter = email;
          selectedQuizTagFilter = null;
          clearActive();
          btn.classList.add("active");
        }
        applyQuizAllFilters();
        return;
      }
      const tagId = Number(btn.dataset.tagId);
      if (selectedQuizTagFilter === tagId) {
        selectedQuizTagFilter = null;
        btn.classList.remove("active");
      } else {
        selectedQuizTagFilter = tagId;
        selectedQuizAssignerFilter = null;
        clearActive();
        btn.classList.add("active");
      }
      applyQuizAllFilters();
    });
  });

  // Exclude tag listeners (multi-select; includes assigner chips)
  container.querySelectorAll("#quizExcludeTagBar .tag-exclude-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.dataset.assigner) {
        const email = btn.dataset.assigner;
        if (excludedQuizAssignerFilters.has(email)) {
          excludedQuizAssignerFilters.delete(email);
          btn.classList.remove("active");
        } else {
          excludedQuizAssignerFilters.add(email);
          btn.classList.add("active");
        }
        applyQuizAllFilters();
        return;
      }
      const tagId = Number(btn.dataset.tagId);
      if (excludedQuizTagFilters.has(tagId)) {
        excludedQuizTagFilters.delete(tagId);
        btn.classList.remove("active");
      } else {
        excludedQuizTagFilters.add(tagId);
        btn.classList.add("active");
      }
      applyQuizAllFilters();
    });
  });

  // Name search listener
  document.getElementById("quizNameSearch").addEventListener("input", applyQuizAllFilters);

  // Bind wanakana to word search input
  const wordInput = document.getElementById("quizWordSearch");
  wanakana.bind(wordInput, { IMEMode: true });

  // Set date input min/max from deck names
  const dates = allQuizDecks.map((d) => d.name).filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n)).sort();
  if (dates.length > 0) {
    document.getElementById("quizDateFrom").min = dates[0];
    document.getElementById("quizDateTo").max = dates[dates.length - 1];
  }

  // Score input
  document.getElementById("quizMaxScore").addEventListener("input", applyQuizAllFilters);

  // Unattempted toggles
  document.getElementById("quizUnattemptedToggle").addEventListener("change", applyQuizAllFilters);
  document.getElementById("quizHideUnattempted").addEventListener("change", applyQuizAllFilters);

  // Render initial list
  renderFilteredDecks(allQuizDecks);

  // Date filter listeners
  document.getElementById("quizDateFrom").addEventListener("change", applyQuizAllFilters);
  document.getElementById("quizDateTo").addEventListener("change", applyQuizAllFilters);

  // Word search
  document.getElementById("quizWordSearchBtn").addEventListener("click", applyQuizAllFilters);
  wordInput.addEventListener("keypress", (e) => {
    if (e.key === "Enter") applyQuizAllFilters();
  });

  // Clear filters
  document.getElementById("quizClearFilters").addEventListener("click", () => {
    document.getElementById("quizNameSearch").value = "";
    document.getElementById("quizDateFrom").value = "";
    document.getElementById("quizDateTo").value = "";
    const ws = document.getElementById("quizWordSearch");
    wanakana.unbind(ws);
    ws.value = "";
    wanakana.bind(ws, { IMEMode: true });
    selectedQuizTagFilter = null;
    excludedQuizTagFilters.clear();
    selectedQuizAssignerFilter = null;
    excludedQuizAssignerFilters.clear();
    container.querySelectorAll("#quizTagFilterBar .tag-filter-btn").forEach((b) => b.classList.remove("active"));
    container.querySelectorAll("#quizExcludeTagBar .tag-exclude-btn").forEach((b) => b.classList.remove("active"));
    document.getElementById("quizMaxScore").value = "";
    document.getElementById("quizUnattemptedToggle").checked = false;
    document.getElementById("quizHideUnattempted").checked = false;
    renderFilteredDecks(allQuizDecks);
  });
}

async function applyQuizAllFilters() {
  const from = document.getElementById("quizDateFrom").value;
  const to = document.getElementById("quizDateTo").value;
  const term = document.getElementById("quizWordSearch").value.trim();
  const nameQuery = (document.getElementById("quizNameSearch")?.value || "").trim().toLowerCase();
  const maxScoreRaw = document.getElementById("quizMaxScore")?.value;
  const maxScore = maxScoreRaw !== "" && maxScoreRaw != null ? Number(maxScoreRaw) : null;
  const unattemptedOnly = document.getElementById("quizUnattemptedToggle")?.checked || false;
  const hideUnattempted = document.getElementById("quizHideUnattempted")?.checked || false;
  const listContainer = document.getElementById("quizDeckList");
  listContainer.innerHTML = '<div class="loading"><div class="spinner"></div></div>';

  try {
    let filtered = allQuizDecks;

    // Tag filter
    if (selectedQuizTagFilter) {
      const res = await authFetch(`/yomitan/api/decks?tag=${selectedQuizTagFilter}`);
      if (res.ok) {
        const { decks } = await res.json();
        const tagDeckIds = new Set(decks.map((d) => d.id));
        filtered = filtered.filter((d) => tagDeckIds.has(d.id));
      }
    }

    // Assigner filters (synthetic)
    if (selectedQuizAssignerFilter) {
      filtered = filtered.filter((d) => !d.owned && d.owner_email === selectedQuizAssignerFilter);
    }
    if (excludedQuizAssignerFilters.size > 0) {
      filtered = filtered.filter((d) => d.owned || !excludedQuizAssignerFilters.has(d.owner_email));
    }

    // Name filter
    if (nameQuery) filtered = filtered.filter((d) => d.name.toLowerCase().includes(nameQuery));

    // Word filter
    if (term) {
      const res = await authFetch(`/yomitan/api/words/${encodeURIComponent(term)}/decks`);
      if (res.ok) {
        const { decks: matchingDecks } = await res.json();
        const matchingIds = new Set(matchingDecks.map((d) => d.id));
        filtered = filtered.filter((d) => matchingIds.has(d.id));
      } else {
        renderFilteredDecks([]);
        return;
      }
    }

    // Date filters
    if (from) filtered = filtered.filter((d) => d.name >= from);
    if (to) filtered = filtered.filter((d) => d.name <= to);

    // Unattempted filters
    if (unattemptedOnly) {
      filtered = filtered.filter((d) => !quizDeckScores.has(d.id));
    }
    if (hideUnattempted) {
      filtered = filtered.filter((d) => quizDeckScores.has(d.id));
    }

    // Exclude by tags (multi-select)
    if (excludedQuizTagFilters.size > 0) {
      const excludeSets = await Promise.all(
        [...excludedQuizTagFilters].map(async (tagId) => {
          const res2 = await authFetch(`/yomitan/api/decks?tag=${tagId}`);
          if (res2.ok) {
            const { decks } = await res2.json();
            return new Set(decks.map((d) => d.id));
          }
          return new Set();
        }),
      );
      const allExcludedIds = new Set(excludeSets.flatMap((s) => [...s]));
      filtered = filtered.filter((d) => !allExcludedIds.has(d.id));
    }

    // Score threshold filter (only applies to decks that have scores)
    if (maxScore != null) {
      filtered = filtered.filter((d) => {
        const score = quizDeckScores.get(d.id);
        if (!score) return true; // keep unattempted decks visible
        const readingPct = Math.round((score.reading_score / score.total) * 100);
        return readingPct <= maxScore;
      });
    }

    renderFilteredDecks(filtered);
  } catch {
    renderFilteredDecks([]);
  }
}

async function renderFilteredDecks(decks, resetPage = true) {
  const listContainer = document.getElementById("quizDeckList");
  const paginationContainer = document.getElementById("quizPagination");
  const eligible = decks.filter((d) => d.word_count >= 2);

  if (eligible.length === 0) {
    listContainer.innerHTML = `<div class="no-results">${decks.length === 0 ? "No decks match your filters." : "No decks with 2+ words match your filters."}</div>`;
    if (paginationContainer) paginationContainer.innerHTML = "";
    return;
  }

  lastFilteredQuizDecks = eligible;
  if (resetPage) quizCurrentPage = 0;

  const totalPages = Math.ceil(eligible.length / QUIZ_PAGE_SIZE);
  if (quizCurrentPage >= totalPages) quizCurrentPage = totalPages - 1;
  const pageDecks = eligible.slice(quizCurrentPage * QUIZ_PAGE_SIZE, (quizCurrentPage + 1) * QUIZ_PAGE_SIZE);

  // Render pagination
  if (paginationContainer) {
    if (totalPages > 1) {
      paginationContainer.innerHTML = `
        <button class="deck-page-btn" id="quizPrev" ${quizCurrentPage === 0 ? "disabled" : ""}>Prev</button>
        <span class="deck-page-info">${quizCurrentPage + 1} / ${totalPages}</span>
        <button class="deck-page-btn" id="quizNext" ${quizCurrentPage >= totalPages - 1 ? "disabled" : ""}>Next</button>
      `;
      document.getElementById("quizPrev")?.addEventListener("click", () => {
        quizCurrentPage--;
        renderFilteredDecks(decks, false);
      });
      document.getElementById("quizNext")?.addEventListener("click", () => {
        quizCurrentPage++;
        renderFilteredDecks(decks, false);
      });
    } else {
      paginationContainer.innerHTML = "";
    }
  }

  // Fetch tags for visible page decks in parallel
  const deckTagsMap = new Map();
  await Promise.all(
    pageDecks.map(async (d) => {
      const tags = await getDeckTags(d.id);
      deckTagsMap.set(d.id, tags);
    }),
  );

  listContainer.innerHTML = pageDecks.map((d) => {
    const score = quizDeckScores.get(d.id);
    const readingPct = score ? Math.round((score.reading_score / score.total) * 100) : 0;
    const meaningPct = score ? Math.round((score.meaning_score / score.total) * 100) : 0;
    const scoreHtml = score
      ? `<div class="quiz-deck-score">
          <div class="quiz-deck-score-row">
            <span class="quiz-deck-score-label">Reading</span>
            <div class="quiz-deck-score-bar"><div class="quiz-deck-score-fill" style="width: ${readingPct}%"></div></div>
            <span class="quiz-deck-score-pct">${readingPct}%</span>
          </div>
          <div class="quiz-deck-score-row">
            <span class="quiz-deck-score-label">Meaning</span>
            <div class="quiz-deck-score-bar"><div class="quiz-deck-score-fill" style="width: ${meaningPct}%"></div></div>
            <span class="quiz-deck-score-pct">${meaningPct}%</span>
          </div>
        </div>`
      : `<div class="quiz-deck-score quiz-deck-no-score">No attempts yet</div>`;
    const tags = deckTagsMap.get(d.id) || [];
    const owned = d.owned === undefined ? true : !!d.owned;
    const assignedByPill = !owned
      ? `<span class="deck-assigned-by-pill" title="Assigned by ${d.owner_email}">assigned by: ${d.owner_email}</span>`
      : "";
    const tagsHtml = (tags.length > 0 || !owned)
      ? `<span class="quiz-deck-tags">${assignedByPill}${tags.map((t) => `<span class="deck-tag-pill" style="--tag-color: ${t.color}">${t.name}</span>`).join("")}</span>`
      : "";
    return `
      <button class="quiz-deck-btn" data-deck-id="${d.id}">
        <span class="quiz-deck-name">${d.name}</span>
        <span class="quiz-deck-count">${d.word_count} words</span>
        ${tagsHtml}
        ${scoreHtml}
      </button>
    `;
  }).join("");

  listContainer.querySelectorAll(".quiz-deck-btn").forEach((btn) => {
    btn.addEventListener("click", () => startQuiz(btn.dataset.deckId));
  });
}

async function startQuiz(deckId) {
  const container = document.getElementById("quizContent");
  container.innerHTML = '<div class="loading"><div class="spinner"></div></div>';

  try {
    const res = await authFetch(`/yomitan/api/decks/${deckId}/words`);
    if (!res.ok) {
      container.innerHTML = '<div class="error">Failed to load words</div>';
      return;
    }
    const { words } = await res.json();

    if (words.length < 2) {
      container.innerHTML = '<div class="no-results">Need at least 2 words in the deck for a quiz.</div>';
      return;
    }

    currentQuizDeckId = deckId;
    quizWords = shuffleArray(words);
    quizIndex = 0;
    quizScore = { reading: 0, meaning: 0, total: quizWords.length };
    renderQuizQuestion();
  } catch {
    container.innerHTML = '<div class="error">Failed to start quiz</div>';
  }
}

function renderQuizQuestion() {
  const container = document.getElementById("quizContent");
  const word = quizWords[quizIndex];

  container.innerHTML = `
    <div class="quiz-progress">
      <div class="quiz-progress-bar">
        <div class="quiz-progress-fill" style="width: ${(quizIndex / quizWords.length) * 100}%"></div>
      </div>
      <span class="quiz-progress-text">${quizIndex + 1} / ${quizWords.length}</span>
    </div>
    <div class="quiz-card">
      <div class="quiz-term">${word.term}</div>
      <div class="quiz-step quiz-step-reading">
        <label class="quiz-label">Type the reading</label>
        <div class="quiz-input-row">
          <input type="text" class="quiz-reading-input" id="quizReadingInput" placeholder="ひらがなで..." autocomplete="off" />
          <button class="quiz-submit-btn" id="quizReadingSubmit">Check</button>
        </div>
        <div class="quiz-feedback" id="quizReadingFeedback"></div>
      </div>
      <div class="quiz-step quiz-step-meaning hidden" id="quizMeaningStep">
        <label class="quiz-label">Select the correct meaning</label>
        <div class="quiz-options" id="quizOptions"></div>
        <div class="quiz-feedback" id="quizMeaningFeedback"></div>
      </div>
    </div>
  `;

  // Bind wanakana to reading input
  quizReadingInput = document.getElementById("quizReadingInput");
  wanakana.bind(quizReadingInput, { IMEMode: true });
  quizReadingInput.focus();

  const submitBtn = document.getElementById("quizReadingSubmit");
  submitBtn.addEventListener("click", () => checkReading());
  quizReadingInput.addEventListener("keypress", (e) => {
    if (e.key === "Enter") checkReading();
  });
}

function checkReading() {
  const word = quizWords[quizIndex];
  const input = quizReadingInput.value.trim();
  const feedback = document.getElementById("quizReadingFeedback");

  if (!input) return;

  // Unbind wanakana before disabling
  wanakana.unbind(quizReadingInput);
  quizReadingInput.disabled = true;
  document.getElementById("quizReadingSubmit").disabled = true;

  const correct = input === word.reading || input === wanakana.toHiragana(word.reading);

  if (correct) {
    quizScore.reading++;
    feedback.innerHTML = '<span class="quiz-correct">Correct!</span>';
    quizReadingInput.classList.add("quiz-input-correct");
  } else {
    feedback.innerHTML = `<span class="quiz-incorrect">Incorrect — the reading is <strong>${word.reading}</strong></span>`;
    quizReadingInput.classList.add("quiz-input-incorrect");
  }

  // Show meaning step
  setTimeout(() => showMeaningStep(), 600);
}

function showMeaningStep() {
  const word = quizWords[quizIndex];
  const meaningStep = document.getElementById("quizMeaningStep");
  const optionsContainer = document.getElementById("quizOptions");

  meaningStep.classList.remove("hidden");

  // Build correct answer from this word's glossary
  const correctMeaning = word.glossary.slice(0, 3).join("; ");

  // Build distractors from other words in the quiz
  const otherWords = quizWords.filter((_, i) => i !== quizIndex);
  const distractors = shuffleArray(otherWords)
    .slice(0, 3)
    .map((w) => w.glossary.slice(0, 3).join("; "));

  // Combine and shuffle options
  const options = shuffleArray([
    { text: correctMeaning, correct: true },
    ...distractors.map((text) => ({ text, correct: false })),
  ]);

  optionsContainer.innerHTML = options
    .map((opt, i) => `
      <button class="quiz-option-btn" data-correct="${opt.correct}" data-index="${i}">
        ${opt.text}
      </button>
    `)
    .join("");

  optionsContainer.querySelectorAll(".quiz-option-btn").forEach((btn) => {
    btn.addEventListener("click", () => checkMeaning(btn));
  });

  // Scroll the meaning step into view
  meaningStep.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function checkMeaning(btn) {
  const feedback = document.getElementById("quizMeaningFeedback");
  const allBtns = document.querySelectorAll(".quiz-option-btn");
  const isCorrect = btn.dataset.correct === "true";

  // Disable all buttons
  allBtns.forEach((b) => {
    b.disabled = true;
    if (b.dataset.correct === "true") {
      b.classList.add("quiz-option-correct");
    }
  });

  if (isCorrect) {
    quizScore.meaning++;
    btn.classList.add("quiz-option-correct");
    feedback.innerHTML = '<span class="quiz-correct">Correct!</span>';
  } else {
    btn.classList.add("quiz-option-incorrect");
    feedback.innerHTML = '<span class="quiz-incorrect">Incorrect</span>';
  }

  // Show next button
  const nextBtn = document.createElement("button");
  nextBtn.className = "quiz-next-btn";
  nextBtn.textContent = quizIndex < quizWords.length - 1 ? "Next" : "See Results";
  nextBtn.addEventListener("click", () => {
    quizIndex++;
    if (quizIndex < quizWords.length) {
      renderQuizQuestion();
    } else {
      renderQuizResults();
    }
  });
  feedback.appendChild(nextBtn);
}

async function renderQuizResults() {
  const container = document.getElementById("quizContent");
  const readingPct = Math.round((quizScore.reading / quizScore.total) * 100);
  const meaningPct = Math.round((quizScore.meaning / quizScore.total) * 100);

  // Save score to backend
  if (currentQuizDeckId) {
    try {
      await authFetch("/yomitan/api/quiz/scores", {
        method: "POST",
        body: JSON.stringify({
          deckId: currentQuizDeckId,
          readingScore: quizScore.reading,
          meaningScore: quizScore.meaning,
          total: quizScore.total,
        }),
      });
    } catch { /* ignore */ }
  }

  container.innerHTML = `
    <div class="quiz-results">
      <h2 class="quiz-title">Quiz Complete</h2>
      <div class="quiz-results-grid">
        <div class="quiz-result-card">
          <div class="quiz-result-score">${quizScore.reading} / ${quizScore.total}</div>
          <div class="quiz-result-label">Readings</div>
          <div class="quiz-result-bar"><div class="quiz-result-fill" style="width: ${readingPct}%"></div></div>
        </div>
        <div class="quiz-result-card">
          <div class="quiz-result-score">${quizScore.meaning} / ${quizScore.total}</div>
          <div class="quiz-result-label">Meanings</div>
          <div class="quiz-result-bar"><div class="quiz-result-fill" style="width: ${meaningPct}%"></div></div>
        </div>
      </div>
      <button class="quiz-retry-btn" id="quizRetryBtn">Try Another Deck</button>
    </div>
  `;

  document.getElementById("quizRetryBtn").addEventListener("click", renderQuizDeckPicker);
}

// ── View tabs ──────────────────────────────────────────────────────────────────

document.querySelectorAll(".view-tab").forEach((tab) => {
  tab.addEventListener("click", async () => {
    document
      .querySelectorAll(".view-tab")
      .forEach((t) => t.classList.remove("active"));
    tab.classList.add("active");

    const view = tab.dataset.view;
    document.getElementById("viewSearch").classList.toggle("hidden", view !== "search");
    document.getElementById("viewDecks").classList.toggle("hidden", view !== "decks");
    document.getElementById("viewQuiz").classList.toggle("hidden", view !== "quiz");

    if (view === "decks") {
      await renderDecksView();
    } else if (view === "quiz") {
      await renderQuizDeckPicker();
    }
  });
});

// ── Query history ──────────────────────────────────────────────────────────────

const MAX_HISTORY_LENGTH = 50;
const HISTORY_STORAGE_KEY = "queryHistory";

function loadHistory() {
  try {
    const stored = localStorage.getItem(HISTORY_STORAGE_KEY);
    return stored ? JSON.parse(stored) : [];
  } catch {
    return [];
  }
}

function saveHistory(history) {
  localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(history));
}

function addToHistory(query) {
  if (!query || !query.trim()) return;

  let history = loadHistory();
  history = history.filter((item) => item !== query);
  history.unshift(query);
  if (history.length > MAX_HISTORY_LENGTH) {
    history = history.slice(0, MAX_HISTORY_LENGTH);
  }
  saveHistory(history);
  renderHistory();
}

function renderHistory() {
  const history = loadHistory();

  if (history.length === 0) {
    historyList.innerHTML = '<div class="history-empty">No history yet</div>';
    return;
  }

  historyList.innerHTML = history
    .map(
      (query) =>
        `<div class="history-item" data-query="${query}">${query}</div>`,
    )
    .join("");

  historyList.querySelectorAll(".history-item").forEach((item) => {
    item.addEventListener("click", () => {
      const query = item.dataset.query;
      searchInput.value = query;
      searchInput.dispatchEvent(new Event("input"));
      handleSearch();
    });
  });
}

renderHistory();

// ── Clipboard listener ─────────────────────────────────────────────────────────

const MAX_CLIPBOARD_LENGTH = 50;
const MIN_OCR_CONFIDENCE = 60;
let lastClipboardContent = "";
let lastImageHash = "";

clipboardToggle.checked = localStorage.getItem("clipboardEnabled") === "true";

clipboardToggle.addEventListener("change", () => {
  localStorage.setItem("clipboardEnabled", clipboardToggle.checked);
});

async function checkClipboard() {
  if (!clipboardToggle.checked) return;

  try {
    const clipboardItems = await navigator.clipboard.read();

    for (const item of clipboardItems) {
      const imageType = item.types.find((type) => type.startsWith("image/"));
      if (imageType) {
        const blob = await item.getType(imageType);
        const imageHash = `${blob.size}-${blob.type}`;
        if (imageHash !== lastImageHash) {
          lastImageHash = imageHash;
          await handleClipboardImage(blob);
        }
        return;
      }

      if (item.types.includes("text/plain")) {
        const blob = await item.getType("text/plain");
        const text = await blob.text();
        if (
          text &&
          text !== lastClipboardContent &&
          text.length <= MAX_CLIPBOARD_LENGTH
        ) {
          lastClipboardContent = text;
          searchInput.value = text;
          searchInput.dispatchEvent(new Event("input"));
          handleSearch();
        }
      }
    }
  } catch {
    // Clipboard access denied or unavailable
  }
}

async function handleClipboardImage(blob) {
  resultsContainer.innerHTML =
    '<div class="loading"><div class="spinner"></div><span style="margin-left: 12px; color: rgba(255,255,255,0.7);">Processing image...</span></div>';

  try {
    const formData = new FormData();
    formData.append("file", blob, "screenshot.png");

    const response = await fetch("/yomitan/ocr/", {
      method: "POST",
      headers: { Accept: "application/json" },
      body: formData,
    });

    const data = await response.json();

    if (data.words && data.words.length > 0) {
      if (data.type === "primary") {
        const text = data.words
          .filter((word) => word.confidence >= MIN_OCR_CONFIDENCE)
          .map((word) => word.text)
          .join("");

        if (text) {
          searchInput.value = text;
          searchInput.dispatchEvent(new Event("input"));
          handleSearch();
        } else {
          resultsContainer.innerHTML =
            '<div class="no-results">No text detected with sufficient confidence</div>';
        }
      } else if (data.type === "secondary") {
        searchInput.value = data.words;
        searchInput.dispatchEvent(new Event("input"));
        handleSearch();
      }
    } else {
      resultsContainer.innerHTML =
        '<div class="no-results">No text detected in image</div>';
    }
  } catch {
    resultsContainer.innerHTML =
      '<div class="error">Failed to process image</div>';
  }
}

window.addEventListener("focus", checkClipboard);
setInterval(checkClipboard, 500);

// ── Search ─────────────────────────────────────────────────────────────────────

async function handleSearch() {
  const query = searchInput.value.trim();
  if (!query) return;

  addToHistory(query);

  resultsContainer.innerHTML =
    '<div class="loading"><div class="spinner"></div></div>';

  try {
    const response = await fetch(
      `/yomitan/api/term/simple/${encodeURIComponent(query)}`,
    );
    const data = await response.json();
    renderResults(data.results);
  } catch {
    resultsContainer.innerHTML =
      '<div class="error">Failed to fetch results. Is the server running?</div>';
  }
}

function updateSaveButtons() {
  document.querySelectorAll(".save-word-btn").forEach((btn) => {
    const term = btn.dataset.term;
    const saved = savedTerms.has(term);
    btn.classList.toggle("saved", saved);
    btn.title = saved ? "Remove from saved words" : "Save word";
    btn.textContent = saved ? "★" : "☆";
  });
}

async function renderResults(results) {
  if (!results || results.length === 0) {
    resultsContainer.innerHTML =
      '<div class="no-results">No results found</div>';
    return;
  }

  const loggedIn = isLoggedIn();

  // Fetch deck membership for each saved term
  const deckMap = new Map();
  if (loggedIn) {
    const uniqueTerms = [...new Set(results.map((e) => e.term))];
    await Promise.all(
      uniqueTerms
        .filter((t) => savedTerms.has(t))
        .map(async (term) => {
          try {
            const res = await authFetch(`/yomitan/api/words/${encodeURIComponent(term)}/decks`);
            if (res.ok) {
              const { decks } = await res.json();
              deckMap.set(term, decks);
            }
          } catch { /* ignore */ }
        }),
    );
  }

  resultsContainer.innerHTML = results
    .map(
      (entry, index) => `
        <div class="entry" data-term="${entry.term}" data-index="${index}">
          <div class="entry-header">
            <span class="term">${entry.term}</span>
            <span class="reading">${entry.reading}</span>
            <span class="word-class">${entry.wordClasses.join(", ")}</span>
            ${
              loggedIn
                ? `<button class="save-word-btn ${savedTerms.has(entry.term) ? "saved" : ""}"
                     data-term="${entry.term}"
                     data-reading="${entry.reading}"
                     data-dictionary="${entry.dictionary}"
                     data-index="${index}"
                     title="${savedTerms.has(entry.term) ? "Remove from saved words" : "Save word"}">
                     ${savedTerms.has(entry.term) ? "★" : "☆"}
                   </button>`
                : ""
            }
          </div>
          ${
            deckMap.has(entry.term) && deckMap.get(entry.term).length > 0
              ? `<div class="entry-decks">
                  ${deckMap.get(entry.term).map((d) => `<span class="deck-tag">${d.name}</span>`).join("")}
                </div>`
              : ""
          }
          <div class="dictionary">${entry.dictionary}</div>
          <div class="senses">
            ${entry.senses
              .map(
                (sense, i) => `
                <div class="sense">
                  <div class="sense-header">
                    <span class="sense-number">${i + 1}</span>
                    <span class="pos">${sense.partsOfSpeech.join(" · ")}</span>
                  </div>
                  <ul class="glossary">
                    ${sense.glossary.map((g) => `<li>${g}</li>`).join("")}
                  </ul>
                  ${
                    sense.examples.length > 0
                      ? `<div class="examples">
                          ${sense.examples
                            .map(
                              (ex) => `
                            <div class="example">
                              <div class="example-jp">${ex.japanese}</div>
                              <div class="example-en">${ex.english}</div>
                            </div>`,
                            )
                            .join("")}
                        </div>`
                      : ""
                  }
                </div>`,
              )
              .join("")}
          </div>
          <div class="ai-section">
            <button class="ai-generate-btn" data-index="${index}">
              Generate sentence with AI
            </button>
            <div class="ai-spinner"></div>
            <div class="ai-result"></div>
          </div>
        </div>`,
    )
    .join("");

  // Save word buttons
  if (loggedIn) {
    document.querySelectorAll(".save-word-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const { term, reading, dictionary, index } = btn.dataset;
        const entry = results[Number(index)];
        // Collect first gloss from each sense for storage
        const glossary = entry.senses.flatMap((s) => s.glossary.slice(0, 2));

        if (savedTerms.has(term)) {
          const ok = await unsaveWord(term);
          if (ok) updateSaveButtons();
        } else {
          const ok = await saveWord(term, reading, dictionary, glossary);
          if (ok) updateSaveButtons();
        }
      });
    });
  }

  // AI buttons
  document.querySelectorAll(".ai-generate-btn").forEach((btn) => {
    btn.addEventListener("click", handleGenerateSentence);
  });
}

async function handleGenerateSentence(e) {
  const btn = e.target;
  const entry = btn.closest(".entry");
  const term = entry.dataset.term;
  const aiSection = entry.querySelector(".ai-section");
  const spinner = aiSection.querySelector(".ai-spinner");
  const resultDiv = aiSection.querySelector(".ai-result");

  btn.disabled = true;
  btn.classList.add("disabled");
  spinner.classList.add("active");

  try {
    const response = await authFetch("/yomitan/api/ai/sentence", {
      method: "POST",
      body: JSON.stringify({ term }),
    });
    if (!response.ok) throw new Error("backend error");
    const { sentence } = await response.json();
    resultDiv.innerHTML = `<div class="ai-sentence">${sentence.replace(/\n/g, "<br>")}</div>`;
  } catch {
    resultDiv.innerHTML = `<div class="ai-error">Failed to generate sentence</div>`;
    btn.disabled = false;
    btn.classList.remove("disabled");
  } finally {
    spinner.classList.remove("active");
  }
}

searchBtn.addEventListener("click", handleSearch);

searchInput.addEventListener("keypress", (e) => {
  if (e.key === "Enter") handleSearch();
});

// ── Teacher mode ──────────────────────────────────────────────────────────────
// Minimalist Japanese UI rendered into #teacherApp. State machine:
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
  studentTags: [],           // populated when entering student detail view
  includeDeckTag: null,      // single-select: tag id to require
  excludeDeckTags: new Set(),// multi-select: tag ids to hide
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

function enterTeacherMode() {
  document.getElementById("studentApp").classList.add("hidden");
  document.getElementById("authBar").classList.remove("hidden");
  document.getElementById("historySidebar")?.classList.add("hidden");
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
      <div class="teacher-section-title">新しい生徒を追加</div>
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
  if (students.length === 0) {
    listEl.innerHTML = `<div class="teacher-empty">まだ生徒がいません</div>`;
    return;
  }
  const { items, page, totalPages } = paginate(students, teacherState.studentsPage);
  listEl.innerHTML = items.map((s) => `
    <div class="teacher-list-item" data-email="${s.student_email}" data-name="${s.display_name || ""}">
      <div>
        <div class="teacher-list-item-main">${s.display_name || s.student_email}</div>
        ${s.display_name ? `<div class="teacher-list-item-sub">${s.student_email}</div>` : ""}
      </div>
      <button class="teacher-unenroll-btn" data-email="${s.student_email}" data-name="${s.display_name || s.student_email}" title="登録解除">×</button>
    </div>
  `).join("");
  listEl.querySelectorAll(".teacher-list-item").forEach((item) => {
    item.addEventListener("click", (e) => {
      if (e.target.closest(".teacher-unenroll-btn")) return;
      teacherState.view = "student";
      teacherState.studentEmail = item.dataset.email;
      teacherState.activeStudent = {
        email: item.dataset.email,
        name: item.dataset.name || item.dataset.email,
      };
      teacherState.showAllDecks = false;
      teacherState.decksPage = 1;
      teacherState.includeDeckTag = null;
      teacherState.excludeDeckTags = new Set();
      teacherState.studentTags = [];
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

  const tagButtons = (cls) => teacherState.studentTags.length
    ? teacherState.studentTags.map((t) => `
        <button class="tag-filter-btn ${cls}" data-tag-id="${t.id}" style="--tag-color: ${t.color}">${t.name}</button>
      `).join("")
    : `<span class="tag-filter-empty">生徒のタグはまだありません</span>`;

  const studentName = teacherState.activeStudent?.name || email;
  root.innerHTML = `
    ${teacherHeader({ title: studentName, backTo: true, subtitle: "生徒のデッキ" })}
    <div class="teacher-toggle-row">
      <label>
        <input type="checkbox" id="teacherDecksToggle" ${teacherState.showAllDecks ? "" : "checked"} />
        自分が割り当てたデッキのみ表示
      </label>
    </div>
    <div class="teacher-filter-row">
      <div class="teacher-filter-label">タグで絞り込み（生徒のタグ）</div>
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

  // Mark currently-active filter buttons.
  document.querySelectorAll("#teacherIncludeTagBar .tag-filter-btn").forEach((b) => {
    if (Number(b.dataset.tagId) === teacherState.includeDeckTag) b.classList.add("active");
    b.addEventListener("click", () => {
      const tagId = Number(b.dataset.tagId);
      if (teacherState.includeDeckTag === tagId) {
        teacherState.includeDeckTag = null;
        b.classList.remove("active");
      } else {
        teacherState.includeDeckTag = tagId;
        document.querySelectorAll("#teacherIncludeTagBar .tag-filter-btn").forEach((x) => x.classList.remove("active"));
        b.classList.add("active");
      }
      teacherState.decksPage = 1;
      loadTeacherStudentDecks();
    });
  });

  document.querySelectorAll("#teacherExcludeTagBar .tag-exclude-btn").forEach((b) => {
    if (teacherState.excludeDeckTags.has(Number(b.dataset.tagId))) b.classList.add("active");
    b.addEventListener("click", () => {
      const tagId = Number(b.dataset.tagId);
      if (teacherState.excludeDeckTags.has(tagId)) {
        teacherState.excludeDeckTags.delete(tagId);
        b.classList.remove("active");
      } else {
        teacherState.excludeDeckTags.add(tagId);
        b.classList.add("active");
      }
      teacherState.decksPage = 1;
      loadTeacherStudentDecks();
    });
  });

  wireBackButton(() => {
    teacherState.view = "students";
    teacherState.activeStudent = null;
    renderTeacherView();
  });

  document.getElementById("teacherDecksToggle").addEventListener("change", (e) => {
    teacherState.showAllDecks = !e.target.checked;
    teacherState.decksPage = 1;
    loadTeacherStudentDecks();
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

  const me = localStorage.getItem(AUTH_EMAIL_KEY);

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
  const assignedToStudent = [];
  await Promise.all(myDecks.map(async (d) => {
    const r = await authFetch(`/yomitan/api/decks/${d.id}/assignments`);
    if (!r.ok) return;
    const { assignments } = await r.json();
    if (assignments.some((a) => a.user_email === email)) {
      assignedToStudent.push({ ...d, source: "assigned" });
    }
  }));

  // Clear any stale pagination from a previous render.
  listEl.nextElementSibling?.classList.contains("teacher-pagination") && listEl.nextElementSibling.remove();

  const allRows = teacherState.showAllDecks
    ? [...assignedToStudent, ...studentDecks.map((d) => ({ ...d, source: "student" }))]
    : assignedToStudent;

  const filterActive = teacherState.includeDeckTag != null || teacherState.excludeDeckTags.size > 0;

  // Tags fetch: when a filter is active, we need tags for ALL rows to filter accurately.
  // Otherwise just the page we're about to show.
  const deckTagsMap = new Map();
  if (filterActive) {
    await Promise.all(allRows.map(async (d) => {
      const r = await authFetch(`/yomitan/api/decks/${d.id}/tags`);
      deckTagsMap.set(d.id, r.ok ? ((await r.json()).tags || []) : []);
    }));
  }

  // Apply include/exclude filters.
  const rows = allRows.filter((d) => {
    if (!filterActive) return true;
    const tagIds = (deckTagsMap.get(d.id) || []).map((t) => t.id);
    if (teacherState.includeDeckTag != null && !tagIds.includes(teacherState.includeDeckTag)) return false;
    if ([...teacherState.excludeDeckTags].some((id) => tagIds.includes(id))) return false;
    return true;
  });

  if (rows.length === 0) {
    listEl.innerHTML = `<div class="teacher-empty">${
      filterActive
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
    const tagsRow = tags.length
      ? `<div class="teacher-list-item-tags">${tags.map((t) => `<span class="teacher-tag-pill" style="--tag-color: ${t.color}">${t.name}</span>`).join("")}</div>`
      : "";
    const score = teacherState.studentScoresMap?.get(d.id);
    const scorePill = score
      ? `<span class="teacher-score-pill" title="生徒の最新スコア">読み ${Math.round((score.reading_score / score.total) * 100)}% ・ 意味 ${Math.round((score.meaning_score / score.total) * 100)}%</span>`
      : `<span class="teacher-score-pill teacher-score-none">未受験</span>`;
    // Only assigned (teacher-owned) decks can be deleted by the teacher.
    const deleteBtn = d.source === "assigned"
      ? `<button class="teacher-unenroll-btn teacher-delete-deck-btn" data-deck-id="${d.id}" data-name="${d.name}" title="デッキを削除">×</button>`
      : "";
    return `
    <div class="teacher-list-item" data-deck-id="${d.id}" data-owner="${d.owner_email}" data-name="${d.name}" data-source="${d.source}">
      <div>
        <div class="teacher-list-item-main">${d.name}</div>
        <div class="teacher-list-item-sub">${d.word_count}語 ・ ${d.source === "assigned" ? "割り当て済み" : "生徒のデッキ"} ・ ${scorePill}</div>
        ${tagsRow}
      </div>
      ${deleteBtn}
    </div>
  `;
  }).join("");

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
  const isOwned = source === "assigned";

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

  const res = await authFetch(`/yomitan/api/decks/${id}/words`);
  const listEl = document.getElementById("teacherDeckWords");
  if (!res.ok) {
    listEl.innerHTML = `<div class="teacher-empty">読み込みに失敗しました</div>`;
    return;
  }
  const { words } = await res.json();
  if (words.length === 0) {
    listEl.innerHTML = `<div class="teacher-empty">まだ単語がありません</div>`;
    return;
  }
  listEl.innerHTML = words.map((w) => `
    <div class="teacher-list-item" data-word-id="${w.id}" data-term="${w.term}" style="cursor: default">
      <div>
        <div class="teacher-list-item-main">${w.term} <span style="color:#888;font-size:0.85em">[${w.reading}]</span></div>
        <div class="teacher-list-item-sub">${w.glossary.slice(0, 3).join(" / ")}${w.dictionary === "custom" ? " ・ カスタム" : ""}</div>
      </div>
      ${isOwned ? `<button class="teacher-unenroll-btn" data-word-id="${w.id}" data-term="${w.term}" title="削除">×</button>` : ""}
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

// ── Init ───────────────────────────────────────────────────────────────────────

function enterStudentMode() {
  document.getElementById("teacherApp").classList.add("hidden");
  document.getElementById("studentApp").classList.remove("hidden");
  document.getElementById("historySidebar")?.classList.remove("hidden");
}

async function init() {
  if (isLoggedIn()) {
    hideLoginOverlay();
    if (getRole() === "teacher") {
      enterTeacherMode();
    } else {
      enterStudentMode();
      await loadSavedWords();
    }
  } else {
    showLoginOverlay();
  }
}

init();
