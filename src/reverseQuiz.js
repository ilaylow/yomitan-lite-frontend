import escapeHtml from "lodash/escape.js";
import { authFetch, getStoredEmail } from "./auth.js";

// Reverse is recognition practice. It has no reading step or review signals.
export async function startReverseQuiz(container, deckId, back, shuffle) {
    const url = `/yomitan/api/decks/${deckId}/reverse-quiz`;
    const account = getStoredEmail();
    const host = document.createElement("div");
    host.className = "reverse-quiz";
    container.replaceChildren(host);
    host.innerHTML = '<div class="loading"><div class="spinner"></div></div>';

    let words;
    let skipped;
    let revision;
    const answers = [];
    try {
        const res = await authFetch(url);
        if (!res.ok) {
            if (res.status === 422) return unavailable("Not enough distinct words with English meanings for this deck.");
            throw new Error();
        }
        const data = await res.json();
        words = shuffle(data.words);
        skipped = data.skipped;
        revision = data.revision;
        if (host.isConnected) question();
    } catch {
        unavailable("Couldn’t load this reverse quiz.");
    }

    function unavailable(message) {
        host.innerHTML = `<p class="no-results">${message}</p><button class="review-action">Back to decks</button>`;
        host.querySelector("button").onclick = back;
    }

    function question() {
        const index = answers.length;
        const word = words[index];
        const options = shuffle([word.term, ...word.distractors]);
        host.innerHTML = `
          <div class="quiz-progress">
            <div class="quiz-progress-bar">
              <div class="quiz-progress-fill" style="width:${100 * index / words.length}%"></div>
            </div>
            <span class="quiz-progress-text">${index + 1} / ${words.length}</span>
          </div>
          <div class="quiz-card" id="quizMeaningStep">
            <div class="quiz-term" tabindex="-1">${escapeHtml(word.glossary.join("; "))}</div>
            <div class="quiz-label">Choose the Japanese word</div>
            <div class="quiz-options">
              ${options.map((term, i) => `
                <button class="quiz-option-btn">
                  <span class="quiz-opt-num">${i + 1}</span>
                  <span class="quiz-opt-text" lang="ja">${escapeHtml(term)}</span>
                </button>`).join("")}
            </div>
            <div class="quiz-feedback" role="status"></div>
          </div>
          ${skipped ? `<p class="reverse-note">Skipped ${skipped} without a saved meaning.</p>` : ""}`;
        const buttons = host.querySelectorAll(".quiz-option-btn");
        buttons.forEach((btn, i) => {
            btn.onclick = () => {
                if (btn.disabled) return;
                const picked = options[i];
                answers.push({ wordId: word.id, picked });
                host.querySelector(".quiz-progress-fill").style.width = (100 * answers.length / words.length) + "%";
                buttons.forEach((option, j) => {
                    option.disabled = true;
                    if (options[j] === word.term) option.classList.add("quiz-option-correct");
                });
                const correct = picked === word.term;
                if (!correct) btn.classList.add("quiz-option-incorrect");
                const feedback = host.querySelector(".quiz-feedback");
                const last = answers.length === words.length;
                feedback.innerHTML = `
                  <span class="${correct ? "quiz-correct" : "quiz-incorrect"}">${correct ? "Correct" : "Incorrect"}</span>
                  <span class="quiz-answer-hint" lang="ja">${answerLabel(word)}</span>
                  <button class="quiz-next-btn">${last ? "See results" : "Next"}<span class="quiz-opt-num quiz-next-kbd">↵</span></button>`;
                const next = feedback.querySelector("button");
                next.onclick = last ? results : question;
                next.scrollIntoView({ block: "nearest" });
            };
        });
        host.querySelector(".quiz-term").focus({ preventScroll: true });
        host.querySelector(".quiz-card").scrollIntoView({ block: "nearest" });
    }

    function answerLabel(word) {
        return escapeHtml(word.term) + (word.reading && word.reading !== word.term
            ? ` (${escapeHtml(word.reading)})` : "");
    }

    function results() {
        const correct = words.filter((word, i) => word.term === answers[i].picked).length;
        host.innerHTML = `
          <div class="review-summary">
            <div>
              <h2>Reverse complete</h2>
              <p>${correct} / ${words.length} correct · ${Math.round(100 * correct / words.length)}%</p>
            </div>
            <button class="review-action" disabled>Back to decks</button>
          </div>
          <div class="reverse-note" role="status"></div>
          <div class="reverse-breakdown">
            ${words.map((word, i) => {
                const picked = answers[i].picked;
                const ok = word.term === picked;
                return `<div>
                    <span>${escapeHtml(word.glossary.join("; "))}</span>
                    <span class="${ok ? "quiz-ans-correct" : "quiz-ans-wrong"}" lang="ja">
                      ${ok ? "✓ " : "✗ " + escapeHtml(picked) + " → "}${answerLabel(word)}
                    </span>
                 </div>`;
            }).join("")}
          </div>`;
        const goBack = host.querySelector(".review-action");
        goBack.onclick = back;
        host.querySelector(".review-summary").scrollIntoView({ block: "nearest" });
        const status = host.querySelector('[role="status"]');
        async function save() {
            if (account !== getStoredEmail()) {
                status.textContent = "Account changed. This score was not saved.";
                goBack.disabled = false;
                return;
            }
            goBack.disabled = true;
            status.textContent = "Saving score…";
            try {
                const res = await authFetch(url, { method: "PUT", body: JSON.stringify({ answers, revision }) });
                if (res.status === 400 || res.status === 409 || res.status === 404) {
                    status.textContent = "The deck changed during the quiz. This score was not saved.";
                    return;
                }
                if (!res.ok) throw new Error();
                status.textContent = "";
            } catch {
                status.innerHTML = 'Couldn’t save this score. <button>Retry</button>';
                status.querySelector("button").onclick = save;
            } finally {
                goBack.disabled = false;
            }
        }
        save();
    }
}
