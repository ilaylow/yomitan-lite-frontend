// Student mode: dictionary lookup UI, saved words, decks, quiz, search history,
// and the clipboard-watching auto-search (text + image OCR).

import { createHistory } from "./history.js";
import { openFlashcards } from "./flashcards.js";
import { attachWordContext } from "./wordContext.js";
import { showCompare } from "./compare.js";
import { showCompose } from "./compose.js";
import { startReverseQuiz } from "./reverseQuiz.js";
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
const searchHistory = createHistory((query) => {
    document.getElementById("tabSearch").click();
    searchInput.value = query;
    handleSearch();
});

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
    searchHistory.refresh();
    if (!document.getElementById("viewCompose").classList.contains("hidden")) showCompose();
    if (!document.getElementById("viewCompare").classList.contains("hidden")) showCompare();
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
        updateSaveButtons();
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
    if (!confirm(`Remove “${term}” from your saved words and all decks? This also deletes its context and review progress.`)) {
        return false;
    }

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
    <button class="tag-filter-btn assigner-chip${exclude ? " tag-exclude-btn" : ""}" data-assigner="${escapeHtml(email)}" title="Assigned by ${escapeHtml(email)}">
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
        selectedAssignerFilter = null;
        excludedAssignerFilters.clear();
        renderDecksUI();
    } catch {
        container.innerHTML = '<div class="error">Failed to load decks</div>';
    }
}

// Both student lists use the same search and optional filters.
function deckFiltersHTML(prefix, decks) {
    const tags = allTags.slice(0, 10);
    const tagRow = (exclude) => {
        const assigners = assignerChipsHTML(decks, { exclude });
        const buttons = tags.map((t) => `
          <button class="tag-filter-btn${exclude ? " tag-exclude-btn" : ""}"
            data-tag-id="${t.id}" style="--tag-color: ${t.color}">${tagLabel(t)}</button>`).join("");
        return `
          <div class="quiz-filter-row">
            <span class="quiz-filter-label">${exclude ? "Exclude" : "Include"}</span>
            <div class="tag-filter-bar" id="${prefix}${exclude ? "ExcludeTagBar" : "TagFilterBar"}">
              ${buttons}${assigners}
            </div>
          </div>`;
    };
    return `
      <div class="deck-toolbar">
        <input type="search" id="${prefix}NameSearch" class="quiz-word-input"
          aria-label="Find a deck by name" placeholder="Find a deck…" autocomplete="off" />
        <button class="deck-filter-toggle" aria-expanded="false" aria-controls="${prefix}Filters">Filters</button>
      </div>
      <div class="quiz-filters hidden" id="${prefix}Filters">
        ${tagRow(false)}
        ${tagRow(true)}
        <div class="quiz-filter-row">
          <label class="quiz-filter-label" for="${prefix}WordSearch">Word</label>
          <div class="quiz-word-search-row">
            <input type="text" id="${prefix}WordSearch" class="quiz-word-input" placeholder="漢字、ひらがな…" autocomplete="off" />
            <button class="quiz-word-search-btn" id="${prefix}WordSearchBtn">Search</button>
          </div>
        </div>
        <div class="quiz-filter-row">
          <span class="quiz-filter-label">Dates</span>
          <div class="quiz-date-inputs">
            <input type="date" id="${prefix}DateFrom" aria-label="From date" class="quiz-date-input" />
            <span class="quiz-date-separator">to</span>
            <input type="date" id="${prefix}DateTo" aria-label="To date" class="quiz-date-input" />
          </div>
        </div>
        ${prefix === "quiz" ? `
        <div class="quiz-filter-row">
          <label class="quiz-filter-label" for="quizMaxScore">Reading</label>
          <div class="quiz-score-filters">
            <input type="number" id="quizMaxScore" class="quiz-score-input" min="0" max="100"
              aria-label="Maximum reading score in percent" placeholder="Max %" />
            <select id="quizAttempts" aria-label="Quiz attempts">
              <option value="">All decks</option>
              <option value="new">Unattempted only</option>
              <option value="done">Attempted only</option>
            </select>
          </div>
        </div>` : ""}
        <button class="quiz-clear-filters-btn" id="${prefix}ClearFilters">Clear filters</button>
      </div>`;
}

