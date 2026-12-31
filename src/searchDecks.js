import escapeHtml from "lodash/escape.js";
import { authFetch, getStoredEmail } from "./auth.js";
import { attachWordContext } from "./wordContext.js";

const path = "/yomitan/api/words";

// Each occurrence of the same term shares one word, including its context and schedule.
export function bindSearchDecks(container, entries) {
    const account = getStoredEmail();
    const buttons = [...container.querySelectorAll(".save-word-btn")];
    const entryOf = button => entries[button.dataset.index];
    const terms = [...new Set(buttons.map(button => entryOf(button).term))];
    const busy = new Set();
    let version = 0;

    async function change(entry, removeUrl, deckId) {
        const { term, reading, dictionary, senses } = entry;
        if (busy.has(term) || account !== getStoredEmail()) return;
        busy.add(term);
        const affected = buttons.filter(button => entryOf(button).term === term);
        for (const button of affected) button.disabled = true;
        try {
            const res = removeUrl
                ? await authFetch(removeUrl, { method: "DELETE" })
                : await authFetch(path, {
                    method: "POST",
                    body: JSON.stringify({
                        term, reading, dictionary, deckId,
                        glossary: senses.flatMap(sense => sense.glossary.slice(0, 2)),
                    }),
                });
            if (!res.ok) throw new Error();
        } catch {
            alert("Couldn’t update the deck. Please try again.");
        } finally {
            busy.delete(term);
            await refresh();
        }
    }

    function render(button, word) {
        const entry = entryOf(button);
        const { term } = entry;
        const today = word?.decks.find(deck => deck.today);
        button.disabled = busy.has(term);
        button.classList.toggle("saved", !!today);
        button.title = today ? "Remove from today’s deck" : "Add to today’s deck";
        button.setAttribute("aria-label", today ? `Remove ${term} from today’s deck` : `Add ${term} to today’s deck`);
        button.textContent = today ? "★" : "☆";
        button.onclick = () => {
            if (!today) return change(entry);
            const warning = word.decks.length === 1
                ? " This is its last deck. Its saved context and review progress will also be deleted."
                : " It will stay in your other decks.";
            if (confirm(`Remove “${term}” from “${today.name}”?${warning}`)) {
                change(entry, `/yomitan/api/decks/${today.id}/words/${word.id}`);
            }
        };

        const header = button.closest(".entry-header");
        let target = header.parentElement.querySelector(".search-context");
        if (target && target.dataset.id !== String(word?.id)) {
            target.remove();
            target = null;
        }
        if (!word) return;
        if (!target) {
            target = document.createElement("div");
            target.className = "search-context";
            target.dataset.id = word.id;
            target.innerHTML = '<div class="entry-decks"><div class="word-memberships"></div></div>';
            header.after(target);
            attachWordContext(target, word, null, account);
        }
        // Only update the deck controls. A context draft can be open during a save.
        const panel = target.querySelector(".word-memberships");
        const signature = JSON.stringify(word.decks);
        if (panel.dataset.links === signature) return;
        panel.dataset.links = signature;
        const count = word.decks.length;
        panel.innerHTML = `
            <details>
                <summary>${count} deck${count === 1 ? "" : "s"} · ${today ? "Saved today" : "Add to deck"}</summary>
                <div class="membership-list">${word.decks.map(deck =>
                    `<span class="deck-tag">${escapeHtml(deck.name)}</span>`).join("")}</div>
                <select aria-label="Add ${escapeHtml(term)} to another deck"></select>
                <button type="button">Remove from all decks</button>
            </details>`;
        const details = panel.querySelector("details");
        const picker = panel.querySelector("select");
        details.ontoggle = async () => {
            if (!details.open || account !== getStoredEmail()) return;
            picker.disabled = true;
            picker.replaceChildren(new Option("Loading decks…", ""));
            try {
                const res = await authFetch("/yomitan/api/decks");
                if (!res.ok) throw new Error();
                const { decks } = await res.json();
                const linked = new Set(word.decks.map(deck => deck.id));
                const available = decks.filter(deck => deck.owned && !linked.has(deck.id));
                picker.replaceChildren(new Option(available.length ? "Add to another deck…" : "No other decks", ""),
                    ...available.map(deck => new Option(deck.name, deck.id)));
                picker.disabled = !available.length;
            } catch {
                picker.replaceChildren(new Option("Reopen to retry", ""));
            }
        };
        picker.onchange = () => {
            if (!picker.value) return;
            change(entry, null, Number(picker.value));
            picker.value = "";
        };
        panel.querySelector("button").onclick = () => {
            if (confirm(`Remove “${term}” from your saved words and all decks? This also deletes its context and review progress.`)) {
                change(entry, path + "/" + word.id);
            }
        };
    }

    async function refresh() {
        if (!buttons[0]?.isConnected || account !== getStoredEmail()) return;
        const current = ++version;
        try {
            const saved = new Map();
            for (let i = 0; i < terms.length; i += 200) {
                const res = await authFetch(path + "/memberships", {
                    method: "POST", body: JSON.stringify({ terms: terms.slice(i, i + 200) }),
                });
                if (!res.ok) throw new Error();
                const { words } = await res.json();
                if (version !== current || account !== getStoredEmail() || !buttons[0].isConnected) return;
                for (const word of words) saved.set(word.term, word);
            }
            for (const button of buttons) render(button, saved.get(entryOf(button).term));
        } catch {
            if (version !== current) return;
            for (const button of buttons) {
                button.disabled = false;
                button.title = "Retry loading decks";
                button.setAttribute("aria-label", button.title);
                button.textContent = "↻";
                button.onclick = refresh;
            }
        }
    }
    refresh();
    return refresh;
}
