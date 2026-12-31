// Polls, focus and paste events all share one last item. A screenshot can
// have exactly the same size as the previous one but contain different text.
async function identify(value) {
    if (typeof value === "string") return "text:" + value;
    const bytes = await value.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return "image:" + new Uint8Array(digest).join(".");
}

async function readClipboard() {
    if (!navigator.clipboard?.read) return navigator.clipboard.readText();
    const items = await navigator.clipboard.read();
    for (const item of items) {
        const image = item.types.find(type => type.startsWith("image/"));
        if (image) return item.getType(image);
        if (item.types.includes("text/plain")) return (await item.getType("text/plain")).text();
    }
    return "";
}

export function watchClipboard({ toggle, input, status, paused, onText, onImage, onDisable }) {
    let last;
    let reading = false;
    let generation = 0;
    const active = () => toggle.checked && !document.hidden && document.hasFocus();

    async function accept(value, id, explicit = false) {
        const key = await identify(value);
        if (id !== generation || !active() || (!explicit && key === last)) return;
        last = key;
        // Don't replay a phrase copied for a private editor after it closes.
        if (paused()) return;
        if (typeof value === "string") {
            if (value.trim() && value.length <= 50) onText(value.trim());
        } else {
            onImage(value);
        }
    }

    async function check() {
        if (reading || !active()) return;
        reading = true;
        const id = generation;
        try {
            const value = await readClipboard();
            if (id !== generation || !active()) return;
            status.textContent = "";
            await accept(value, id);
        } catch {
            if (id === generation && active() && !status.textContent) {
                status.textContent = "Can’t read the clipboard. Allow access or paste into Search.";
            }
        } finally {
            reading = false;
        }
    }

    // Explicit paste works even when the browser disallows background reads.
    document.addEventListener("paste", event => {
        if (!active() || paused() || event.defaultPrevented || !event.clipboardData ||
            (event.target !== input && event.target.closest?.("input,textarea,[contenteditable]"))) return;
        const file = [...event.clipboardData.files].find(file => file.type.startsWith("image/"));
        const value = file || event.clipboardData.getData("text/plain");
        if (!file && (!value.trim() || value.length > 50)) return;
        event.preventDefault();
        accept(value, ++generation, true).catch(() => {
            status.textContent = "Couldn’t read the pasted image.";
        });
    });

    const setting = "clipboardEnabled";
    function changed() {
        generation++;
        last = undefined;
        status.textContent = "";
        if (toggle.checked) check();
        else onDisable();
    }
    function restore() {
        let enabled;
        try {
            enabled = localStorage.getItem(setting) === "true";
        } catch {
            return;
        }
        if (toggle.checked !== enabled) {
            toggle.checked = enabled;
            changed();
        } else check();
    }
    toggle.addEventListener("change", () => {
        changed();
        try {
            localStorage.setItem(setting, String(toggle.checked));
        } catch {
            status.textContent = "Couldn’t save the clipboard setting on this device.";
        }
    });
    window.addEventListener("pageshow", restore);
    window.addEventListener("storage", event => {
        if (event.key === setting || event.key === null) restore();
    });
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    setInterval(check, 500);
    restore();
}
