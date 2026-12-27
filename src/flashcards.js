import escapeHtml from "lodash/escape.js";
import { authFetch, getStoredEmail } from "./auth.js";

export async function openFlashcards(deckId, name) {
    const account = getStoredEmail();
    const dialog = document.createElement("dialog");
    dialog.className = "flashcards";
    dialog.setAttribute("aria-label", "Flashcards for " + name);
    dialog.innerHTML = `
        <header>
            <strong>${escapeHtml(name)}</strong>
            <span class="card-count" id="card-position"></span>
            <button class="card-close" aria-label="Close flashcards" title="Close (Esc)">×</button>
        </header>
        <div class="card-stage" aria-live="polite" aria-atomic="true">Loading cards…</div>
        <footer hidden>
            <button class="card-prev" aria-label="Previous card" title="Previous (←)">←</button>
            <button class="card-flip" title="Flip (Space)">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11a9 9 0 0 1 15-6l3 3m0-6v6h-6M21 13a9 9 0 0 1-15 6l-3-3m0 6v-6h6"/></svg>
                Flip
            </button>
            <button class="card-next" aria-label="Next card" title="Next (→)">→</button>
        </footer>`;
    const stage = dialog.querySelector(".card-stage");
    const controller = new AbortController();
    const close = () => dialog.close();
    dialog.querySelector(".card-close").onclick = close;
    dialog.onclose = () => {
        controller.abort();
        dialog.remove();
    };
    // A sign-out in another tab must also hide private notes here.
    window.addEventListener("storage", () => {
        if (account !== getStoredEmail()) close();
    }, { signal: controller.signal });
    document.body.append(dialog);
    dialog.showModal();

    try {
        const res = await authFetch(`/yomitan/api/decks/${deckId}/words?context=1`, {
            signal: controller.signal,
        });
        if (res.status === 401) return close();
        if (!res.ok) throw new Error();
        const { words } = await res.json();
        if (!dialog.open || account !== getStoredEmail()) return close();
        if (!words.length) {
            stage.textContent = "This deck is empty.";
            return;
        }
        study(dialog, stage, words);
    } catch {
        stage.textContent = "Couldn’t load cards. Close and try again.";
    }
}

function study(dialog, stage, words) {
    const count = dialog.querySelector(".card-count");
    const prev = dialog.querySelector(".card-prev");
    const next = dialog.querySelector(".card-next");
    const flip = dialog.querySelector(".card-flip");
    dialog.querySelector("footer").hidden = false;
    prev.hidden = next.hidden = words.length === 1;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let index = 0;

    function show(direction = 0) {
        const { term, reading, glossary, context } = words[index];
        const meaning = glossary.filter(Boolean).join(" · ");
        const position = `${index + 1} / ${words.length}`;
        count.textContent = position;
        prev.disabled = index === 0;
        const restart = index === words.length - 1;
        next.textContent = restart ? "↻" : "→";
        next.setAttribute("aria-label", restart ? "Start again" : "Next card");
        next.title = restart ? "Start again (→)" : "Next (→)";
        stage.style.setProperty("--progress", (index + 1) / words.length);
        stage.innerHTML = `
            <button class="study-card" aria-describedby="card-position">
                <span class="card-face card-front" lang="ja">${escapeHtml(term)}</span>
                <span class="card-face card-back" aria-hidden="true">
                    <span class="card-answer">
                        <span class="card-term" lang="ja">${escapeHtml(term)}</span>
                        ${reading && reading !== term ? `<span class="card-reading" lang="ja">${escapeHtml(reading)}</span>` : ""}
                        ${meaning ? `<span class="card-meaning">${escapeHtml(meaning)}</span>` : ""}
                        ${context?.sentence ? `<span class="card-sentence" lang="ja">${escapeHtml(context.sentence)}</span>` : ""}
                        ${context?.notes ? `<span class="card-notes">${escapeHtml(context.notes)}</span>` : ""}
                    </span>
                </span>
            </button>`;
        const card = stage.querySelector(".study-card");
        const front = card.querySelector(".card-front");
        const back = card.querySelector(".card-back");
        card.onclick = () => {
            const flipped = card.classList.toggle("flipped");
            front.setAttribute("aria-hidden", String(flipped));
            back.setAttribute("aria-hidden", String(!flipped));
            if (flipped) back.scrollTop = 0;
        };
        card.focus({ preventScroll: true });
        if (direction && !reduced.matches) {
            stage.animate([
                { transform: `translateX(${direction * 14}%) rotate(${direction * 2}deg)`, opacity: 0.3 },
                { transform: "none", opacity: 1 },
            ], { duration: 220, easing: "ease-out" });
        }
    }

    function move(step) {
        if (words.length === 1 || index + step < 0) return;
        index = (index + step) % words.length;
        show(step);
    }
    prev.onclick = () => move(-1);
    next.onclick = () => move(1);
    flip.onclick = () => stage.querySelector(".study-card").click();
    dialog.onkeydown = event => {
        if (event.altKey || event.metaKey || event.ctrlKey) return;
        if (event.key === "ArrowRight") move(1);
        else if (event.key === "ArrowLeft") move(-1);
        else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            const face = stage.querySelector('.card-face:not([aria-hidden="true"])');
            face.scrollBy(0, event.key === "ArrowDown" ? 60 : -60);
        } else if (event.key === " " && stage.contains(event.target)) {
            if (!event.repeat) flip.click();
        } else return;
        event.preventDefault();
    };
    if (words.length > 1) enableSwipe(stage, move, reduced);
    show();
}

// Keep vertical gestures native so a long answer can scroll independently.
function enableSwipe(stage, move, reduced) {
    let start;
    let dragged = false;
    stage.onpointerdown = event => {
        if (!event.isPrimary || event.button !== 0) return;
        start = { id: event.pointerId, x: event.clientX, y: event.clientY };
        dragged = false;
    };
    stage.onpointermove = event => {
        if (event.pointerId !== start?.id) return;
        const dx = event.clientX - start.x;
        if (!dragged) {
            if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(event.clientY - start.y)) return;
            stage.setPointerCapture(event.pointerId);
            dragged = true;
        }
        if (!reduced.matches) stage.style.transform = `translateX(${dx * 0.5}px) rotate(${dx / 70}deg)`;
    };
    stage.onpointerup = event => {
        if (event.pointerId !== start?.id) return;
        const dx = event.clientX - start.x;
        start = null;
        stage.style.transform = "";
        if (dragged && Math.abs(dx) > Math.min(60, stage.clientWidth * 0.16)) move(dx < 0 ? 1 : -1);
    };
    stage.onpointercancel = () => {
        start = null;
        stage.style.transform = "";
    };
    stage.addEventListener("click", event => {
        if (dragged && event.detail) event.stopPropagation();
    }, true);
}
