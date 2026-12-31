import escapeHtml from "lodash/escape.js";
import { authFetch, getStoredToken, showLoginOverlay } from "./auth.js";

const endpoint = "/yomitan/api/compare";
const form = document.getElementById("compareForm");
const fields = document.getElementById("compareWords");
const add = document.getElementById("compareAdd");
const submit = form.querySelector('[type="submit"]');
const error = document.getElementById("compareError");
const result = document.getElementById("compareResult");
const list = document.getElementById("compareList");
const status = document.getElementById("compareStatus");
const more = document.getElementById("compareMore");
const labels = { same: "Same sense", different: "Meaning or tone shifts", unnatural: "Unnatural here" };
let session;
let version = 0;
let selected;
const inputs = () => [...fields.querySelectorAll("input")];
const wordsOf = item => item.feedback.entries.map(entry => entry.word);

function labelFields() {
    const words = inputs();
    add.hidden = words.length === 5;
    words.forEach((input, i) => {
        input.setAttribute("aria-label", "Japanese word " + (i + 1));
        input.placeholder = ["学ぶ", "習う"][i] || "Word " + (i + 1);
        const remove = input.nextElementSibling;
        remove.hidden = words.length === 2;
        remove.setAttribute("aria-label", "Remove word " + (i + 1));
    });
}

function appendWord(value = "") {
    const field = document.createElement("div");
    field.innerHTML = `<input lang="ja" maxlength="40" required autocomplete="off">
        <button type="button">×</button>`;
    const input = field.querySelector("input");
    input.value = value;
    field.querySelector("button").onclick = () => {
        field.remove();
        labelFields();
        inputs().at(-1).focus();
    };
    fields.append(field);
    return input;
}

add.onclick = () => {
    const input = appendWord();
    labelFields();
    input.focus();
};
form.oninput = () => { error.textContent = ""; };

function edit(words) {
    if (words) {
        fields.replaceChildren();
        words.forEach(appendWord);
        labelFields();
    }
    selected = null;
    error.textContent = "";
    result.hidden = true;
    result.replaceChildren();
    form.hidden = false;
    if (!submit.matches(":disabled") && form.getClientRects().length) inputs()[0].focus();
}

function example(entry) {
    return `<article>
        <h3 lang="ja">${escapeHtml(entry.word)} <small>${escapeHtml(entry.reading)}</small></h3>
        <p lang="ja">${escapeHtml(entry.example)}</p>
        <p class="compare-translation">${escapeHtml(entry.translation)}</p>
        <details ${entry.swaps.length === 1 ? "open" : ""}>
            <summary>Can I swap ${escapeHtml(entry.word)}?</summary>
            ${entry.swaps.map(swap => `<div class="compare-swap">
                <strong lang="ja">${escapeHtml(swap.word)}</strong>
                <span class="fit-${escapeHtml(swap.fit)}">${labels[swap.fit]}</span>
                <p>${escapeHtml(swap.reason)}</p>
            </div>`).join("")}
        </details>
    </article>`;
}

function showResult(item, reused = false) {
    selected = item.id;
    const { summary, entries, rule } = item.feedback;
    const hasDraft = inputs().some(input => input.value.trim());
    form.hidden = true;
    result.hidden = false;
    result.innerHTML = `
        <div class="compose-bar">
            <h2 lang="ja">${escapeHtml(wordsOf(item).join(" ・ "))}</h2>
            <button data-edit>Edit words</button>
            <button data-back>${hasDraft ? "Back to draft" : "New comparison"}</button>
        </div>
        ${reused ? '<p class="compare-reused">Opened from your saved comparisons.</p>' : ""}
        <p>${escapeHtml(summary)}</p>
        <dl>${entries.map(entry => `<div>
            <dt lang="ja">${escapeHtml(entry.word)} <small>${escapeHtml(entry.reading)}</small></dt>
            <dd><strong>${escapeHtml(entry.meaning)}</strong> · ${escapeHtml(entry.register)}
                <p>${escapeHtml(entry.usage)}</p></dd>
        </div>`).join("")}</dl>
        <p class="compare-rule"><strong>Rule of thumb</strong> ${escapeHtml(rule)}</p>
        <h2>In context</h2>
        ${entries.map(example).join("")}`;
    result.querySelector("[data-edit]").onclick = () => {
        if (!hasDraft || confirm("Replace your draft with these words?")) edit(wordsOf(item));
    };
    result.querySelector("[data-back]").onclick = () => edit();
    if (result.getClientRects().length) {
        result.focus({ preventScroll: true });
        if (result.getBoundingClientRect().top < 0) result.scrollIntoView();
    }
}

