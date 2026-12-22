// Student mode: dictionary lookup UI, saved words, decks, quiz, search history,
// and the clipboard-watching auto-search (text + image OCR).

import * as wanakana from "wanakana";
import escapeHtml from "lodash/escape.js";
import {
    authFetch,
    getStoredEmail,
    isLoggedIn,
    showLoginOverlay,
    showLoginToast,
} from "./auth.js";

/** Suffix to apply on tags owned by someone else (e.g. teacher tags on
 *  assigned decks) so the student can tell them apart from their own. */
function tagLabel(t) {
    return t.user_email && t.user_email !== getStoredEmail()
        ? `(先生) ${t.name}`
        : t.name;
}

const searchInput = document.getElementById("searchInput");
const searchBtn = document.getElementById("searchBtn");
const resultsContainer = document.getElementById("results");
const clipboardToggle = document.getElementById("clipboardToggle");
const historyList = document.getElementById("historyList");

// Bind wanakana to convert romaji to hiragana as you type
wanakana.bind(searchInput, { IMEMode: true });

/** Toggle DOM visibility to show the student app shell. */
export function enterStudentMode() {
    document.getElementById("teacherApp").classList.add("hidden");
    document.getElementById("studentApp").classList.remove("hidden");
    document.getElementById("historySidebar")?.classList.remove("hidden");
    // Hide the top-left home link on the student view — the teacher banner
    // sits in the same corner. The page h1 already serves the title role here.
    document.getElementById("homeLink")?.classList.add("hidden");
    if (isLoggedIn()) loadMyTeacher();
}

/** Render the "Your teacher: X [Unenroll]" banner inside #studentApp. */
async function loadMyTeacher() {
    const host = document.getElementById("studentApp");
    if (!host) return;
    let bar = document.getElementById("myTeacherBar");
    if (!bar) {
        bar = document.createElement("div");
        bar.id = "myTeacherBar";
        bar.className = "my-teacher-bar hidden";
        host.insertBefore(bar, host.firstChild.nextSibling); // after the <h1>
    }
    try {
        const res = await authFetch("/yomitan/api/student/teacher");
        if (!res.ok) {
            bar.classList.add("hidden");
            return;
        }
        const { teacher } = await res.json();
        if (!teacher) {
            bar.classList.add("hidden");
            return;
        }
        const label = teacher.display_name || teacher.teacher_email;
        bar.innerHTML = `
      <span class="my-teacher-label">先生: <strong>${escapeHtml(label)}</strong></span>
      <span class="student-status-pill student-status-enrolled">Enrolled</span>
      <button id="myTeacherUnenrollBtn" class="my-teacher-unenroll-btn">Remove enrollment</button>
    `;
        bar.classList.remove("hidden");
        document
            .getElementById("myTeacherUnenrollBtn")
            ?.addEventListener("click", async () => {
                if (!confirm(`${label} との連携を解除しますか？`)) return;
                const r = await authFetch("/yomitan/api/student/teacher", {
                    method: "DELETE",
                });
                if (r.ok) {
                    bar.classList.add("hidden");
                } else {
                    alert("解除に失敗しました");
                }
            });
    } catch {
        bar.classList.add("hidden");
    }
}

// ── Saved words ────────────────────────────────────────────────────────────────

/** In-memory set of saved terms for O(1) lookup in the UI */
let savedTerms = new Set();

export async function loadSavedWords() {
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
    "#e94560",
    "#667eea",
    "#2ecc71",
    "#f39c12",
    "#9b59b6",
    "#1abc9c",
    "#e67e22",
    "#3498db",
    "#e74c3c",
    "#00cec9",
    "#fd79a8",
    "#6c5ce7",
    "#00b894",
    "#fdcb6e",
    "#a29bfe",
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
    const assigners = [
        ...new Set(
            decks
                .filter((d) => !(d.owned === undefined ? true : !!d.owned))
                .map((d) => d.owner_email),
        ),
    ].filter(Boolean);
    if (assigners.length === 0) return "";
    return assigners
        .map(
            (email) => `
    <button class="tag-filter-btn assigner-chip${exclude ? " tag-exclude-btn" : ""}" data-assigner="${email}" title="Assigned by ${email}">
      Assigned
    </button>
  `,
        )
        .join("");
}

async function loadAllTags() {
    if (!isLoggedIn()) return;
    try {
        const res = await authFetch("/yomitan/api/tags");
        if (res.ok) {
            const data = await res.json();
            allTags = data.tags;
        }
    } catch {
        /* ignore */
    }
}

async function loadRecentTags() {
    if (!isLoggedIn()) return [];
    try {
        const res = await authFetch("/yomitan/api/tags?limit=10");
        if (res.ok) {
            const data = await res.json();
            return data.tags;
        }
    } catch {
        /* ignore */
    }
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
    } catch {
        /* ignore */
    }
    return [];
}

async function deleteTag(tagId) {
    const res = await authFetch(`/yomitan/api/tags/${tagId}`, {
        method: "DELETE",
    });
    if (res.ok) await loadAllTags();
    return res.ok;
}

