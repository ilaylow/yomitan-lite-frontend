import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
// Run the local build with no web access or real account, profile or clipboard.
const base = resolve("dist/site") + "/";
const folder = mkdtempSync(join(tmpdir(), "yomitan-browser-"));
process.chdir(folder);
const chrome = spawn(
  process.env.CHROMIUM || "chromium",
  [
    "--headless",
    "--disable-background-networking",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--remote-debugging-pipe",
    "--user-data-dir=" + mkdtempSync("./qa-"),
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
);
let buf = "",
  id = 0,
  sessionId;
const pending = new Map();
chrome.stdio[4].setEncoding("utf8").on("data", (data) => {
  buf += data;
  while (buf.includes("\0")) {
    const i = buf.indexOf("\0"),
      msg = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    if (pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  }
});
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const n = ++id;
    const timer = setTimeout(() => reject(Error("Timeout " + method)), 20000);
    pending.set(n, (msg) => {
      clearTimeout(timer);
      msg.error ? reject(Error(method)) : resolve(msg.result);
    });
    chrome.stdio[3].write(JSON.stringify({ method, params, id: n, sessionId }) + "\0");
  });
}
async function browser(expression) {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true });
  if (r.exceptionDetails) throw Error("Browser evaluation failed");
  return r.result.value;
}
async function until(expression) {
  for (let i = 0; i < 60; i++) {
    if (await browser(expression)) return;
    await sleep(200);
  }
  throw Error("Missing " + expression);
}
function fixture() {
  window.errors = [];
  addEventListener("error", (e) => errors.push(e.message));
  addEventListener("unhandledrejection", () => errors.push("promise"));
  const token = "fixture." + btoa(JSON.stringify({ exp: Date.now() / 1000 + 3600 })) + ".test";
  if (location.search === "?resume" && sessionStorage.restoring) {
    /* Keep the sign-out. */
  } else if (!location.search.includes("guest")) {
    localStorage.authToken = token;
    localStorage.authRole = "student";
    localStorage.authEmail = "student@example.invalid";
  } else localStorage.clear();
  if (location.search.includes("blocked"))
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("blocked", "SecurityError");
      },
    });
  window.ocr = 0;
  window.reads = 0;
  window.maxReads = 0;
  window.activeReads = 0;
  window.terms = [];
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  window.fetch = async (url, opts = {}) => {
    if (url.endsWith("/ocr/")) {
      const value = await opts.body.get("file").text();
      ocr++;
      if (value === "slow") await wait(1100);
      return Response.json({
        type: "primary",
        words: [{ text: value === "aa" ? "画像甲" : "画像乙", confidence: 90 }],
      });
    }
    if (url.includes("/term/simple/")) {
      const term = decodeURIComponent(url.split("/").pop());
      terms.push(term);
      if (term === "古い") await wait(650);
      return Response.json({
        results: [{ term, reading: term, dictionary: "fixture", wordClasses: [], senses: [] }],
      });
    }
    if (url.includes("/tokenize")) {
      const text = JSON.parse(opts.body).text;
      if (text === "古い") await wait(650);
      return Response.json({ tokens: [{ surface: text }] });
    }
    if (url.endsWith("/decks") && window.rejectOld) {
      await wait(450);
      return new Response(null, { status: 401 });
    }
    if (url.endsWith("/auth/google"))
      return Response.json({ role: "student", token, email: "student@example.invalid" });
    return Response.json({
      history: [],
      decks: [],
      words: [],
      teacher: null,
      tags: [],
      tokens: [],
      results: [],
      comparisons: [],
      compositions: [],
    });
  };
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      read: async () => {
        if (window.denied) throw new DOMException("denied", "NotAllowedError");
        reads++;
        activeReads++;
        maxReads = Math.max(maxReads, activeReads);
        const blob = window.copy;
        if (window.delay) await wait(window.delay);
        activeReads--;
        return blob ? [{ types: [blob.type], getType: async () => blob }] : [];
      },
    },
  });
  window.scan = (data, type = "text/plain") => {
    window.copy = new Blob([data], { type });
    window.dispatchEvent(new Event("focus"));
  };
  window.resultTerm = () => document.querySelector(".entry")?.dataset.term;
  window.startId = Math.random();
}

