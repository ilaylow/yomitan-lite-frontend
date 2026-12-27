import escapeHtml from "lodash/escape.js";
import { authFetch, getStoredToken, showLoginOverlay } from "./auth.js";

const endpoint = "/yomitan/api/compose";
const form = document.getElementById("composeForm");
const submit = form.querySelector("button");
const result = document.getElementById("composeResult");
const error = document.getElementById("composeError");
const list = document.getElementById("composeList");
const status = document.getElementById("composeStatus");
const more = document.getElementById("composeMore");
const labels = { grammar: "Grammar", meaning: "Meaning", naturalness: "Naturalness" };
const toneNames = { auto: "Auto", casual: "Casual", polite: "Polite", formal: "Formal" };
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
let session;
let historyVersion = 0;
let next;
let selectedId;
let checking = false;

function changesOf(item) {
    return item.feedback.parts.filter(part => part.type !== "unchanged");
}

function sentence(parts, field) {
    return parts.map(part => {
        const value = escapeHtml(part[field]);
        if (!value || part.type === "unchanged") return value;
        return `<mark class="change-${part.type}">${value}</mark>`;
    }).join("");
}

function changeRow({ type, original, replacement, explanation }) {
    const edit = original && replacement
        ? `${escapeHtml(original)} <span aria-label="becomes">→</span> ${escapeHtml(replacement)}`
        : original ? `Remove ${escapeHtml(original)}` : `Add ${escapeHtml(replacement)}`;
    return `<li class="change-${type}">
        <div><strong>${edit}</strong><span>${labels[type]}</span></div>
        <p>${escapeHtml(explanation)}</p>
    </li>`;
}

function showEditor(item) {
    selectedId = null;
    result.hidden = true;
    form.hidden = false;
    error.textContent = "";
    if (item) {
        form.elements.japanese.value = item.japanese;
        form.elements.english.value = item.english;
        form.elements.tone.value = item.tone;
    }
    form.elements.japanese.focus();
}

function showFeedback(item) {
    const { parts, reading, translation } = item.feedback;
    const changes = changesOf(item);
    const needsCorrection = changes.some(p => p.type !== "naturalness");
    const summary = !changes.length ? "Already natural" :
        needsCorrection ? "Suggested corrections" : "Style suggestions";
    const hasDraft = !!(form.elements.japanese.value || form.elements.english.value);
    selectedId = item.id;
    form.hidden = true;
    result.hidden = false;
    result.innerHTML = `
        <div class="compose-bar">
            <h2 class="${changes.length ? "" : "compose-correct"}">${summary}</h2>
            <button data-action="edit">Edit</button>
            <button data-action="back">${hasDraft ? "Back to draft" : "New sentence"}</button>
        </div>
        <div class="compose-original">
            <h3>Your sentence · ${toneNames[item.tone]}</h3>
            <p lang="ja">${sentence(parts, "original")}</p>
            <p>${escapeHtml(item.english)}</p>
        </div>
        <div class="compose-natural">
            <h3>${changes.length ? "Natural Japanese" : "Reading and meaning"}</h3>
            ${changes.length ? `<p lang="ja">${sentence(parts, "replacement")}</p>` : ""}
            <p class="compose-reading" lang="ja">${escapeHtml(reading)}</p>
            <p>${escapeHtml(translation)}</p>
        </div>
        ${changes.length ? `<ol>${changes.map(changeRow).join("")}</ol>` : ""}`;
    result.querySelector('[data-action="edit"]').onclick = () => {
        if (!hasDraft || confirm("Replace your current draft with this sentence?")) showEditor(item);
    };
    result.querySelector('[data-action="back"]').onclick = () => showEditor();
    if (result.getClientRects().length) {
        result.focus({ preventScroll: true });
        if (result.getBoundingClientRect().top < 0) result.scrollIntoView();
    }
}

