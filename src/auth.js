// Authentication: localStorage token mgmt, Google sign-in callback,
// role picker, login/logout overlays, and the authFetch wrapper used
// by every other API call in the app.
//
// This module has NO imports from app/student/teacher modules. Post-login
// routing ("show teacher view vs. student view") is the entry point's job —
// register a handler via setAuthSuccessHandler() and we'll invoke it once
// sign-in completes.

const AUTH_TOKEN_KEY = "authToken";
const AUTH_EMAIL_KEY = "authEmail";
const AUTH_ROLE_KEY = "authRole";

let onAuthSuccess = (_payload) => {};

/** Register the post-login routing callback. Called with { role } after
 *  a successful Google sign-in or role-picker submission. */
export function setAuthSuccessHandler(fn) {
    onAuthSuccess = fn;
}

export function getRole() {
    return localStorage.getItem(AUTH_ROLE_KEY);
}

export function getStoredToken() {
    const token = localStorage.getItem(AUTH_TOKEN_KEY);
    if (!token) return null;
    try {
        const payload = JSON.parse(atob(token.split(".")[1]));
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
    return localStorage.getItem(AUTH_EMAIL_KEY);
}

export async function authFetch(url, options = {}) {
    const token = getStoredToken();
    const headers = {
        ...(options.headers || {}),
        Authorization: `Bearer ${token}`,
    };
    if (options.body) {
        headers["Content-Type"] = "application/json";
    }
    return fetch(url, {
        ...options,
        headers,
    });
}

export function signOut() {
    localStorage.removeItem(AUTH_TOKEN_KEY);
    localStorage.removeItem(AUTH_EMAIL_KEY);
    localStorage.removeItem(AUTH_ROLE_KEY);
    // Revoke Google session so the One Tap doesn't auto-sign back in
    if (window.google?.accounts?.id) {
        google.accounts.id.disableAutoSelect();
    }
    showLoginOverlay();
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
    onAuthSuccess({ role: confirmedRole });
}

export function showLoginOverlay() {
    document.getElementById("loginOverlay").classList.remove("hidden");
    document.getElementById("authBar").classList.add("hidden");
}

export function hideLoginOverlay() {
    document.getElementById("loginOverlay").classList.add("hidden");
    const email = localStorage.getItem(AUTH_EMAIL_KEY) || "";
    document.getElementById("authEmail").textContent = email;
    document.getElementById("authBar").classList.remove("hidden");
}

/** Called by Google GSI via the data-callback attribute in index.html.
 *  Must be on window because GSI looks it up by name from a string. */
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
            showRolePicker();
            return;
        }
        if (role) localStorage.setItem(AUTH_ROLE_KEY, role);
        hideLoginOverlay();
        if (role) onAuthSuccess({ role });
    } catch {
        alert("Sign-in failed. Is the server running?");
    }
};

/** Wire the DOM event listeners owned by this module. Call once at boot. */
export function wireAuthEvents() {
    document.querySelectorAll(".role-picker-btn").forEach((btn) => {
        btn.addEventListener("click", () => submitRole(btn.dataset.role));
    });
    document.getElementById("signOutBtn").addEventListener("click", signOut);
}