function bindDeckFilters(container) {
    const toggle = container.querySelector(".deck-filter-toggle");
    const panel = container.querySelector(".quiz-filters");
    function updateCount() {
        const fields = [...panel.querySelectorAll("input, select")];
        const count = fields.filter((field) => field.value.trim()).length
            + panel.querySelectorAll(".tag-filter-btn.active").length;
        toggle.textContent = count ? `Filters (${count})` : "Filters";
    }
    toggle.addEventListener("click", () => {
        const closed = panel.classList.toggle("hidden");
        toggle.setAttribute("aria-expanded", String(!closed));
    });
    panel.addEventListener("input", updateCount);
    panel.addEventListener("change", updateCount);
    panel.addEventListener("click", updateCount);
}

function renderDecksUI() {
    const container = document.getElementById("decksList");
    container.innerHTML = `
    ${deckFiltersHTML("decks", allDecks)}
    <div id="decksFilteredList"></div>
    <div class="deck-pagination" id="decksPagination"></div>
  `;
    bindDeckFilters(container);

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
        .addEventListener("click", applyAllDecksFilters);
    wordInput.addEventListener("keypress", (e) => {
        if (e.key === "Enter") applyAllDecksFilters();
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
    const term = document.getElementById("decksWordSearch").value.trim();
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
        if (term) {
            const res = await authFetch(
                `/yomitan/api/words/${encodeURIComponent(term)}/decks`,
            );
            if (!res.ok) return renderFilteredDeckEntries([]);
            const { decks } = await res.json();
            const matches = new Set(decks.map((d) => d.id));
            filtered = filtered.filter((d) => matches.has(d.id));
        }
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

let lastFilteredDecks = [];

// Keep the same scale across pages and filters, even if the largest deck is hidden.
function updateDeckScale() {
    const largest = allDecks.reduce((max, deck) => Math.max(max, deck.word_count), 1);
    document.getElementById("decksFilteredList")?.style.setProperty("--largest-deck", largest);
}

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

    updateDeckScale();
    listContainer.innerHTML = pageDecks
        .map((d) => {
            const tags = deckTagsMap.get(d.id) || [];
            // SQLite returns 0/1 for the CTE's `owned` column; treat undefined as owned for back-compat.
            const owned = d.owned === undefined ? true : !!d.owned;
            const ownerOnlyButtons = owned
                ? `<button class="deck-merge-btn" data-deck-id="${d.id}" data-deck-name="${escapeHtml(d.name)}" title="Merge into another deck" aria-label="Merge ${escapeHtml(d.name)} into another deck">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 21v-3c0-6 6-4 6-10V3m6 18v-3c0-6-6-4-6-10M7 8l5-5 5 5"/></svg>
              </button>
             <button class="deck-delete-btn" data-deck-id="${d.id}" title="Delete deck" aria-label="Delete ${escapeHtml(d.name)}">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/></svg>
              </button>`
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
                ? `<span class="deck-assigned-by-pill" title="Assigned by ${escapeHtml(d.owner_email)}">Assigned</span>`
                : "";
            return `
      <div class="deck-entry${owned ? "" : " deck-assigned"}" data-deck-id="${d.id}" data-owned="${owned ? 1 : 0}">
        <div class="deck-header" style="--words: ${Number(d.word_count)}">
          <button class="deck-toggle-btn" data-deck-id="${d.id}" aria-expanded="false"
            aria-controls="deckWords-${d.id}" aria-label="Show words in ${escapeHtml(d.name)}">▸</button>
          <span class="deck-name">${escapeHtml(d.name)}</span>
          <div class="deck-tags-row" data-deck-id="${d.id}">
            ${assignedByPill}
            ${tags.map(tagPill).join("")}
            ${addTagBtn}
          </div>
          <span class="deck-count">${d.word_count} word${d.word_count !== 1 ? "s" : ""}</span>
          <div class="deck-actions">
            <button class="deck-cards-btn" title="Flashcards" aria-label="Flashcards for ${escapeHtml(d.name)}"
              aria-haspopup="dialog" ${d.word_count ? "" : "disabled"}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="5" width="14" height="16" rx="2"/><path d="M4 17 2 5a2 2 0 0 1 1.7-2.3L15 1"/></svg>
              <span>Cards</span>
            </button>
            ${ownerOnlyButtons}
          </div>
        </div>
        <div class="deck-words" id="deckWords-${d.id}"></div>
      </div>
    `;
        })
        .join("");

    listContainer.querySelectorAll(".deck-toggle-btn").forEach((btn) => {
        btn.addEventListener("click", () => toggleDeck(btn));
    });
    listContainer.querySelectorAll(".deck-cards-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
            const entry = btn.closest(".deck-entry");
            openFlashcards(entry.dataset.deckId, entry.querySelector(".deck-name").textContent);
        });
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
            if (e.target.closest("button, .deck-tags-row, .merge-picker-dropdown")) return;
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
    <div class="merge-picker-header">Merge "${escapeHtml(sourceName)}" into:</div>
    <input type="text" class="merge-picker-search" placeholder="Search decks..." autocomplete="off" />
    <div class="merge-picker-list">
      ${otherDecks
          .map(
              (d) => `
        <button class="merge-picker-item" data-dest-id="${d.id}" data-dest-name="${escapeHtml(d.name)}">
          ${escapeHtml(d.name)} <span class="merge-picker-count">${d.word_count} words</span>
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

    anchorBtn.closest(".deck-header").after(dropdown);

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
            lastFilteredDecks = lastFilteredDecks.filter((d) => String(d.id) !== String(deckId));
            updateDeckScale();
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

    btn.setAttribute("aria-expanded", String(!isOpen));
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
        const account = getStoredEmail();
        const res = await authFetch(`/yomitan/api/decks/${deckId}/words?context=1`);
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
        <div class="saved-word-entry" data-id="${w.id}">
          <div class="saved-word-header">
            <div class="word-headword">
              <span class="term">${escapeHtml(w.term)}</span>
              <span class="reading">${escapeHtml(w.reading)}</span>
            </div>
            ${owned ? `<button class="deck-remove-btn" data-word-id="${w.id}" aria-label="Remove ${escapeHtml(w.term)} from deck" title="Remove from deck">✕</button>` : ""}
          </div>
          <div class="dictionary">${escapeHtml(w.dictionary)}</div>
          <ul class="glossary saved-glossary">
            ${w.glossary.map((g) => `<li>${escapeHtml(g)}</li>`).join("")}
          </ul>
        </div>
      `,
            )
            .join("");

        wordsContainer.querySelectorAll(".saved-word-entry").forEach((entry, index) => {
            const word = words[index];
            if ("context" in word) attachWordContext(entry, word, deckId, account);
        });

        wordsContainer.querySelectorAll(".deck-remove-btn").forEach((rbtn) => {
            rbtn.addEventListener("click", async () => {
                const entry = rbtn.closest(".saved-word-entry");
                const deckEntry = wordsContainer.closest(".deck-entry");
                const term = entry.querySelector(".term").textContent;
                const name = deckEntry.querySelector(".deck-name").textContent;
                if (!confirm(
                    `Remove “${term}” from “${name}”?\n\nIf this is its last deck, the saved word, context and review progress will also be deleted.`,
                )) return;

                rbtn.disabled = true;
                try {
                    const res = await authFetch(
                        `/yomitan/api/decks/${deckId}/words/${rbtn.dataset.wordId}`,
                        { method: "DELETE" },
                    );
                    if (!res.ok) throw new Error("Failed to remove word");
                } catch {
                    rbtn.disabled = false;
                    alert(`Could not remove “${term}”. Please try again.`);
                    return;
                }

                entry.remove();
                const deck = allDecks.find((d) => String(d.id) === deckId);
                const remaining = Math.max(0, (deck?.word_count ?? words.length) - 1);
                if (deck) deck.word_count = remaining;
                deckEntry.querySelector(".deck-count").textContent = wordCount(remaining);
                deckEntry.querySelector(".deck-cards-btn").disabled = !remaining;
                deckEntry.querySelector(".deck-header").style.setProperty("--words", remaining);
                updateDeckScale();
                if (!remaining && wordsContainer.classList.contains("open")) {
                    wordsContainer.innerHTML = '<div class="no-results">No words in this deck</div>';
                }
                await loadSavedWords();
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
// Per-word right/wrong, parallel to quizWords. Sent to backend on submit so
// the teacher view can show which specific words the student got wrong.
let quizWordResults = [];
let quizReadingInput = null;
let currentQuizDeckId = null;
let currentQuizRevision;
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
let reverseSelected = false;
let standardScores = new Map();
let reverseScores = new Map();
let quizDeckScores = standardScores;
const QUIZ_PAGE_SIZE = 8;
let quizCurrentPage = 0;
let lastFilteredQuizDecks = [];

async function renderQuizDeckPicker() {
    const container = document.getElementById("quizContent");
    container.innerHTML =
        '<div class="loading"><div class="spinner"></div></div>';

    try {
        const [decksRes, scoresRes, reverseRes] = await Promise.all([
            authFetch("/yomitan/api/decks"),
            authFetch("/yomitan/api/quiz/scores/latest"),
            authFetch("/yomitan/api/quiz/reverse/scores/latest"),
            loadAllTags(),
        ]);
        if (!decksRes.ok) {
            container.innerHTML =
                '<div class="error">Failed to load decks</div>';
            return;
        }
        const { decks } = await decksRes.json();

        const standard = scoresRes.ok ? (await scoresRes.json()).scores : [];
        const reverse = reverseRes.ok ? (await reverseRes.json()).scores : [];
        standardScores = new Map(standard.map(score => [score.deck_id, score]));
        reverseScores = new Map(reverse.map(score => [score.deck_id, score]));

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
    container.innerHTML = `
    <div class="quiz-deck-picker">
      <div class="quiz-direction" role="group" aria-label="Quiz direction">
        <button type="button" data-direction="standard">Standard</button>
        <button type="button" data-direction="reverse">Reverse</button>
        <span id="quizDirectionHint"></span>
      </div>
      ${deckFiltersHTML("quiz", allQuizDecks)}
      <div class="quiz-deck-list" id="quizDeckList"></div>
      <div class="deck-pagination" id="quizPagination"></div>
    </div>
  `;
    bindDeckFilters(container);

    const directions = container.querySelectorAll(".quiz-direction button");
    function selectDirection(reverse) {
        reverseSelected = reverse;
        quizDeckScores = reverse ? reverseScores : standardScores;
        for (const button of directions) {
            button.setAttribute("aria-pressed", String(reverse === (button.dataset.direction === "reverse")));
        }
        document.getElementById("quizDirectionHint").textContent = reverse
            ? "English → Japanese" : "Japanese → Reading & meaning";
        container.querySelector('label[for="quizMaxScore"]').textContent = reverse ? "Reverse" : "Reading";
        document.getElementById("quizMaxScore").setAttribute("aria-label",
            reverse ? "Maximum reverse score in percent" : "Maximum reading score in percent");
        document.getElementById("quizDeckList").classList.toggle("reverse-decks", reverse);
    }
    selectDirection(reverseSelected);
    for (const button of directions) {
        button.onclick = () => {
            selectDirection(button.dataset.direction === "reverse");
            applyQuizAllFilters();
        };
    }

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

    document.getElementById("quizAttempts").addEventListener("change", applyQuizAllFilters);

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
            document.getElementById("quizAttempts").value = "";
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
    const attempts = document.getElementById("quizAttempts").value;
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
        if (attempts === "new") {
            filtered = filtered.filter((d) => !quizDeckScores.has(d.id));
        }
        if (attempts === "done") {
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
                const correct = reverseSelected ? score.correct : score.reading_score;
                return Math.round((correct / score.total) * 100) <= maxScore;
            });
        }

        renderFilteredDecks(filtered);
    } catch {
        renderFilteredDecks([]);
    }
}

function quizScoreHTML(label, correct, total) {
    const pct = Math.round((correct / total) * 100);
    return `<span class="quiz-deck-score" aria-label="${label} ${pct}%"
              style="--score: ${pct}%">${pct}%</span>`;
}

async function renderFilteredDecks(decks, resetPage = true) {
    const listContainer = document.getElementById("quizDeckList");
    if (!listContainer) return;
    const paginationContainer = document.getElementById("quizPagination");
    const reverse = reverseSelected;
    const minimum = reverse ? 1 : 2;
    const eligible = decks.filter((d) => d.word_count >= minimum);

    if (eligible.length === 0) {
        listContainer.innerHTML = `<div class="no-results">${decks.length === 0 ? "No decks match your filters." : reverseSelected ? "No decks with words match your filters." : "No decks with 2+ words match your filters."}</div>`;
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

    if (!listContainer.isConnected || reverse !== reverseSelected) return;
    listContainer.innerHTML = `
      <div class="quiz-deck-columns">
        <span>Choose a deck</span>${reverseSelected
            ? "<span>Reverse</span>" : "<span>Reading</span><span>Meaning</span>"}
      </div>` + pageDecks
        .map((d) => {
            const score = quizDeckScores.get(d.id);
            const scoreHtml = score?.total > 0
                ? reverseSelected
                    ? quizScoreHTML("Reverse", score.correct, score.total)
                    : quizScoreHTML("Reading", score.reading_score, score.total)
                        + quizScoreHTML("Meaning", score.meaning_score, score.total)
                : '<span class="quiz-deck-no-score">Unattempted</span>';
            const tags = deckTagsMap.get(d.id) || [];
            const owned = d.owned === undefined ? true : !!d.owned;
            const assignedByPill = !owned
                ? `<span class="deck-assigned-by-pill" title="Assigned by ${escapeHtml(d.owner_email)}">Assigned</span>`
                : "";
            const tagsHtml =
                tags.length > 0 || !owned
                    ? `<span class="quiz-deck-tags">${assignedByPill}${tags.map((t) => `<span class="deck-tag-pill" style="--tag-color: ${t.color}">${tagLabel(t)}</span>`).join("")}</span>`
                    : "";
            return `
      <button class="quiz-deck-btn" data-deck-id="${d.id}">
        <span class="quiz-deck-info">
          <span class="quiz-deck-name">${escapeHtml(d.name)}</span>
          <span class="quiz-deck-count">${wordCount(d.word_count)}</span>
          ${tagsHtml}
        </span>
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
    if (reverseSelected) {
        return startReverseQuiz(container, deckId, renderQuizDeckPicker, shuffleArray);
    }
    container.innerHTML =
        '<div class="loading"><div class="spinner"></div></div>';

    try {
        const res = await authFetch(`/yomitan/api/decks/${deckId}/words`);
        if (!res.ok) {
            container.innerHTML =
                '<div class="error">Failed to load words</div>';
            return;
        }
        const { words, revision } = await res.json();

        if (words.length < 2) {
            container.innerHTML =
                '<div class="no-results">Need at least 2 words in the deck for a quiz.</div>';
            return;
        }

        currentQuizDeckId = deckId;
        currentQuizRevision = revision;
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
        <label class="quiz-label" for="quizReadingInput">Type the reading</label>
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
    setTimeout(() => { if (feedback.isConnected) showMeaningStep(); }, 600);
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
    let saveWarning = "";
    if (currentQuizDeckId && quizMode === "deck") {
        try {
            const res = await authFetch("/yomitan/api/quiz/scores", {
                method: "POST",
                body: JSON.stringify({
                    deckId: currentQuizDeckId,
                    revision: currentQuizRevision,
                    readingScore: quizScore.reading,
                    meaningScore: quizScore.meaning,
                    total: quizScore.total,
                    wordResults: quizWordResults,
                }),
            });
            if (res.status === 409) {
                saveWarning = "The deck changed during the quiz. This score was not saved.";
            } else if (!res.ok) {
                saveWarning = "Couldn’t save this score.";
            }
        } catch {
            saveWarning = "Couldn’t save this score.";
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

    const isReview = quizMode === "review";
    const summary = isReview
        ? `<div class="review-summary">
             <div>
               <h2>Review complete</h2>
               <p>Reading ${quizScore.reading}/${quizScore.total} · Meaning ${quizScore.meaning}/${quizScore.total}</p>
             </div>
             <button class="review-action" id="quizRetryBtn">Back to review</button>
           </div>`
        : `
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
      </div>`;

    container.innerHTML = `
    <div class="${isReview ? "review-results" : "quiz-results"}">
      ${summary}
      ${saveWarning ? `<p class="reverse-note" role="status">${saveWarning}</p>` : ""}
      <div class="quiz-breakdown">
        <h3 class="quiz-breakdown-title">Word breakdown</h3>
        ${breakdownRows}
      </div>
      ${isReview ? "" : '<button class="quiz-retry-btn" id="quizRetryBtn">Try Another Deck</button>'}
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
function wordCount(n) {
    return `${n.toLocaleString()} word${n === 1 ? "" : "s"}`;
}

function reviewIntroHTML(stats, due, batchSize) {
    const total = Number(stats.total) || 0;
    if (!total && !batchSize) {
        return `<div class="review-summary">
          <div>
            <h2>No words yet</h2>
            <p>Save a word in Search to start reviewing.</p>
          </div>
          <button class="review-action" id="reviewSearchBtn">Find words</button>
        </div>`;
    }

    const stages = [
        ["New", "Never reviewed", stats.new_count],
        ["Learning", "Under 7 days", stats.learning_count],
        ["Reviewing", "7–29 days", stats.reviewing_count],
        ["Mastered", "30+ days", stats.mastered_count],
    ];
    return `
        <div class="review-summary">
          <div>
            <h2>${batchSize ? wordCount(due) + " due" : "All caught up"}</h2>
            <p>${wordCount(total)} in your library</p>
          </div>
          ${batchSize ? `<button class="review-action" id="reviewBeginBtn">Review ${wordCount(batchSize)}</button>` : ""}
        </div>
        <table class="review-stages">
          <thead><tr><th>Stage</th><th>Review interval</th><th>Words</th></tr></thead>
          <tbody>
            ${stages.map(([stage, interval, count]) => `
              <tr style="--share: ${total ? (Number(count) || 0) / total * 100 : 0}%">
                <th scope="row">${stage}</th>
                <td>${interval}</td>
                <td>${(Number(count) || 0).toLocaleString()}</td>
              </tr>`).join("")}
          </tbody>
        </table>`;
}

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
        const { words, total_due } = await dueRes.json();
        const stats = await statsRes.json();
        // The queue response counts all due words but only returns one batch.
        container.innerHTML = reviewIntroHTML(stats, total_due, words.length);
        document.getElementById("reviewSearchBtn")?.addEventListener("click", () => {
            document.getElementById("tabSearch").click();
            searchInput.focus();
        });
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
        document
            .getElementById("viewCompose")
            .classList.toggle("hidden", view !== "compose");
        document.getElementById("viewCompare").classList.toggle("hidden", view !== "compare");
        // Quiz and Review tabs both render into viewQuiz — the start screen differs by mode.
        document
            .getElementById("viewQuiz")
            .classList.toggle("hidden", view !== "quiz" && view !== "review");

        if (view === "compose") {
            showCompose();
        } else if (view === "compare") {
            showCompare();
        } else if (view === "decks") {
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

// ── Clipboard listener ─────────────────────────────────────────────────────────

const MAX_CLIPBOARD_LENGTH = 50;
const MIN_OCR_CONFIDENCE = 60;
let lastClipboardContent = "";
let lastImageHash = "";

// Guest and signed-in tabs share one opt-in on this browser.
const CLIPBOARD_KEY = "clipboardEnabled";
function restoreClipboardSetting() {
    try {
        clipboardToggle.checked = localStorage.getItem(CLIPBOARD_KEY) === "true";
    } catch {
        // Guests who block site storage can still opt in for this page.
        clipboardToggle.checked = false;
    }
}

restoreClipboardSetting();
window.addEventListener("pageshow", restoreClipboardSetting);
window.addEventListener("storage", (event) => {
    if (event.key === CLIPBOARD_KEY || event.key === null) restoreClipboardSetting();
});

clipboardToggle.addEventListener("change", () => {
    try {
        localStorage.setItem(CLIPBOARD_KEY, clipboardToggle.checked);
    } catch {
        showLoginToast("Couldn’t save the clipboard setting on this device.");
    }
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
                    if (clipboardSearchPaused()) return;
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
                    // Copying a sentence to paste into the editor must not replace the result.
                    if (clipboardSearchPaused()) return;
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

function clipboardSearchPaused() {
    return !!document.querySelector(".flashcards[open]") ||
        !document.getElementById("viewCompose").classList.contains("hidden") ||
        !document.getElementById("viewCompare").classList.contains("hidden") ||
        !!resultsContainer.querySelector(".context-editor");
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

    searchHistory.add(query);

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

async function loadSearchContext(term, targets) {
    const account = getStoredEmail();
    try {
        const res = await authFetch(`/yomitan/api/words/${encodeURIComponent(term)}/decks?context=1`);
        if (!res.ok) throw new Error("Could not load word");
        const { decks, word } = await res.json();
        if (account !== getStoredEmail() || !targets.some((target) => target.isConnected)) return;
        if (word === null) {
            savedTerms.delete(term);
            updateSaveButtons();
            return;
        }
        for (const target of targets) {
            if (!target.isConnected) continue;
            target.innerHTML = `<div class="entry-decks">${decks
                .map((deck) => `<span class="deck-tag">${escapeHtml(deck.name)}</span>`)
                .join("")}</div>`;
            attachWordContext(target, word, null, account);
        }
    } catch {
        for (const target of targets) {
            const retry = document.createElement("button");
            retry.className = "context-toggle";
            retry.textContent = "Retry loading context";
            retry.onclick = () => {
                target.replaceChildren();
                loadSearchContext(term, [target]);
            };
            target.replaceChildren(retry);
        }
    }
}

function updateSaveButtons() {
    const pending = new Map();
    resultsContainer.querySelectorAll(".save-word-btn").forEach((btn) => {
        const term = btn.dataset.term;
        const saved = savedTerms.has(term);
        btn.classList.toggle("saved", saved);
        btn.title = saved ? "Remove from saved words" : "Save word";
        btn.setAttribute("aria-label", saved ? `Remove ${term} from saved words` : `Save ${term}`);
        btn.textContent = saved ? "★" : "☆";
        const header = btn.closest(".entry-header");
        const existing = header.parentElement.querySelector(".search-context");
        if (!saved) {
            existing?.remove();
            return;
        }
        if (existing) return;
        const target = document.createElement("div");
        target.className = "search-context";
        header.after(target);
        if (!pending.has(term)) pending.set(term, []);
        pending.get(term).push(target);
    });
    // Several dictionary entries can share the same saved term.
    for (const [term, targets] of pending) loadSearchContext(term, targets);
}

export async function renderResults(results) {
    if (!results || results.length === 0) {
        resultsContainer.innerHTML =
            '<div class="no-results">No results found</div>';
        return;
    }

    const loggedIn = isLoggedIn();

    resultsContainer.innerHTML = results
        .map(
            (entry, index) => `
        <div class="entry" data-term="${escapeHtml(entry.term)}" data-index="${index}">
          <div class="entry-header">
            <span class="term">${entry.term}</span>
            <span class="reading">${entry.reading}</span>
            <span class="word-class">${entry.wordClasses.join(", ")}</span>
            ${
                loggedIn
                    ? `<button class="save-word-btn ${savedTerms.has(entry.term) ? "saved" : ""}"
                     data-term="${escapeHtml(entry.term)}"
                     data-reading="${escapeHtml(entry.reading)}"
                     data-dictionary="${escapeHtml(entry.dictionary)}"
                     data-index="${index}"
                     title="${savedTerms.has(entry.term) ? "Remove from saved words" : "Save word"}">
                     ${savedTerms.has(entry.term) ? "★" : "☆"}
                   </button>`
                    : ""
            }
          </div>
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
        updateSaveButtons();
        resultsContainer.querySelectorAll(".save-word-btn").forEach((btn) => {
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
