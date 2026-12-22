// Introduction / How-To page (Guide). Renders a role toggle (student / teacher)
// followed by fade-in feature blocks. Reachable at #/intro.
//
// Each feature block can optionally include a `gif` path and a `caption`. The
// gif is loaded with native lazy-loading. Drop GIF files into
// /var/www/yomitan/assets/guide/ on the Pi (path is relative to /yomitan/).
//
// Suggested filename convention: <feature-slug>.mp4 (e.g. save-words.mp4).
// Recommended size: ~720px wide, under 3 MB so the Pi serves them quickly.

import escapeHtml from "lodash/escape.js";

const STUDENT_FEATURES = [
    {
        title: "Look up words and sentences",
        body: "Paste or type words into the search bar. Nuff said, it's a simple dictionary search.",
        gif: "assets/guide/dict_search_output.mp4",
        caption:
            "Type a word, hit search — see meanings, readings, and example tokens.",
    },
    {
        title: "Image lookup (OCR)",
        body: "Turn on the clipboard feature and copy a snapshot (small) of Japanese text to your clipboard and Yomitan-Lite will run it through OCR locally on the server, no third-party AI charges.",
        gif: "assets/guide/ocr_view_output.mp4",
        caption:
            "Toggle clipboard, copy a screenshot — Yomitan-Lite auto-searches the recognised text.",
    },
    {
        title: "Save words you want to review",
        body: "Each result has a save button. Saved words land in your personal library of decks. A deck is always auto-created upon saving a word on each new day. You can then create custom tags and attach them to any deck.",
        gif: "assets/guide/deck_view_output.mp4",
        caption:
            "Click the bookmark on any result to save it. Today's deck holds it automatically.",
    },
    {
        title: "Build decks and quiz yourself",
        body: "For each saved deck, you can quiz yourself on the saved words. Go to the Quiz section to test yourself on the meaning and reading of your saved words. Your scores are stored so if you have a teacher, they can see how you're going. You can also be assigned quizzes by your teacher.",
        gif: "assets/guide/quiz_view_output.mp4",
        caption:
            "Quiz mode tests meaning (意味) and reading (読み) for each saved word.",
    },
];

const TEACHER_FEATURES = [
    {
        title: "Add up to 15 students",
        body: "Ask your student to sign in and create their account first, then add them to your roster by email. Until they sign in, their slot shows as 'Invited'; once linked, it turns 'Enrolled'.",
        gif: "assets/guide/teacher-add-student.mp4",
        caption: "Invited (grey) → Enrolled (green) once the student signs in.",
    },
    {
        title: "Assign decks to a student",
        body: "Build a deck yourself or copy one, then assign it. The student gets it in their library tagged as 'assigned'.",
        gif: "assets/guide/teacher-assign-deck.mp4",
        caption:
            "Drag a deck onto a student — they see it under the 'assigned' filter.",
    },
    {
        title: "See per-word quiz results",
        body: "Open a student's deck to see which words they got right (意味 / 読み) on their latest attempt, green tick or red cross per word.",
        gif: "assets/guide/teacher-quiz-results.mp4",
        caption:
            "Per-word ticks / crosses for the student's most recent attempt.",
    },
    {
        title: "Stay in sync with their progress",
        body: "Quiz scores and saved words are visible without nagging the student to send screenshots. You focus on coaching, not bookkeeping.",
        gif: "assets/guide/teacher-progress.mp4",
        caption:
            "Latest scores and saved-word counts on the roster — no follow-up DMs needed.",
    },
];

function featureBlockHtml(f, i) {
    const mediaHtml = f.gif
        ? `<figure class="intro-feature-media">
               <video src="${escapeHtml(f.gif)}" autoplay loop muted playsinline preload="metadata" aria-label="${escapeHtml(f.title)}"></video>
               ${f.caption ? `<figcaption>${escapeHtml(f.caption)}</figcaption>` : ""}
           </figure>`
        : "";
    return `
        <div class="intro-feature" style="animation-delay:${i * 80}ms">
            <div class="intro-feature-text">
                <h3>${escapeHtml(f.title)}</h3>
                <p>${escapeHtml(f.body)}</p>
            </div>
            ${mediaHtml}
        </div>
    `;
}

function featureBlocksHtml(features) {
    return features.map((f, i) => featureBlockHtml(f, i)).join("");
}

function renderIntro(role) {
    const container = document.getElementById("introPage");
    if (!container) return;
    const features = role === "teacher" ? TEACHER_FEATURES : STUDENT_FEATURES;
    container.innerHTML = `
        <div class="intro-inner">
            <div class="intro-back-row">
                <a href="#/" class="intro-back-link">← Back to home</a>
            </div>
            <header class="intro-header">
                <h1>How to use Yomitan-Lite</h1>
                <p class="intro-sub">Pick the role that fits you.</p>
            </header>
            <div class="intro-role-toggle" role="tablist">
                <button class="intro-role-btn ${role === "student" ? "active" : ""}" data-role="student" role="tab">学生として — I'm a student</button>
                <button class="intro-role-btn ${role === "teacher" ? "active" : ""}" data-role="teacher" role="tab">先生として — I'm a teacher</button>
            </div>
            <div class="intro-features" id="introFeatures">
                ${featureBlocksHtml(features)}
            </div>
            <div class="intro-footer">
                <a href="#/" class="intro-back-link">← Back to home</a>
            </div>
        </div>
    `;
    container.querySelectorAll(".intro-role-btn").forEach((btn) => {
        btn.addEventListener("click", () => renderIntro(btn.dataset.role));
    });
}

export function showIntro() {
    document.getElementById("studentApp")?.classList.add("hidden");
    document.getElementById("teacherApp")?.classList.add("hidden");
    document.getElementById("introPage")?.classList.remove("hidden");
    renderIntro("student");
    window.scrollTo({ top: 0, behavior: "instant" });
}

export function hideIntro() {
    document.getElementById("introPage")?.classList.add("hidden");
}
