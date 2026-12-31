// Cached pages may still request the old, unversioned bundle. Check the
// markup before any module tries to bind events to controls it expects.
const page = new URL(location.href);
const retry = "yomitan-reload";
const expected = ["clipboardStatus", "startupNotice", "comparePages", "composePages"];
if (expected.some(id => !document.getElementById(id))) {
    if (!page.searchParams.has(retry)) {
        page.searchParams.set(retry, "1");
        location.replace(page.href);
    } else {
        showStartupError();
    }
} else {
    if (page.searchParams.has(retry)) {
        page.searchParams.delete(retry);
        history.replaceState(history.state, "", page.href);
    }
    // esbuild includes this in the same bundle. Startup failures must never
    // leave the default guest markup looking like a working session.
    import("./main.js").catch(showStartupError);
}

function showStartupError() {
    const notice = document.getElementById("startupNotice");
    if (notice) notice.hidden = false;
    else document.body.textContent = "Yomitan couldn’t start. Please reload this page.";
}