function historyRow(item) {
    const row = document.createElement("div");
    row.className = "compose-row";
    const label = escapeHtml(wordsOf(item).join(" ・ "));
    row.innerHTML = `
        <button class="compose-open"><span lang="ja">${label}</span>
            <small>${new Date(item.created_at * 1000).toLocaleDateString()}</small></button>
        <button class="compose-delete" aria-label="Delete comparison for ${label}">×</button>`;
    row.querySelector(".compose-open").onclick = () => showResult(item);
    const remove = row.querySelector(".compose-delete");
    remove.onclick = async () => {
        if (!confirm("Delete this comparison from your history?")) return;
        const token = session;
        if (!token || token !== getStoredToken()) return showCompare();
        remove.disabled = true;
        try {
            const res = await authFetch(endpoint + "/" + item.id, { method: "DELETE" });
            if (!res.ok) throw new Error();
            if (token !== session) return;
            if (selected === item.id) edit();
            loadHistory();
        } catch {
            remove.disabled = false;
            if (session === token) status.textContent = "Couldn’t delete this comparison. Please try again.";
        }
    };
    return row;
}

async function loadHistory(before) {
    const current = ++version;
    more.hidden = true;
    status.textContent = "Loading comparisons…";
    try {
        const res = await authFetch(endpoint + (before ? "?before=" + before : ""), { cache: "no-store" });
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (current !== version || session !== getStoredToken()) return;
        if (!before) list.replaceChildren();
        list.append(...data.comparisons.map(historyRow));
        more.hidden = !data.next;
        more.textContent = "Show older comparisons";
        more.onclick = () => loadHistory(data.next);
        status.textContent = list.childElementCount ? "" : "Your comparisons will appear here.";
    } catch {
        if (current !== version) return;
        status.textContent = "Couldn’t load your comparisons.";
        more.hidden = false;
        more.textContent = "Retry";
        more.onclick = () => loadHistory(before);
    }
}

function busy(value) {
    form.querySelector("fieldset").disabled = value;
    list.inert = value;
    submit.textContent = value ? "Comparing…" : "Compare";
}

export function showCompare() {
    const token = getStoredToken();
    if (session !== token) {
        version++;
        list.replaceChildren();
        more.hidden = true;
        busy(false);
        if (session || !fields.childElementCount) edit(["", ""]);
        session = token;
    }
    if (token) loadHistory();
    else status.textContent = "Sign in to compare words and save your results.";
}

window.addEventListener("storage", event => {
    if (event.key !== "authToken" && event.key !== null) return;
    if (session || !document.getElementById("viewCompare").classList.contains("hidden")) showCompare();
});

form.onsubmit = async event => {
    event.preventDefault();
    if (submit.matches(":disabled")) return;
    const words = inputs().map(input => input.value.trim().normalize("NFKC"));
    const invalid = words.findIndex((word, i) => word.length > 40 ||
        !/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u.test(word) || words.indexOf(word) !== i);
    if (invalid !== -1) {
        error.textContent = "Enter a different Japanese word in each field.";
        return inputs()[invalid].focus();
    }
    const token = getStoredToken();
    if (!token) return showLoginOverlay("Sign in to compare words and save your results.");
    if (token !== session) return showCompare();
    error.textContent = "";
    busy(true);
    try {
        const res = await authFetch(endpoint, { method: "POST", body: JSON.stringify({ words }) });
        const data = await res.json();
        if (token !== session || token !== getStoredToken()) return;
        if (res.status === 429) {
            error.textContent = data.code === "daily_limit" ? "Daily limit reached. Saved comparisons are still available."
                : "Too many comparisons. Wait a minute and try again.";
        } else if (res.status === 422 || res.status === 400) {
            error.textContent = "Check the spelling of each Japanese word and try again.";
        } else if (res.status === 409) {
            error.textContent = "These words are already being compared. Check your history shortly.";
        } else if (!res.ok) throw new Error();
        else {
            edit(["", ""]);
            showResult(data.comparison, data.reused);
            loadHistory();
        }
    } catch {
        if (session === token) error.textContent = "Couldn’t compare these words. Your draft is still here. Please try again.";
    } finally {
        if (session === token) busy(false);
    }
};
