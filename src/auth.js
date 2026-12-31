// Authentication: localStorage token mgmt, Google sign-in callback,
// role picker, login/logout overlays, and the authFetch wrapper used
// by every other API call in the app.
//
// Guest mode: the app boots without forcing sign-in. Search, tokenize,
// and OCR are open. Save/decks/quiz/teacher all go through authFetch;
// any 401 response auto-opens the login overlay with a contextual toast.

const AUTH_TOKEN_KEY = "authToken";
const AUTH_EMAIL_KEY = "authEmail";
const AUTH_ROLE_KEY = "authRole";

const DEFAULT_GUEST_PROMPT = "Sign in to use this feature.";

let onAuthSuccess = (_payload) => {};

export function setAuthSuccessHandler(fn) {
    onAuthSuccess = fn;
}

function readStorage(key) {
    try { return localStorage.getItem(key); } catch { return null; }
}

export function getRole() {
    return readStorage(AUTH_ROLE_KEY);
}

export function getStoredToken() {
    try {
        const token = localStorage.getItem(AUTH_TOKEN_KEY);
        if (!token) return null;
        const encoded = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
        const payload = JSON.parse(atob(encoded));
        if (payload.exp * 1000 < Date.now()) {
            localStorage.removeItem(AUTH_TOKEN_KEY);
            localStorage.removeItem(AUTH_EMAIL_KEY);
            return null;
        }
        return token;
    } catch {
        return null;
    }
}

export function isLoggedIn() {
    return !!getStoredToken();
}

export function getStoredEmail() {
    return readStorage(AUTH_EMAIL_KEY);
}

/** authFetch is the gate for protected actions. If there's no token,
 *  or the server returns 401, we open the login overlay with a prompt
 *  derived from the caller-supplied `guestPrompt` option. */
export async function authFetch(url, options = {}) {
    const { guestPrompt, ...fetchOpts } = options;
    const token = getStoredToken();
    if (!token) {
        promptForLogin(guestPrompt);
        // Return a synthetic 401 so callers can `if (!res.ok) return;`
        return new Response(null, { status: 401, statusText: "Unauthorized" });
    }
    const headers = {
        ...(fetchOpts.headers || {}),
        Authorization: `Bearer ${token}`,
    };
    if (fetchOpts.body) {
        headers["Content-Type"] = "application/json";
    }
    const res = await fetch(url, { ...fetchOpts, headers });
    // A delayed response from another session must never sign out a newer one.
    if (readStorage(AUTH_TOKEN_KEY) !== token) {
        return new Response(null, { status: 401 });
    }
    if (res.status === 401) {
        localStorage.removeItem(AUTH_TOKEN_KEY);
        localStorage.removeItem(AUTH_EMAIL_KEY);
        localStorage.removeItem(AUTH_ROLE_KEY);
        renderAuthBar();
        promptForLogin(guestPrompt);
    }
    return res;
}

function promptForLogin(message) {
    showLoginToast(message || DEFAULT_GUEST_PROMPT);
    showLoginOverlay(message);
}

export function showLoginToast(message) {
    const el = document.getElementById("loginToast");
    if (!el) return;
    el.textContent = message;
    el.classList.remove("hidden");
    el.classList.add("show");
    clearTimeout(showLoginToast._t);
    showLoginToast._t = setTimeout(() => {
        el.classList.remove("show");
        setTimeout(() => el.classList.add("hidden"), 250);
    }, 2500);
}

export function signOut() {
    localStorage.removeItem(AUTH_TOKEN_KEY);
    localStorage.removeItem(AUTH_EMAIL_KEY);
    localStorage.removeItem(AUTH_ROLE_KEY);
    if (window.google?.accounts?.id) {
        google.accounts.id.disableAutoSelect();
    }
    renderAuthBar();
    // Reload to reset any in-memory authed state (decks list, teacher view, etc.)
    location.reload();
}

export function showRolePicker() {
    document.getElementById("rolePickerOverlay").classList.remove("hidden");
    document.getElementById("loginOverlay").classList.add("hidden");
}

export function hideRolePicker() {
    document.getElementById("rolePickerOverlay").classList.add("hidden");
}

