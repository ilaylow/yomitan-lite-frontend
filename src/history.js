import { authFetch, getStoredToken, getRole, showLoginToast } from "./auth.js";

const localKey = "queryHistory";
const limit = 50;
const endpoint = "/yomitan/api/history";

function guestHistory() {
    try {
        const values = JSON.parse(localStorage.getItem(localKey) || "[]");
        return values.filter((v) => typeof v === "string").slice(0, limit);
    } catch {
        return [];
    }
}

export function createHistory(onSelect) {
    const sidebar = document.getElementById("historySidebar");
    const trigger = document.getElementById("historyTrigger");
    const list = document.getElementById("historyList");
    const clear = document.getElementById("historyClear");
    const label = document.getElementById("historyLabel");
    const status = document.getElementById("historyStatus");
    let session;
    let pending = Promise.resolve();

    function render(items) {
        list.replaceChildren();
        clear.hidden = !items.length;
        status.textContent = items.length ? "" : "No history yet";
        for (const { id, query } of items) {
            const row = document.createElement("div");
            row.className = "history-row";
            const lookup = document.createElement("button");
            lookup.className = "history-item";
            lookup.textContent = query;
            lookup.title = query;
            lookup.onclick = () => {
                setOpen(false);
                onSelect(query);
            };
            const remove = document.createElement("button");
            remove.className = "history-remove";
            remove.textContent = "×";
            remove.setAttribute("aria-label", `Remove ${query} from history`);
            remove.onclick = () => update("DELETE", query, id);
            row.append(lookup, remove);
            list.append(row);
        }
    }

    function update(method = "GET", query, id) {
        const token = getStoredToken();
        if (method === "DELETE" && session !== token) return update();
        if (token !== session) {
            session = token;
            list.replaceChildren();
            clear.hidden = true;
            status.textContent = "Loading…";
            label.textContent = token ? "Account history" : "Device history";
        }

        // The old browser list has no account owner. Never upload it on sign-in.
        if (!token) {
            let items = guestHistory();
            if (method === "POST") {
                items = [query, ...items.filter((q) => q !== query)].slice(0, limit);
            } else if (method === "DELETE") {
                items = query ? items.filter((q) => q !== query) : [];
            }
            if (method !== "GET") {
                try {
                    localStorage.setItem(localKey, JSON.stringify(items));
                } catch {
                    showLoginToast("Couldn’t save history on this device.");
                    return;
                }
            }
            render(items.map((q) => ({ query: q })));
            return;
        }
        if (getRole() !== "student") return;

        // Serialize lookups and edits so a late refresh cannot undo a newer change.
        pending = pending.then(async () => {
            if (getStoredToken() !== token) return;
            const res = await authFetch(id ? `${endpoint}/${id}` : endpoint, {
                method,
                cache: "no-store",
                body: method === "POST" ? JSON.stringify({ query }) : undefined,
            });
            if (!res.ok) throw new Error("History request failed");
            const { history } = await res.json();
            if (getStoredToken() === token) render(history);
        }).catch(() => {
            if (getStoredToken() !== token) {
                update();
                return;
            }
            status.textContent = "Couldn’t sync history. Reopen to refresh.";
            if (method !== "GET") showLoginToast("Couldn’t save the history change.");
        });
    }

    clear.onclick = () => {
        const scope = session ? "your account on all devices" : "this browser";
        if (confirm(`Clear search history for ${scope}?`)) update("DELETE");
    };

    function setOpen(open) {
        if (open === sidebar.classList.contains("open")) return;
        sidebar.classList.toggle("open", open);
        trigger.setAttribute("aria-expanded", String(open));
        if (open) update();
    }

    trigger.onclick = (event) => {
        // A mouse already opened the panel on hover. Touch and keyboard toggle it.
        setOpen(event.pointerType === "mouse" || !sidebar.classList.contains("open"));
    };
    sidebar.addEventListener("pointerenter", (event) => {
        if (event.pointerType === "mouse") setOpen(true);
    });
    sidebar.addEventListener("pointerleave", (event) => {
        if (event.pointerType === "mouse" && !sidebar.querySelector(":focus-visible")) setOpen(false);
    });
    sidebar.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
            setOpen(false);
            trigger.focus();
        }
    });
    sidebar.addEventListener("focusout", (event) => {
        if (event.relatedTarget && !sidebar.contains(event.relatedTarget)) setOpen(false);
    });
    document.addEventListener("pointerdown", (event) => {
        if (!sidebar.contains(event.target)) setOpen(false);
    });
    window.addEventListener("storage", (event) => {
        if (event.key === "authToken" || event.key === localKey || event.key === null) update();
    });
    window.addEventListener("focus", () => {
        if (sidebar.classList.contains("open")) update();
    });

    return { refresh: () => update(), add: (query) => update("POST", query) };
}
