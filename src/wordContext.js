import { authFetch, getStoredEmail } from "./auth.js";

export function attachWordContext(entry, word, deckId, account) {
    const header = entry.querySelector(".saved-word-header, .entry-decks");
    const path = deckId == null ? "/yomitan/api/words" : `/yomitan/api/decks/${deckId}/words`;
    const toggle = document.createElement("button");
    toggle.className = "context-toggle";
    toggle.type = "button";
    header.insertBefore(toggle, header.querySelector(".deck-remove-btn"));
    const panel = document.createElement("div");
    panel.className = "word-context";
    panel.dataset.wordId = word.id;
    entry.append(panel);
    const panels = () => document.querySelectorAll(`.word-context[data-word-id="${word.id}"]`);

    function render(context) {
        word.context = context;
        toggle.textContent = context ? "Edit context" : "+ Add context";
        toggle.setAttribute("aria-label", toggle.textContent + " for " + word.term);
        toggle.setAttribute("aria-expanded", "false");
        panel.replaceChildren();
        if (!context) return;
        for (const field of ["sentence", "notes"]) {
            if (!context[field]) continue;
            const line = document.createElement("p");
            line.className = "context-" + field;
            line.textContent = context[field];
            panel.append(line);
        }
    }
    render(word.context);
    panel.addEventListener("contextsaved", (event) => render(event.detail));

    toggle.addEventListener("click", () => {
        // Keep one draft, including when moving between Search and Decks.
        let initial = word.context;
        for (const other of panels()) {
            const draft = other.querySelector(".context-editor");
            if (!draft) continue;
            if (draft.getClientRects().length || draft.elements.sentence.disabled) {
                draft.querySelector("textarea").focus();
                return;
            }
            initial = { sentence: draft.elements.sentence.value, notes: draft.elements.notes.value };
            draft.querySelector(".context-cancel").click();
        }
        toggle.setAttribute("aria-expanded", "true");
        panel.innerHTML = `
          <form class="context-editor">
            <label>Sentence
              <textarea name="sentence" rows="2" maxlength="1000" placeholder="Paste or type the sentence you saw"></textarea>
            </label>
            <label>Notes
              <textarea name="notes" rows="2" maxlength="4000" placeholder="What would you like to remember?"></textarea>
            </label>
            <div class="context-actions">
              <span>Only you can see this</span>
              <button type="button" class="context-cancel">Cancel</button>
              <button type="submit" class="context-save">Save</button>
            </div>
            <p role="alert"></p>
          </form>`;
        const form = panel.querySelector("form");
        const { sentence, notes } = form.elements;
        const save = form.querySelector(".context-save");
        const cancel = form.querySelector(".context-cancel");
        const error = form.querySelector('[role="alert"]');
        sentence.value = initial?.sentence || "";
        notes.value = initial?.notes || "";
        sentence.focus();

        function updateAction() {
            const empty = !sentence.value.trim() && !notes.value.trim();
            save.disabled = empty && !word.context;
            save.textContent = empty && word.context ? "Clear context" : "Save";
        }
        updateAction();
        form.addEventListener("input", updateAction);
        cancel.onclick = () => {
            render(word.context);
            toggle.focus();
        };
        form.onkeydown = (event) => {
            if (event.isComposing) return;
            if (event.key === "Escape") cancel.click();
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                save.click();
            }
        };
        form.onsubmit = async (event) => {
            event.preventDefault();
            if (save.disabled) return;
            if (getStoredEmail() !== account) {
                error.textContent = "Account changed. Reload the page before saving.";
                return;
            }
            const body = JSON.stringify({ sentence: sentence.value, notes: notes.value });
            error.textContent = "";
            for (const field of form.elements) field.disabled = true;
            save.textContent = "Saving…";
            try {
                const res = await authFetch(`${path}/${word.id}/context`, {
                    method: "PUT", body,
                });
                if (!res.ok) throw new Error("Save failed");
                const { context } = await res.json();
                for (const other of panels()) {
                    other.dispatchEvent(new CustomEvent("contextsaved", { detail: context }));
                }
                toggle.focus({ preventScroll: true });
            } catch {
                for (const field of form.elements) field.disabled = false;
                updateAction();
                error.textContent = "Couldn’t save context. Please try again.";
            }
        };
    });
}