let html = readFileSync(base + "index.html", "utf8");
const file = html.match(/dist\/bundle-[a-f0-9]+\.js/)[0];
const css = html.match(/styles-[a-f0-9]+\.css/)[0];
html = html
  .replace(/<link [^>]+>|<script src="https:.*?<\/script>/gs, "")
  .replace("</head>", "<style>" + readFileSync(base + css, "utf8") + "</style></head>")
  .replace(
    '<script src="' + file + '"',
    "<script>(" +
      fixture.toString() +
      ')();if(location.search==="?old")comparePages.remove()</script><script src="./trial.js"',
  );
writeFileSync("fixture.html", html);
writeFileSync("trial.js", readFileSync(base + file));
writeFileSync("failed.html", html.replace('src="./trial.js"', 'src="./missing.js"'));
const url = pathToFileURL(resolve("fixture.html")).href;
async function go(q) {
  await send("Page.navigate", { url: url + q });
  await until(
    "location.search===" +
      JSON.stringify(q) +
      ' && document.readyState==="complete" && !!window.startId',
  );
}
try {
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  sessionId = (await send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
  await send("Network.enable");
  await send("Network.setBlockedURLs", { urls: ["http://*", "https://*"] });
  await send("Page.bringToFront");
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await send("Page.navigate", { url: url + "?old" });
  await until(
    '!!window.authBarAuthed && !authBarAuthed.classList.contains("hidden") && startupNotice.hidden && !!document.getElementById("comparePages")',
  );
  assert(await browser("document.hasFocus() && !errors.length && !!localStorage.authToken"));
  await browser("tabCompare.click()");
  await until('!viewCompare.classList.contains("hidden")');
  console.log("PASS stale markup recovered with sign-in and events");
  await browser('tabSearch.click();clipboardToggle.click();scan("aa","image/png")');
  await until('resultTerm()==="画像甲"');
  await browser('scan("bb","image/png")');
  await until('resultTerm()==="画像乙"');
  await sleep(700);
  assert.equal(await browser("ocr"), 2);
  await browser('scan("同じ")');
  await until('resultTerm()==="同じ"');
  await browser('scan("aa","image/png")');
  await until('resultTerm()==="画像甲"');
  await browser('scan("同じ")');
  await until('resultTerm()==="同じ"');
  await browser('scan("古い")');
  await until('terms.at(-1)==="古い"');
  await browser('scan("新しい")');
  await until('resultTerm()==="新しい"');
  await sleep(800);
  assert(await browser('resultTerm()==="新しい" && segmentedPreview.textContent==="新しい"'));
  await browser('scan("slow","image/png")');
  await until("ocr===4");
  await browser('scan("今")');
  await until('resultTerm()==="今"');
  await sleep(1200);
  assert(await browser('resultTerm()==="今" && searchInput.value==="今"'));
  console.log(
    "PASS same-size screenshots, deduplication, text-image-text, stale results, token preview and OCR",
  );
  await browser('tabCompose.click();scan("下書き")');
  await sleep(650);
  await browser("tabSearch.click()");
  await sleep(640);
  assert(await browser('!terms.includes("下書き")'));
  await browser(
    'window.delay=720;scan("止まる");for(let i=0;i<6;i++)window.dispatchEvent(new Event("focus"));clipboardToggle.click()',
  );
  await sleep(840);
  assert(await browser('!terms.includes("止まる") && maxReads===1'));
  await browser("window.delay=0;window.denied=true;clipboardToggle.click()");
  await until("!!clipboardStatus.textContent");
  await browser(
    'const dt=new DataTransfer();dt.setData("text/plain","貼る");searchInput.dispatchEvent(new ClipboardEvent("paste",{bubbles:true,clipboardData:dt,cancelable:true}))',
  );
  await until('resultTerm()==="貼る"');
  await browser("denied=false;window.copy=null");
  await until("!clipboardStatus.textContent");
  await browser(
    'Object.defineProperty(navigator,"clipboard",{value:{readText:async()=>"文字"}});window.dispatchEvent(new Event("focus"))',
  );
  await until('resultTerm()==="文字"');
  console.log(
    "PASS editor pause, toggle off during read, single-flight reads, permission warning, paste and readText",
  );
  await browser('rejectOld=true;tabDecks.click();localStorage.authToken=localStorage.authToken+"2"');
  await sleep(750);
  assert(
    await browser(
      '!!localStorage.authToken && loginOverlay.classList.contains("hidden") && !errors.length',
    ),
  );
  console.log("PASS late 401 leaves new credentials alone");
  await go("?resume");
  await browser(
    'sessionStorage.restoring="yes";localStorage.clear();window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true}))',
  );
  await until('!!window.authBarGuest && !authBarGuest.classList.contains("hidden") && !!window.startId');
  assert(await browser("!localStorage.authToken && !errors.length"));
  console.log("PASS cached page restored after another tab signed out");
  await go("?guest");
  assert(await browser('!authBarGuest.classList.contains("hidden") && !errors.length'));
  await browser("loginBtn.click()");
  await until('!loginOverlay.classList.contains("hidden")');
  await browser("void handleGoogleCredential({credential:'test'})");
  await until('!!window.authBarAuthed && !authBarAuthed.classList.contains("hidden")');
  await go("?blocked");
  assert(await browser('!authBarGuest.classList.contains("hidden") && !errors.length'));
  await browser('clipboardToggle.click();scan("来る")');
  await until('resultTerm()==="来る"');
  await send("Page.navigate", { url: pathToFileURL(resolve("failed.html")).href });
  await until('location.pathname.endsWith("failed.html") && !startupNotice.hidden');
  console.log("PASS guest, login, blocked storage, load failure fallback");
} finally {
  const closed = once(chrome, "close");
  chrome.kill("SIGTERM");
  await closed;
  process.chdir(tmpdir());
  rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
}
