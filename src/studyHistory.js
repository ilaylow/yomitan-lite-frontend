import { authFetch, getStoredToken } from "./auth.js";

// Keep only the visible ten rows. Earlier pages need just one cursor each.
export function studyHistory(prefix, endpoint, field, noun, renderRow) {
    const search = document.getElementById(prefix + "Filter");
    const list = document.getElementById(prefix + "List");
    const status = document.getElementById(prefix + "Status");
    const nav = document.getElementById(prefix + "Pages");
    const [newer, older] = nav.querySelectorAll("button");
    const page = nav.querySelector("span");
    let timer;
    let request;
    let cursors = [undefined];
    let next;

    function cancel() {
        clearTimeout(timer);
        request?.abort();
        nav.hidden = true;
    }

    async function load(path = [undefined]) {
        cancel();
        const token = getStoredToken();
        if (!token) return;
        const q = search.value.trim();
        const before = path.at(-1);
        const controller = new AbortController();
        request = controller;
        const current = () => !controller.signal.aborted && getStoredToken() === token;
        status.textContent = "Loading " + noun + "…";
        try {
            const url = q ? endpoint + "/history" : endpoint + (before ? "?before=" + before : "");
            const res = await authFetch(url, {
                signal: controller.signal, cache: "no-store",
                ...(q && { method: "POST", body: JSON.stringify({ q, before }) }),
            });
            if (!res.ok) throw new Error();
            const data = await res.json();
            if (!current()) return;
            const rows = data[field];
            if (!rows.length && path.length > 1) return load(path.slice(0, -1));
            cursors = path;
            next = data.next;
            list.replaceChildren(...rows.map(renderRow));
            status.textContent = rows.length ? "" :
                q ? "No matching " + noun + "." : "Your " + noun + " will appear here.";
            page.textContent = "Page " + path.length;
            newer.disabled = path.length === 1;
            older.disabled = !next;
            nav.hidden = newer.disabled && older.disabled;
        } catch {
            if (!current()) return;
            status.textContent = "Couldn’t load " + noun + ". ";
            const retry = document.createElement("button");
            retry.textContent = "Retry";
            retry.onclick = () => load(path);
            status.append(retry);
        }
    }

    function filter(event) {
        cancel();
        list.replaceChildren();
        status.textContent = "";
        if (!event.isComposing) timer = setTimeout(() => load(), 300);
    }
    search.oninput = filter;
    search.oncompositionend = filter;
    newer.onclick = () => load(cursors.slice(0, -1));
    older.onclick = () => load([...cursors, next]);

    function reset() {
        cancel();
        list.replaceChildren();
        search.value = "";
        search.hidden = true;
        status.textContent = "";
        cursors = [undefined];
    }
    return {
        reset,
        refresh() { search.hidden = false; load(); },
        afterDelete() { if (!request?.signal.aborted) load(cursors); },
    };
}
