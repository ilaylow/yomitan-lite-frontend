// Entry point. Guest mode: app boots into the student search view
// without forcing sign-in. Login is opt-in via the "Log In" button,
// and authFetch auto-prompts on 401 for gated actions.

import {
  getRole,
  isLoggedIn,
  renderAuthBar,
  setAuthSuccessHandler,
  wireAuthEvents,
} from "./auth.js";
import { enterTeacherMode } from "./teacherApp.js";
import {
  enterStudentMode,
  loadSavedWords,
  renderResults,
} from "./studentApp.js";
import { hideIntro, showIntro } from "./introPage.js";

setAuthSuccessHandler(async ({ role }) => {
  if (role === "teacher") {
    enterTeacherMode();
    return;
  }
  enterStudentMode();
  await loadSavedWords();
  renderResults([]);
});

function routeFromHash() {
  if (location.hash === "#/intro") {
    showIntro();
    return;
  }
  hideIntro();
  // Default to student view (guest or authed student). If authed as teacher, show teacher.
  if (isLoggedIn() && getRole() === "teacher") {
    enterTeacherMode();
  } else {
    enterStudentMode();
  }
}

async function init() {
  wireAuthEvents();
  renderAuthBar();

  // Top-left "Yomitan-Lite" link returns to the home view (Search for students,
  // student-list for teachers). Resets the active tab too.
  document.getElementById("homeLink")?.addEventListener("click", (e) => {
    e.preventDefault();
    if (location.hash) {
      location.hash = "";
    } else {
      // hashchange wouldn't fire if already at "", so route directly.
      routeFromHash();
    }
    document.getElementById("tabSearch")?.click();
  });

  if (isLoggedIn()) {
    if (getRole() !== "teacher") {
      // Background-load saved words so the Decks/Quiz tabs are warm
      loadSavedWords().catch(() => {});
    }
  }

  routeFromHash();
  window.addEventListener("hashchange", routeFromHash);
}

init();