function nextTagColor() {
    const usedColors = allTags.map((t) => t.color);
    return (
        TAG_COLORS.find((c) => !usedColors.includes(c)) ||
        TAG_COLORS[Math.floor(Math.random() * TAG_COLORS.length)]
    );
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
            container.innerHTML =
                '<div class="error">Failed to load decks</div>';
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
          ${
              recentTags.length > 0
                  ? recentTags
                        .map(
                            (t) => `
              <button class="tag-filter-btn" data-tag-id="${t.id}" style="--tag-color: ${t.color}">
                ${tagLabel(t)}
              </button>`,
                        )
                        .join("")
                  : ""
          }
          ${assignerChipsHTML(allDecks)}
          ${recentTags.length === 0 && !allDecks.some((d) => !d.owned) ? '<span class="tag-filter-empty">No tags yet</span>' : ""}
        </div>
      </div>
      <div class="quiz-filter-row">
        <label class="quiz-filter-label">Exclude by tag</label>
        <div class="tag-filter-bar" id="decksExcludeTagBar">
          ${
              recentTags.length > 0
                  ? recentTags
                        .map(
                            (t) => `
              <button class="tag-filter-btn tag-exclude-btn" data-tag-id="${t.id}" style="--tag-color: ${t.color}">
                ${tagLabel(t)}
              </button>`,
                        )
                        .join("")
                  : ""
          }
          ${assignerChipsHTML(allDecks, { exclude: true })}
          ${recentTags.length === 0 && !allDecks.some((d) => !d.owned) ? '<span class="tag-filter-empty">No tags yet</span>' : ""}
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
    container
        .querySelectorAll("#decksTagFilterBar .tag-filter-btn")
        .forEach((btn) => {
            btn.addEventListener("click", () => {
                const clearAllActive = () =>
                    container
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
    container
        .querySelectorAll("#decksExcludeTagBar .tag-exclude-btn")
        .forEach((btn) => {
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

    document
        .getElementById("decksNameSearch")
        .addEventListener("input", applyAllDecksFilters);

    const wordInput = document.getElementById("decksWordSearch");
    wanakana.bind(wordInput, { IMEMode: true });

    const dates = allDecks
        .map((d) => d.name)
        .filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n))
        .sort();
    if (dates.length > 0) {
        document.getElementById("decksDateFrom").min = dates[0];
        document.getElementById("decksDateTo").max = dates[dates.length - 1];
    }

    renderFilteredDeckEntries(allDecks);

    document
        .getElementById("decksDateFrom")
        .addEventListener("change", applyAllDecksFilters);
    document
        .getElementById("decksDateTo")
        .addEventListener("change", applyAllDecksFilters);

    document
        .getElementById("decksWordSearchBtn")
        .addEventListener("click", applyDecksWordFilter);
    wordInput.addEventListener("keypress", (e) => {
        if (e.key === "Enter") applyDecksWordFilter();
    });

    document
        .getElementById("decksClearFilters")
        .addEventListener("click", () => {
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
            container
                .querySelectorAll(".tag-filter-btn")
                .forEach((b) => b.classList.remove("active"));
            container
                .querySelectorAll(".tag-exclude-btn")
                .forEach((b) => b.classList.remove("active"));
            renderFilteredDeckEntries(allDecks);
        });
}

async function applyAllDecksFilters() {
    const from = document.getElementById("decksDateFrom").value;
    const to = document.getElementById("decksDateTo").value;
    const nameQuery = (document.getElementById("decksNameSearch")?.value || "")
        .trim()
        .toLowerCase();
    const listContainer = document.getElementById("decksFilteredList");
    listContainer.innerHTML =
        '<div class="loading"><div class="spinner"></div></div>';

    try {
        // If tag filter is active, fetch filtered decks from server
        let baseDeckList = allDecks;
        if (selectedTagFilter) {
            const res = await authFetch(
                `/yomitan/api/decks?tag=${selectedTagFilter}`,
            );
            if (res.ok) {
                const { decks } = await res.json();
                const tagDeckIds = new Set(decks.map((d) => d.id));
                baseDeckList = allDecks.filter((d) => tagDeckIds.has(d.id));
            }
        }

        let filtered = baseDeckList;
        if (nameQuery)
            filtered = filtered.filter((d) =>
                d.name.toLowerCase().includes(nameQuery),
            );
        if (from) filtered = filtered.filter((d) => d.name >= from);
        if (to) filtered = filtered.filter((d) => d.name <= to);

        // Synthetic assigner filters — purely client-side on owner_email.
        if (selectedAssignerFilter) {
            filtered = filtered.filter(
                (d) => !d.owned && d.owner_email === selectedAssignerFilter,
            );
        }
        if (excludedAssignerFilters.size > 0) {
            filtered = filtered.filter(
                (d) => d.owned || !excludedAssignerFilters.has(d.owner_email),
            );
        }

        // Exclude by tags (multi-select)
        if (excludedTagFilters.size > 0) {
            const excludeSets = await Promise.all(
                [...excludedTagFilters].map(async (tagId) => {
                    const res = await authFetch(
                        `/yomitan/api/decks?tag=${tagId}`,
                    );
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
    listContainer.innerHTML =
        '<div class="loading"><div class="spinner"></div></div>';

    try {
        const res = await authFetch(
            `/yomitan/api/words/${encodeURIComponent(term)}/decks`,
        );
        if (!res.ok) {
            renderFilteredDeckEntries([]);
            return;
        }
        const { decks: matchingDecks } = await res.json();
        const matchingIds = new Set(matchingDecks.map((d) => d.id));

        const from = document.getElementById("decksDateFrom").value;
        const to = document.getElementById("decksDateTo").value;
        const nameQuery = (
            document.getElementById("decksNameSearch")?.value || ""
        )
            .trim()
            .toLowerCase();
        let filtered = allDecks.filter((d) => matchingIds.has(d.id));
        if (nameQuery)
            filtered = filtered.filter((d) =>
                d.name.toLowerCase().includes(nameQuery),
            );
        if (from) filtered = filtered.filter((d) => d.name >= from);
        if (to) filtered = filtered.filter((d) => d.name <= to);

        if (selectedTagFilter) {
            try {
                const tagRes = await authFetch(
                    `/yomitan/api/decks?tag=${selectedTagFilter}`,
                );
                if (tagRes.ok) {
                    const { decks: tagDecks } = await tagRes.json();
                    const tagDeckIds = new Set(tagDecks.map((d) => d.id));
                    filtered = filtered.filter((d) => tagDeckIds.has(d.id));
                }
            } catch {
                /* ignore */
            }
        }

        // Assigner filters (synthetic)
        if (selectedAssignerFilter) {
            filtered = filtered.filter(
                (d) => !d.owned && d.owner_email === selectedAssignerFilter,
            );
        }
        if (excludedAssignerFilters.size > 0) {
            filtered = filtered.filter(
                (d) => d.owned || !excludedAssignerFilters.has(d.owner_email),
            );
        }

        // Exclude by tags
        if (excludedTagFilters.size > 0) {
            const excludeSets = await Promise.all(
                [...excludedTagFilters].map(async (tagId) => {
                    const res2 = await authFetch(
                        `/yomitan/api/decks?tag=${tagId}`,
                    );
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
        listContainer.innerHTML =
            '<div class="no-results">No decks match your filters.</div>';
        if (paginationContainer) paginationContainer.innerHTML = "";
        return;
    }

    lastFilteredDecks = decks;
    if (resetPage) decksCurrentPage = 0;

    const totalPages = Math.ceil(decks.length / DECKS_PAGE_SIZE);
    if (decksCurrentPage >= totalPages) decksCurrentPage = totalPages - 1;
    const pageDecks = decks.slice(
        decksCurrentPage * DECKS_PAGE_SIZE,
        (decksCurrentPage + 1) * DECKS_PAGE_SIZE,
    );

    // Render pagination
    if (paginationContainer) {
        if (totalPages > 1) {
            paginationContainer.innerHTML = `
        <button class="deck-page-btn" id="decksPrev" ${decksCurrentPage === 0 ? "disabled" : ""}>Prev</button>
        <span class="deck-page-info">${decksCurrentPage + 1} / ${totalPages}</span>
        <button class="deck-page-btn" id="decksNext" ${decksCurrentPage >= totalPages - 1 ? "disabled" : ""}>Next</button>
      `;
            document
                .getElementById("decksPrev")
                ?.addEventListener("click", () => {
                    decksCurrentPage--;
                    renderFilteredDeckEntries(lastFilteredDecks, false);
                });
            document
                .getElementById("decksNext")
                ?.addEventListener("click", () => {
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
        .map((d) => {
            const tags = deckTagsMap.get(d.id) || [];
            // SQLite returns 0/1 for the CTE's `owned` column; treat undefined as owned for back-compat.
            const owned = d.owned === undefined ? true : !!d.owned;
            const ownerOnlyButtons = owned
                ? `<button class="deck-merge-btn" data-deck-id="${d.id}" data-deck-name="${d.name}" title="Merge into another deck">⤵</button>
             <button class="deck-delete-btn" data-deck-id="${d.id}" title="Delete deck">🗑</button>`
                : "";
            // Tags owned by someone else (teacher) get a (先生) suffix and no
            // remove × (only the owner can remove their own tag).
            const tagPill = (t) => {
                const ownTag =
                    !t.user_email || t.user_email === getStoredEmail();
                return ownTag
                    ? `<span class="deck-tag-pill" style="--tag-color: ${t.color}" data-tag-id="${t.id}" data-deck-id="${d.id}">
               ${tagLabel(t)}
               <button class="tag-remove-x" data-tag-id="${t.id}" data-deck-id="${d.id}">×</button>
             </span>`
                    : `<span class="deck-tag-pill" style="--tag-color: ${t.color}" data-tag-id="${t.id}" data-deck-id="${d.id}">${tagLabel(t)}</span>`;
            };
            const addTagBtn = owned
                ? `<button class="deck-add-tag-btn" data-deck-id="${d.id}" title="Add tag">+ tag</button>`
                : "";
            const assignedByPill = !owned
                ? `<span class="deck-assigned-by-pill" title="Assigned by ${d.owner_email}">Assigned</span>`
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
        })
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
            showMergePicker(
                btn,
                Number(btn.dataset.deckId),
                btn.dataset.deckName,
            );
        });
    });
    listContainer.querySelectorAll(".deck-header").forEach((header) => {
        header.addEventListener("click", (e) => {
            if (
                e.target.closest(".deck-toggle-btn") ||
                e.target.closest(".deck-delete-btn") ||
                e.target.closest(".deck-merge-btn")
            )
                return;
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
    document
        .querySelectorAll(".merge-picker-dropdown")
        .forEach((el) => el.remove());

    // Destinations must be decks the caller owns — backend rejects merges
    // into someone else's deck (e.g. a teacher's assigned deck).
    const otherDecks = allDecks.filter(
        (d) => d.id !== sourceId && (d.owned === undefined || !!d.owned),
    );
    if (otherDecks.length === 0) return;

    const dropdown = document.createElement("div");
    dropdown.className = "merge-picker-dropdown";
    dropdown.innerHTML = `
    <div class="merge-picker-header">Merge "${sourceName}" into:</div>
    <input type="text" class="merge-picker-search" placeholder="Search decks..." autocomplete="off" />
    <div class="merge-picker-list">
      ${otherDecks
          .map(
              (d) => `
        <button class="merge-picker-item" data-dest-id="${d.id}" data-dest-name="${d.name}">
          ${d.name} <span class="merge-picker-count">${d.word_count} words</span>
        </button>
      `,
          )
          .join("")}
    </div>
  `;

    anchorBtn.closest(".deck-header").appendChild(dropdown);

    // Search filter
    const searchInput = dropdown.querySelector(".merge-picker-search");
    searchInput.addEventListener("input", () => {
        const q = searchInput.value.trim().toLowerCase();
        dropdown.querySelectorAll(".merge-picker-item").forEach((item) => {
            item.style.display = item.dataset.destName.toLowerCase().includes(q)
                ? ""
                : "none";
        });
    });

    // Merge on click
    dropdown.querySelectorAll(".merge-picker-item").forEach((item) => {
        item.addEventListener("click", async () => {
            const destId = Number(item.dataset.destId);
            const destName = item.dataset.destName;
            if (
                !confirm(
                    `Merge "${sourceName}" into "${destName}"? This will move all words and delete "${sourceName}".`,
                )
            )
                return;

            item.disabled = true;
            item.textContent = "Merging...";

            const res = await authFetch(
                `/yomitan/api/decks/${destId}/merge/${sourceId}`,
                { method: "POST" },
            );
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
    document
        .querySelectorAll(".tag-picker-dropdown")
        .forEach((el) => el.remove());

    const dropdown = document.createElement("div");
    dropdown.className = "tag-picker-dropdown";

    const existingTagIds = new Set(
        [...anchorBtn.parentElement.querySelectorAll(".deck-tag-pill")].map(
            (p) => Number(p.dataset.tagId),
        ),
    );

    // Only show tags the caller owns — backend rejects attaching tags you don't own.
    const myEmail = getStoredEmail();
    const availableTags = allTags.filter(
        (t) => !existingTagIds.has(t.id) && (!t.user_email || t.user_email === myEmail),
    );

    dropdown.innerHTML = `
    <div class="tag-picker-create">
      <input type="text" class="tag-picker-input" placeholder="New tag name..." />
      <div class="tag-picker-colors">
        ${TAG_COLORS.map((c) => `<button class="tag-color-swatch" data-color="${c}" style="background: ${c}"></button>`).join("")}
      </div>
      <button class="tag-picker-create-btn">Create</button>
    </div>
    ${
        availableTags.length > 0
            ? `
      <div class="tag-picker-divider"></div>
      <div class="tag-picker-list">
        ${availableTags
            .map(
                (t) => `
          <button class="tag-picker-item" data-tag-id="${t.id}" style="--tag-color: ${t.color}">
            ${tagLabel(t)}
          </button>
        `,
            )
            .join("")}
      </div>
    `
            : ""
    }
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
    dropdown
        .querySelector(".tag-picker-create-btn")
        .addEventListener("click", async () => {
            const input = dropdown.querySelector(".tag-picker-input");
            const name = input.value.trim();
            if (!name) return;
            const tag = await createTag(name, selectedColor);
            if (tag) {
                await addTagToDeck(deckId, tag.id);
                dropdown.remove();
                // Re-render this deck's pills AND the include/exclude filter
                // chip bars at the top of the page (otherwise the freshly
                // created tag is missing from both filter bars until the next
                // full decks-view render).
                await refreshDeckTags(deckId);
                renderDecksUI();
            }
        });

    dropdown
        .querySelector(".tag-picker-input")
        .addEventListener("keypress", (e) => {
            if (e.key === "Enter")
                dropdown.querySelector(".tag-picker-create-btn").click();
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
    const row = document.querySelector(
        `.deck-tags-row[data-deck-id="${deckId}"]`,
    );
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
        pill.innerHTML = `${tagLabel(t)} <button class="tag-remove-x" data-tag-id="${t.id}" data-deck-id="${deckId}">×</button>`;
        pill.querySelector(".tag-remove-x").addEventListener(
            "click",
            async (e) => {
                e.stopPropagation();
                const res = await removeTagFromDeck(deckId, t.id);
                if (res.ok) pill.remove();
            },
        );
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
    bar.innerHTML =
        recentTags.length > 0
            ? recentTags
                  .map(
                      (t) => `
        <button class="tag-filter-btn${selectedTagFilter === t.id ? " active" : ""}" data-tag-id="${t.id}" style="--tag-color: ${t.color}">
          ${tagLabel(t)}
        </button>`,
                  )
                  .join("")
            : '<span class="tag-filter-empty">No tags yet</span>';

    bar.querySelectorAll(".tag-filter-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
            const tagId = Number(btn.dataset.tagId);
            if (selectedTagFilter === tagId) {
                selectedTagFilter = null;
                btn.classList.remove("active");
            } else {
                selectedTagFilter = tagId;
                bar.querySelectorAll(".tag-filter-btn").forEach((b) =>
                    b.classList.remove("active"),
                );
                btn.classList.add("active");
            }
            applyAllDecksFilters();
        });
    });
}

async function deleteDeck(deckId) {
    if (!confirm("Delete this deck and remove all its words?")) return;
    try {
        const res = await authFetch(`/yomitan/api/decks/${deckId}`, {
            method: "DELETE",
        });
        if (res.ok) {
            const entry = document.querySelector(
                `.deck-entry[data-deck-id="${deckId}"]`,
            );
            entry.remove();
            // Remove from in-memory list too
            allDecks = allDecks.filter((d) => String(d.id) !== String(deckId));
            const remaining = document.querySelectorAll(".deck-entry").length;
            if (remaining === 0) {
                const listContainer =
                    document.getElementById("decksFilteredList");
                if (listContainer) {
                    listContainer.innerHTML =
                        '<div class="no-results">No decks match your filters.</div>';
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
            wordsContainer.innerHTML =
                '<div class="error">Failed to load words</div>';
            return;
        }
        const { words, access } = await res.json();
        const owned = access ? !!access.owned : true;

        if (words.length === 0) {
            wordsContainer.innerHTML =
                '<div class="no-results">No words in this deck</div>';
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
                const res = await authFetch(
                    `/yomitan/api/decks/${dId}/words/${wordId}`,
                    {
                        method: "DELETE",
                    },
                );
                if (res.ok) {
                    rbtn.closest(".saved-word-entry").remove();
                    // Update the count in the deck header
                    const deckEntry = document.querySelector(
                        `.deck-entry[data-deck-id="${dId}"]`,
                    );
                    const countEl = deckEntry.querySelector(".deck-count");
                    const remaining =
                        wordsContainer.querySelectorAll(
                            ".saved-word-entry",
                        ).length;
                    countEl.textContent = `${remaining} word${remaining !== 1 ? "s" : ""}`;
                    if (remaining === 0) {
                        wordsContainer.innerHTML =
                            '<div class="no-results">No words in this deck</div>';
                    }
                }
            });
        });
    } catch {
        wordsContainer.innerHTML =
            '<div class="error">Failed to load words</div>';
    }
}

// ── Quiz ──────────────────────────────────────────────────────────────────────

let quizWords = [];
let quizIndex = 0;
let quizScore = { reading: 0, meaning: 0, total: 0 };
// Quiz mode: 'deck' = picked from a specific deck (existing flow);
// 'review' = SRS queue from /api/review/due. Same renderer in both cases.
let quizMode = "deck";
let quizCardShownAt = 0;
let reviewQueueMeta = { total_due: 0, cap: 30 };
// Per-word right/wrong, parallel to quizWords. Sent to backend on submit so
// the teacher view can show which specific words the student got wrong.
let quizWordResults = [];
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
    container.innerHTML =
        '<div class="loading"><div class="spinner"></div></div>';

    try {
        const [decksRes, scoresRes] = await Promise.all([
            authFetch("/yomitan/api/decks"),
            authFetch("/yomitan/api/quiz/scores/latest"),
            loadAllTags(),
        ]);
        if (!decksRes.ok) {
            container.innerHTML =
                '<div class="error">Failed to load decks</div>';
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
            container.innerHTML =
                '<div class="no-results">No decks available. Save some words first!</div>';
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
            ${
                recentTags.length > 0
                    ? recentTags
                          .map(
                              (t) => `
                <button class="tag-filter-btn" data-tag-id="${t.id}" style="--tag-color: ${t.color}">
                  ${tagLabel(t)}
                </button>`,
                          )
                          .join("")
                    : ""
            }
            ${assignerChipsHTML(allQuizDecks)}
            ${recentTags.length === 0 && !allQuizDecks.some((d) => !d.owned) ? '<span class="tag-filter-empty">No tags yet</span>' : ""}
          </div>
        </div>
        <div class="quiz-filter-row">
          <label class="quiz-filter-label">Exclude by tag</label>
          <div class="tag-filter-bar" id="quizExcludeTagBar">
            ${
                recentTags.length > 0
                    ? recentTags
                          .map(
                              (t) => `
                <button class="tag-filter-btn tag-exclude-btn" data-tag-id="${t.id}" style="--tag-color: ${t.color}">
                  ${tagLabel(t)}
                </button>`,
                          )
                          .join("")
                    : ""
            }
            ${assignerChipsHTML(allQuizDecks, { exclude: true })}
            ${recentTags.length === 0 && !allQuizDecks.some((d) => !d.owned) ? '<span class="tag-filter-empty">No tags yet</span>' : ""}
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
    container
        .querySelectorAll("#quizTagFilterBar .tag-filter-btn")
        .forEach((btn) => {
            btn.addEventListener("click", () => {
                const clearActive = () =>
                    container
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
    container
        .querySelectorAll("#quizExcludeTagBar .tag-exclude-btn")
        .forEach((btn) => {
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
    document
        .getElementById("quizNameSearch")
        .addEventListener("input", applyQuizAllFilters);

    // Bind wanakana to word search input
    const wordInput = document.getElementById("quizWordSearch");
    wanakana.bind(wordInput, { IMEMode: true });

    // Set date input min/max from deck names
    const dates = allQuizDecks
        .map((d) => d.name)
        .filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n))
        .sort();
    if (dates.length > 0) {
        document.getElementById("quizDateFrom").min = dates[0];
        document.getElementById("quizDateTo").max = dates[dates.length - 1];
    }

    // Score input
    document
        .getElementById("quizMaxScore")
        .addEventListener("input", applyQuizAllFilters);

    // Unattempted toggles
    document
        .getElementById("quizUnattemptedToggle")
        .addEventListener("change", applyQuizAllFilters);
    document
        .getElementById("quizHideUnattempted")
        .addEventListener("change", applyQuizAllFilters);

    // Render initial list
    renderFilteredDecks(allQuizDecks);

    // Date filter listeners
    document
        .getElementById("quizDateFrom")
        .addEventListener("change", applyQuizAllFilters);
    document
        .getElementById("quizDateTo")
        .addEventListener("change", applyQuizAllFilters);

    // Word search
    document
        .getElementById("quizWordSearchBtn")
        .addEventListener("click", applyQuizAllFilters);
    wordInput.addEventListener("keypress", (e) => {
        if (e.key === "Enter") applyQuizAllFilters();
    });

    // Clear filters
    document
        .getElementById("quizClearFilters")
        .addEventListener("click", () => {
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
            container
                .querySelectorAll("#quizTagFilterBar .tag-filter-btn")
                .forEach((b) => b.classList.remove("active"));
            container
                .querySelectorAll("#quizExcludeTagBar .tag-exclude-btn")
                .forEach((b) => b.classList.remove("active"));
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
    const nameQuery = (document.getElementById("quizNameSearch")?.value || "")
        .trim()
        .toLowerCase();
    const maxScoreRaw = document.getElementById("quizMaxScore")?.value;
    const maxScore =
        maxScoreRaw !== "" && maxScoreRaw != null ? Number(maxScoreRaw) : null;
    const unattemptedOnly =
        document.getElementById("quizUnattemptedToggle")?.checked || false;
    const hideUnattempted =
        document.getElementById("quizHideUnattempted")?.checked || false;
    const listContainer = document.getElementById("quizDeckList");
    listContainer.innerHTML =
        '<div class="loading"><div class="spinner"></div></div>';

    try {
        let filtered = allQuizDecks;

        // Tag filter
        if (selectedQuizTagFilter) {
            const res = await authFetch(
                `/yomitan/api/decks?tag=${selectedQuizTagFilter}`,
            );
            if (res.ok) {
                const { decks } = await res.json();
                const tagDeckIds = new Set(decks.map((d) => d.id));
                filtered = filtered.filter((d) => tagDeckIds.has(d.id));
            }
        }

        // Assigner filters (synthetic)
        if (selectedQuizAssignerFilter) {
            filtered = filtered.filter(
                (d) => !d.owned && d.owner_email === selectedQuizAssignerFilter,
            );
        }
        if (excludedQuizAssignerFilters.size > 0) {
            filtered = filtered.filter(
                (d) =>
                    d.owned || !excludedQuizAssignerFilters.has(d.owner_email),
            );
        }

        // Name filter
        if (nameQuery)
            filtered = filtered.filter((d) =>
                d.name.toLowerCase().includes(nameQuery),
            );

        // Word filter
        if (term) {
            const res = await authFetch(
                `/yomitan/api/words/${encodeURIComponent(term)}/decks`,
            );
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
                    const res2 = await authFetch(
                        `/yomitan/api/decks?tag=${tagId}`,
                    );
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
                const readingPct = Math.round(
                    (score.reading_score / score.total) * 100,
                );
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
    const pageDecks = eligible.slice(
        quizCurrentPage * QUIZ_PAGE_SIZE,
        (quizCurrentPage + 1) * QUIZ_PAGE_SIZE,
    );

    // Render pagination
    if (paginationContainer) {
        if (totalPages > 1) {
            paginationContainer.innerHTML = `
        <button class="deck-page-btn" id="quizPrev" ${quizCurrentPage === 0 ? "disabled" : ""}>Prev</button>
        <span class="deck-page-info">${quizCurrentPage + 1} / ${totalPages}</span>
        <button class="deck-page-btn" id="quizNext" ${quizCurrentPage >= totalPages - 1 ? "disabled" : ""}>Next</button>
      `;
            document
                .getElementById("quizPrev")
                ?.addEventListener("click", () => {
                    quizCurrentPage--;
                    renderFilteredDecks(decks, false);
                });
            document
                .getElementById("quizNext")
                ?.addEventListener("click", () => {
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

    listContainer.innerHTML = pageDecks
        .map((d) => {
            const score = quizDeckScores.get(d.id);
            const readingPct = score
                ? Math.round((score.reading_score / score.total) * 100)
                : 0;
            const meaningPct = score
                ? Math.round((score.meaning_score / score.total) * 100)
                : 0;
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
                ? `<span class="deck-assigned-by-pill" title="Assigned by ${d.owner_email}">Assigned</span>`
                : "";
            const tagsHtml =
                tags.length > 0 || !owned
                    ? `<span class="quiz-deck-tags">${assignedByPill}${tags.map((t) => `<span class="deck-tag-pill" style="--tag-color: ${t.color}">${tagLabel(t)}</span>`).join("")}</span>`
                    : "";
            return `
      <button class="quiz-deck-btn" data-deck-id="${d.id}">
        <span class="quiz-deck-name">${d.name}</span>
        <span class="quiz-deck-count">${d.word_count} words</span>
        ${tagsHtml}
        ${scoreHtml}
      </button>
    `;
        })
        .join("");

    listContainer.querySelectorAll(".quiz-deck-btn").forEach((btn) => {
        btn.addEventListener("click", () => startQuiz(btn.dataset.deckId));
    });
}

async function startQuiz(deckId) {
    const container = document.getElementById("quizContent");
    container.innerHTML =
        '<div class="loading"><div class="spinner"></div></div>';

    try {
        const res = await authFetch(`/yomitan/api/decks/${deckId}/words`);
        if (!res.ok) {
            container.innerHTML =
                '<div class="error">Failed to load words</div>';
            return;
        }
        const { words } = await res.json();

        if (words.length < 2) {
            container.innerHTML =
                '<div class="no-results">Need at least 2 words in the deck for a quiz.</div>';
            return;
        }

        currentQuizDeckId = deckId;
        quizWords = shuffleArray(words);
        quizIndex = 0;
        quizScore = { reading: 0, meaning: 0, total: quizWords.length };
        quizWordResults = quizWords.map((w) => ({
            wordId: w.id,
            readingCorrect: false,
            readingInput: "",
            readingExpected: w.reading,
            meaningCorrect: false,
            meaningPicked: "",
            meaningExpected: w.glossary.slice(0, 3).join("; "),
        }));
        renderQuizQuestion();
    } catch {
        container.innerHTML = '<div class="error">Failed to start quiz</div>';
    }
}

function renderQuizQuestion() {
    const container = document.getElementById("quizContent");
    const word = quizWords[quizIndex];
    // Start timer for this card — used as the SRS time signal.
    quizCardShownAt = performance.now();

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

    const correct =
        input === word.reading || input === wanakana.toHiragana(word.reading);
    quizWordResults[quizIndex].readingCorrect = correct;
    quizWordResults[quizIndex].readingInput = input;

    if (correct) {
        quizScore.reading++;
        feedback.innerHTML = "";
        quizReadingInput.classList.add("quiz-input-correct");
    } else {
        // No "Incorrect" label needed — red border conveys that. Still show the
        // actual answer though, otherwise the learner doesn't know what to study.
        feedback.innerHTML = `<span class="quiz-answer-hint">読み: <strong>${word.reading}</strong></span>`;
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
        .map(
            (opt, i) => `
      <button class="quiz-option-btn" data-correct="${opt.correct}" data-index="${i}">
        <span class="quiz-opt-num">${i + 1}</span>
        <span class="quiz-opt-text">${opt.text}</span>
      </button>
    `,
        )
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
    const timeMs = Math.round(performance.now() - quizCardShownAt);
    quizWordResults[quizIndex].meaningCorrect = isCorrect;
    quizWordResults[quizIndex].meaningPicked = (
        btn.querySelector(".quiz-opt-text")?.textContent || btn.textContent
    ).trim();
    quizWordResults[quizIndex].timeMs = timeMs;

    // In Review mode we POST per-answer so the SRS schedule updates immediately
    // (deck-mode batches at the end via /api/quiz/scores).
    if (quizMode === "review") {
        const word = quizWords[quizIndex];
        authFetch("/yomitan/api/review/answer", {
            method: "POST",
            body: JSON.stringify({
                wordId: word.id,
                meaningCorrect: isCorrect,
                readingTyped: quizWordResults[quizIndex].readingInput,
                timeMs,
            }),
        }).catch(() => {});
    }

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
    } else {
        btn.classList.add("quiz-option-incorrect");
    }
    feedback.innerHTML = "";

    // Show next button
    const nextBtn = document.createElement("button");
    nextBtn.className = "quiz-next-btn";
    const nextLabel = quizIndex < quizWords.length - 1 ? "Next" : "See Results";
    nextBtn.innerHTML = `<span class="quiz-next-text">${nextLabel}</span><span class="quiz-opt-num quiz-next-kbd">↵</span>`;
    nextBtn.addEventListener("click", () => {
        quizIndex++;
        if (quizIndex < quizWords.length) {
            renderQuizQuestion();
        } else {
            renderQuizResults();
        }
    });
    feedback.appendChild(nextBtn);
    nextBtn.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function renderQuizResults() {
    const container = document.getElementById("quizContent");
    const readingPct = Math.round((quizScore.reading / quizScore.total) * 100);
    const meaningPct = Math.round((quizScore.meaning / quizScore.total) * 100);

    // Save score to backend — only for deck mode. Review mode already
    // updates SRS state per-answer, no batched POST needed.
    if (currentQuizDeckId && quizMode === "deck") {
        try {
            await authFetch("/yomitan/api/quiz/scores", {
                method: "POST",
                body: JSON.stringify({
                    deckId: currentQuizDeckId,
                    readingScore: quizScore.reading,
                    meaningScore: quizScore.meaning,
                    total: quizScore.total,
                    wordResults: quizWordResults,
                }),
            });
        } catch {
            /* ignore */
        }
    }

    const breakdownRows = quizWords
        .map((word, i) => {
            const r = quizWordResults[i];
            const readingCell = r.readingCorrect
                ? `<span class="quiz-ans quiz-ans-correct">✓ ${escapeHtml(r.readingInput || r.readingExpected)}</span>`
                : `<span class="quiz-ans quiz-ans-wrong">✗ ${escapeHtml(r.readingInput || "(no answer)")}</span>
               <span class="quiz-ans-expected">→ ${escapeHtml(r.readingExpected)}</span>`;
            const meaningCell = r.meaningCorrect
                ? `<span class="quiz-ans quiz-ans-correct">✓ ${escapeHtml(r.meaningPicked || r.meaningExpected)}</span>`
                : `<span class="quiz-ans quiz-ans-wrong">✗ ${escapeHtml(r.meaningPicked || "(no answer)")}</span>
               <span class="quiz-ans-expected">→ ${escapeHtml(r.meaningExpected)}</span>`;
            return `
          <div class="quiz-breakdown-row">
            <div class="quiz-breakdown-term">${escapeHtml(word.term)}</div>
            <div class="quiz-breakdown-cell">
              <div class="quiz-breakdown-label">読み</div>
              ${readingCell}
            </div>
            <div class="quiz-breakdown-cell">
              <div class="quiz-breakdown-label">意味</div>
              ${meaningCell}
            </div>
          </div>
        `;
        })
        .join("");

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
      <div class="quiz-breakdown">
        <h3 class="quiz-breakdown-title">Word breakdown</h3>
        ${breakdownRows}
      </div>
      <button class="quiz-retry-btn" id="quizRetryBtn">${quizMode === "review" ? "Next batch" : "Try Another Deck"}</button>
    </div>
  `;

    document
        .getElementById("quizRetryBtn")
        .addEventListener("click", () => {
            if (quizMode === "review") {
                renderReviewIntro();
            } else {
                renderQuizDeckPicker();
            }
        });
}

// ── Review intro screen ─────────────────────────────────────────────────────
/** Shown when the Review tab is opened. Fetches due count, shows a single
 *  "Begin Review" button. Clicking it starts the same quiz flow but in
 *  review mode (words come from /api/review/due rather than a deck). */
async function renderReviewIntro() {
    const container = document.getElementById("quizContent");
    if (!isLoggedIn()) {
        // Open the standard sign-in flow with a contextual prompt and toast,
        // matching how Decks/Quiz tabs behave when an authFetch hits a 401.
        container.innerHTML = "";
        showLoginToast("Sign in to use Review.");
        showLoginOverlay("Sign in to use Review.");
        return;
    }
    container.innerHTML = `<div class="loading"><div class="spinner"></div></div>`;
    try {
        const [dueRes, statsRes] = await Promise.all([
            authFetch("/yomitan/api/review/due"),
            authFetch("/yomitan/api/review/stats"),
        ]);
        if (!dueRes.ok || !statsRes.ok) {
            container.innerHTML = `<div class="error">Failed to load reviews.</div>`;
            return;
        }
        const { words, total_due, cap } = await dueRes.json();
        const stats = await statsRes.json();
        reviewQueueMeta = { total_due, cap };

        const totalAll = Number(stats.total) || 0;
        const dueCount = Number(stats.due_count) || 0;
        const newCount = Number(stats.new_count) || 0;
        const learningCount = Number(stats.learning_count) || 0;
        const reviewingCount = Number(stats.reviewing_count) || 0;
        const masteredCount = Number(stats.mastered_count) || 0;

        const beginBtn = dueCount > 0 && words && words.length > 0
            ? `<button class="quiz-retry-btn" id="reviewBeginBtn">Begin Review</button>`
            : `<p class="review-empty-note">No words due right now. Come back tomorrow, or save more words to grow your library.</p>`;

        const sessionLabel = words?.length
            ? `Review ${words.length} today. Words you struggle with come back sooner; words you get cleanly bump out further.`
            : "";

        container.innerHTML = `
            <div class="review-intro">
                <h2 class="quiz-title">Daily Review</h2>
                <div class="review-stats">
                    <span class="review-stat-num">${dueCount}</span>
                    <span class="review-stat-label">due now ・ ${totalAll} total</span>
                </div>
                ${sessionLabel ? `<p class="review-intro-sub">${sessionLabel}</p>` : ""}
                ${beginBtn}
            </div>
            <div class="review-stages">
                <div class="review-stage review-stage-new">
                    <div class="review-stage-num">${newCount}</div>
                    <div class="review-stage-label">New</div>
                    <div class="review-stage-sub">Never reviewed</div>
                </div>
                <div class="review-stage review-stage-learning">
                    <div class="review-stage-num">${learningCount}</div>
                    <div class="review-stage-label">Learning</div>
                    <div class="review-stage-sub">&lt; 7 day intervals</div>
                </div>
                <div class="review-stage review-stage-reviewing">
                    <div class="review-stage-num">${reviewingCount}</div>
                    <div class="review-stage-label">Reviewing</div>
                    <div class="review-stage-sub">7 – 30 day intervals</div>
                </div>
                <div class="review-stage review-stage-mastered">
                    <div class="review-stage-num">${masteredCount}</div>
                    <div class="review-stage-label">Mastered</div>
                    <div class="review-stage-sub">30+ day intervals</div>
                </div>
            </div>
        `;
        document.getElementById("reviewBeginBtn")?.addEventListener("click", () => {
            // Normalize the review API rows to the quiz word shape (id, term,
            // reading, glossary). Backend sends glossary already parsed as JSON.
            quizWords = words.map((w) => ({
                id: w.word_id,
                term: w.term,
                reading: w.reading,
                dictionary: w.dictionary,
                glossary: Array.isArray(w.glossary) ? w.glossary : JSON.parse(w.glossary || "[]"),
            }));
            quizIndex = 0;
            quizScore = { reading: 0, meaning: 0, total: quizWords.length };
            quizWordResults = quizWords.map((w) => ({
                wordId: w.id,
                readingCorrect: false,
                readingInput: "",
                readingExpected: w.reading,
                meaningCorrect: false,
                meaningPicked: "",
                meaningExpected: w.glossary.slice(0, 3).join("; "),
            }));
            currentQuizDeckId = null;
            renderQuizQuestion();
        });
    } catch {
        container.innerHTML = `<div class="error">Failed to load reviews.</div>`;
    }
}

// ── View tabs ──────────────────────────────────────────────────────────────────

document.querySelectorAll(".view-tab").forEach((tab) => {
    tab.addEventListener("click", async () => {
        document
            .querySelectorAll(".view-tab")
            .forEach((t) => t.classList.remove("active"));
        tab.classList.add("active");

        const view = tab.dataset.view;
        document
            .getElementById("viewSearch")
            .classList.toggle("hidden", view !== "search");
        document
            .getElementById("viewDecks")
            .classList.toggle("hidden", view !== "decks");
        // Quiz and Review tabs both render into viewQuiz — the start screen differs by mode.
        document
            .getElementById("viewQuiz")
            .classList.toggle("hidden", view !== "quiz" && view !== "review");

        if (view === "decks") {
            await renderDecksView();
        } else if (view === "quiz") {
            quizMode = "deck";
            await renderQuizDeckPicker();
        } else if (view === "review") {
            quizMode = "review";
            await renderReviewIntro();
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
        historyList.innerHTML =
            '<div class="history-empty">No history yet</div>';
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
            const imageType = item.types.find((type) =>
                type.startsWith("image/"),
            );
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

async function handleSearch(overrideQuery) {
    const query = (overrideQuery ?? searchInput.value).trim();
    if (!query) return;

    addToHistory(query);

    resultsContainer.innerHTML =
        '<div class="loading"><div class="spinner"></div></div>';

    // Only repopulate the preview on a real search (search button / Enter), not
    // when this was triggered by a highlight subselection — the preview should
    // keep showing the user's original query so they can keep highlighting it.
    if (overrideQuery == null) {
        updateSegmentedPreviewFor(query);
    }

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

export async function renderResults(results) {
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
                        const res = await authFetch(
                            `/yomitan/api/words/${encodeURIComponent(term)}/decks`,
                        );
                        if (res.ok) {
                            const { decks } = await res.json();
                            deckMap.set(term, decks);
                        }
                    } catch {
                        /* ignore */
                    }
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
                  ${deckMap
                      .get(entry.term)
                      .map((d) => `<span class="deck-tag">${d.name}</span>`)
                      .join("")}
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
                const glossary = entry.senses.flatMap((s) =>
                    s.glossary.slice(0, 2),
                );

                if (savedTerms.has(term)) {
                    const ok = await unsaveWord(term);
                    if (ok) updateSaveButtons();
                } else {
                    const ok = await saveWord(
                        term,
                        reading,
                        dictionary,
                        glossary,
                    );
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

searchBtn.addEventListener("click", () => handleSearch());

// ── Quiz keyboard shortcuts ────────────────────────────────────────────────────
// Number keys (1-4) select meaning options; Enter advances after answering.
document.addEventListener("keydown", (e) => {
    const viewQuiz = document.getElementById("viewQuiz");
    if (!viewQuiz || viewQuiz.classList.contains("hidden")) return;

    // Ignore when typing in an input (the reading step input handles its own Enter)
    const target = e.target;
    if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA")
    ) {
        return;
    }

    // Enter → advance to next question (after meaning has been answered)
    if (e.key === "Enter") {
        const nextBtn = document.querySelector(".quiz-next-btn");
        if (nextBtn) {
            e.preventDefault();
            nextBtn.click();
        }
        return;
    }

    // 1-4 → select corresponding meaning option (if not yet answered)
    const meaningStep = document.getElementById("quizMeaningStep");
    if (!meaningStep || meaningStep.classList.contains("hidden")) return;
    const optionBtns = meaningStep.querySelectorAll(
        ".quiz-option-btn:not(:disabled)",
    );
    if (optionBtns.length === 0) return;
    const idx = ["1", "2", "3", "4"].indexOf(e.key);
    if (idx !== -1 && idx < optionBtns.length) {
        e.preventDefault();
        optionBtns[idx].click();
    }
});

searchInput.addEventListener("keypress", (e) => {
    if (e.key === "Enter") handleSearch();
});

// ── Search-text preview ───────────────────────────────────────────────────────
// Mirror of the searched text, broken into morphemes by the backend kuromoji
// tokenizer. Each token gets a pastel ROYGBIV underline (cycling per index)
// so the user can see where boundaries lie. Highlighting any substring runs a
// new lookup on that selection without disturbing this preview.

const segmentedSection = document.getElementById("segmentedPreviewSection");
const segmentedPreview = document.getElementById("segmentedPreview");

// Small cache so repeated searches over the same text don't re-tokenize.
const tokenizeCache = new Map();
const TOKENIZE_CACHE_MAX = 50;

async function tokenizeJa(text) {
    if (tokenizeCache.has(text)) return tokenizeCache.get(text);
    try {
        const res = await fetch("/yomitan/api/tokenize", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text }),
        });
        if (!res.ok) return null;
        const { tokens } = await res.json();
        if (tokenizeCache.size >= TOKENIZE_CACHE_MAX) {
            // Map preserves insertion order — drop the oldest to cap the size.
            tokenizeCache.delete(tokenizeCache.keys().next().value);
        }
        tokenizeCache.set(text, tokens);
        return tokens;
    } catch {
        return null;
    }
}

async function updateSegmentedPreviewFor(text) {
    if (!segmentedSection || !segmentedPreview) return;
    const trimmed = text.trim();
    if (!trimmed) {
        segmentedSection.classList.add("hidden");
        segmentedPreview.innerHTML = "";
        return;
    }
    const tokens = await tokenizeJa(trimmed);
    if (!tokens || tokens.length === 0) {
        // Tokenizer failed — fall back to the raw text in a single span so the
        // highlight-to-search interaction still works.
        segmentedPreview.innerHTML = `<span class="seg">${escapeHtml(trimmed)}</span>`;
    } else {
        segmentedPreview.innerHTML = tokens
            .map((t) => `<span class="seg">${escapeHtml(t.surface)}</span>`)
            .join("");
    }
    segmentedSection.classList.remove("hidden");
}

// Hide the (now stale) breakdown the moment the user starts editing the input.
// The next search press will repopulate it for the new text.
searchInput.addEventListener("input", () => {
    segmentedSection?.classList.add("hidden");
});

// Highlight handler: run the lookup against the selected substring, but keep
// the selection visible so the user sees what they picked and can highlight
// somewhere else next.
function maybeSearchFromSelection() {
    if (!segmentedPreview) return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    if (
        !segmentedPreview.contains(sel.anchorNode) ||
        !segmentedPreview.contains(sel.focusNode)
    )
        return;
    const picked = sel.toString().trim();
    if (!picked) return;
    // Pass the picked text directly — handleSearch doesn't touch the input box.
    // Selection is intentionally left intact for visual continuity.
    handleSearch(picked);
}
segmentedPreview?.addEventListener("mouseup", () => {
    // mouseup fires before the selection text settles in some browsers; defer
    // to the next tick so getSelection() returns the final range.
    setTimeout(maybeSearchFromSelection, 0);
});
segmentedPreview?.addEventListener("touchend", () => {
    setTimeout(maybeSearchFromSelection, 0);
});