function historyRow(item) {
    const count = changesOf(item).length;
    const row = document.createElement("div");
    row.className = "compose-row";
    row.innerHTML = `
        <button class="compose-open">
            <span lang="ja">${escapeHtml(item.japanese)}</span>
            <small>${dateFormat.format(item.created_at * 1000)} · ${toneNames[item.tone]} · ${count ? count + (count === 1 ? " change" : " changes") : "Already natural"}</small>
        </button>
        <button class="compose-delete" aria-label="Delete check for ${escapeHtml(item.japanese)}" title="Delete check">×</button>`;
    row.querySelector(".compose-open").onclick = () => {
        if (!checking) showFeedback(item);
    };
    const remove = row.querySelector(".compose-delete");
    remove.onclick = async () => {
        if (!confirm("Delete this sentence and its feedback from your history?")) return;
        remove.disabled = true;
        const token = session;
        try {
            if (token !== getStoredToken()) return showCompose();
            const res = await authFetch(endpoint + "/" + item.id, { method: "DELETE" });
            if (!res.ok) throw new Error();
            if (session !== token) return;
            row.remove();
            if (selectedId === item.id) showEditor();
            if (!list.childElementCount) loadHistory();
        } catch {
            remove.disabled = false;
            status.textContent = "Couldn’t delete this check. Please try again.";
        }
    };
    return row;
}

async function loadHistory(before) {
    const version = ++historyVersion;
    more.hidden = true;
    status.textContent = "Loading checks…";
    try {
        const res = await authFetch(endpoint + (before ? "?before=" + before : ""), { cache: "no-store" });
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (version !== historyVersion || session !== getStoredToken()) return;
        if (!before) list.replaceChildren();
        list.append(...data.compositions.map(historyRow));
        next = data.next;
        more.hidden = !next;
        more.textContent = "Show older checks";
        status.textContent = list.childElementCount ? "" : "Your checked sentences will appear here.";
    } catch {
        if (version !== historyVersion) return;
        status.textContent = "Couldn’t load previous checks.";
        next = before;
        more.hidden = false;
        more.textContent = "Retry";
    }
}
more.onclick = () => loadHistory(next);

function setChecking(value) {
    checking = value;
    form.querySelector("fieldset").disabled = value;
    submit.textContent = value ? "Checking…" : "Check sentence";
    list.inert = value;
}

function resetSession() {
    historyVersion++;
    list.replaceChildren();
    result.replaceChildren();
    result.hidden = true;
    selectedId = null;
    more.hidden = true;
    form.hidden = false;
    error.textContent = "";
    status.textContent = "";
    setChecking(false);
}

export function showCompose() {
    const token = getStoredToken();
    if (session !== token) {
        if (session) form.reset();
        resetSession();
        session = token;
    }
    if (token) loadHistory();
    else status.textContent = "Sign in to check a sentence and save your feedback.";
}

window.addEventListener("storage", event => {
    if (event.key !== "authToken" && event.key !== null) return;
    form.reset();
    session = null;
    resetSession();
    if (!document.getElementById("viewCompose").classList.contains("hidden")) showCompose();
});

form.onsubmit = async event => {
    event.preventDefault();
    if (checking) return;
    const japanese = form.elements.japanese.value.trim();
    const english = form.elements.english.value.trim();
    const tone = form.elements.tone.value;
    if (!/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u.test(japanese)) {
        error.textContent = "Enter your sentence in Japanese.";
        return form.elements.japanese.focus();
    }
    if (!/[a-z]/i.test(english)) {
        error.textContent = "Enter what you meant in English.";
        return form.elements.english.focus();
    }
    const token = getStoredToken();
    if (!token) return showLoginOverlay("Sign in to check your sentence and save your feedback.");
    if (session !== token) return showCompose();
    error.textContent = "";
    setChecking(true);
    try {
        const res = await authFetch(endpoint, { method: "POST", body: JSON.stringify({ japanese, english, tone }) });
        if (token !== getStoredToken()) return;
        if (res.status === 429) {
            error.textContent = "Too many checks. Wait a minute and try again.";
            return;
        }
        if (!res.ok) throw new Error();
        const { composition } = await res.json();
        if (session !== token) return;
        form.reset();
        showFeedback(composition);
        loadHistory();
    } catch {
        if (session === token) error.textContent = "Couldn’t check your sentence. Your draft is still here. Please try again.";
    } finally {
        if (session === token) setChecking(false);
    }
};
