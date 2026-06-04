// Entry point. Wires up auth, post-login routing, and boots into the right view.

import {
  getRole,
  hideLoginOverlay,
  isLoggedIn,
  setAuthSuccessHandler,
  showLoginOverlay,
  wireAuthEvents,
} from "./auth.js";
import { enterTeacherMode } from "./teacherApp.js";
import {
  enterStudentMode,
  loadSavedWords,
  renderResults,
} from "./studentApp.js";

// Route the user to the right view once auth.js reports a successful sign-in.
setAuthSuccessHandler(async ({ role }) => {
  if (role === "teacher") {
    enterTeacherMode();
    return;
  }
  enterStudentMode();
  await loadSavedWords();
  renderResults([]);
});

async function init() {
  wireAuthEvents();
  if (isLoggedIn()) {
    hideLoginOverlay();
    if (getRole() === "teacher") {
      enterTeacherMode();
    } else {
      enterStudentMode();
      await loadSavedWords();
    }
  } else {
    showLoginOverlay();
  }
}

init();