export async function submitRole(role) {
    const res = await authFetch("/yomitan/auth/role", {
        method: "POST",
        body: JSON.stringify({ role }),
    });
    if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(err.error || "Failed to set role");
        return;
    }
    const { token, email, role: confirmedRole } = await res.json();
    localStorage.setItem(AUTH_TOKEN_KEY, token);
    localStorage.setItem(AUTH_EMAIL_KEY, email);
    localStorage.setItem(AUTH_ROLE_KEY, confirmedRole);
    hideRolePicker();
    hideLoginOverlay();
    renderAuthBar();
    onAuthSuccess({ role: confirmedRole });
}

export function showLoginOverlay(contextMessage) {
    const overlay = document.getElementById("loginOverlay");
    if (!overlay) return;
    overlay.classList.remove("hidden");
    const sub = document.getElementById("loginSubtitle");
    if (sub && contextMessage) sub.textContent = contextMessage;
}

export function hideLoginOverlay() {
    document.getElementById("loginOverlay").classList.add("hidden");
}

let displayedToken;
let displayedRole;

/** Toggle the guest/authed children of #authBar based on current auth state. */
export function renderAuthBar() {
    const guest = document.getElementById("authBarGuest");
    const authed = document.getElementById("authBarAuthed");
    if (!guest || !authed) return;
    displayedToken = getStoredToken();
    displayedRole = getRole();
    if (displayedToken) {
        guest.classList.add("hidden");
        authed.classList.remove("hidden");
        const email = getStoredEmail() || "";
        const emailEl = document.getElementById("authEmail");
        if (emailEl) emailEl.textContent = email;
    } else {
        guest.classList.remove("hidden");
        authed.classList.add("hidden");
    }
}

/** Called by Google GSI via the data-callback attribute in index.html. */
window.handleGoogleCredential = async function (response) {
    try {
        const res = await fetch("/yomitan/auth/google", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ idToken: response.credential }),
        });

        if (!res.ok) {
            const err = await res.json();
            alert(err.error || "Sign-in failed");
            return;
        }

        const { token, email, role, needs_role } = await res.json();
        localStorage.setItem(AUTH_TOKEN_KEY, token);
        localStorage.setItem(AUTH_EMAIL_KEY, email);
        if (needs_role) {
            localStorage.removeItem(AUTH_ROLE_KEY);
            renderAuthBar();
            showRolePicker();
            return;
        }
        if (role) localStorage.setItem(AUTH_ROLE_KEY, role);
        hideLoginOverlay();
        renderAuthBar();
        if (role) onAuthSuccess({ role });
    } catch {
        alert("Sign-in failed. Is the server running?");
    }
};

export function wireAuthEvents() {
    // A background tab can be restored with another account's DOM. Discard
    // private views when the session changes, just as on explicit sign-out.
    function syncSession() {
        if (displayedToken !== getStoredToken() || displayedRole !== getRole()) {
            location.reload();
        }
    }
    window.addEventListener("pageshow", syncSession);
    window.addEventListener("focus", syncSession);
    window.addEventListener("storage", event => {
        if (event.key === AUTH_TOKEN_KEY || event.key === AUTH_ROLE_KEY || event.key === null) syncSession();
    });

    document.querySelectorAll(".role-picker-btn").forEach((btn) => {
        btn.addEventListener("click", () => submitRole(btn.dataset.role));
    });
    const signOutBtn = document.getElementById("signOutBtn");
    if (signOutBtn) signOutBtn.addEventListener("click", signOut);

    const loginBtn = document.getElementById("loginBtn");
    if (loginBtn) loginBtn.addEventListener("click", () => showLoginOverlay());

    const closeBtn = document.getElementById("loginCloseBtn");
    if (closeBtn) closeBtn.addEventListener("click", () => {
        hideLoginOverlay();
        // If the user dismissed the overlay from a gated tab (Decks / Quiz /
        // Review), drop them back to the Search tab. Search is always
        // available to guests, so this never leaves them on a broken view.
        document.getElementById("tabSearch")?.click();
    });

    // Click outside the card dismisses the overlay too
    const overlay = document.getElementById("loginOverlay");
    if (overlay) {
        overlay.addEventListener("click", (e) => {
            if (e.target === overlay) hideLoginOverlay();
        });
    }
}
