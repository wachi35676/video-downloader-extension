// Doors into the extension, tried in Edge from the outside: can a web page talk
// to it or put its pages into a frame? And whose cookies and which list of
// downloads does a save from an InPrivate window use?
//
//   node test/security/edge-doors.mjs [folder of the extension, default: extension]
//
// Only a server on this PC is asked. The bridge is only told to say how the
// downloads stand, in a profile that has none.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { ROOT, start } from "../kit.mjs";
import { endAfter } from "./which.mjs";

const given = path.resolve(process.argv[2] ?? path.join(ROOT, "extension"));
const work = path.join(ROOT, ".test", "doors");
fs.mkdirSync(work, { recursive: true });
const clip = path.join(work, "clip.mp4");
if (!fs.existsSync(clip)) execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=s=320x180:d=2", "-f", "lavfi", "-i", "sine=d=2", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-shortest", clip]);
const film = fs.readFileSync(clip);
// The same film as a stream: that one goes through the extension's own document.
if (!fs.existsSync(path.join(work, "list.m3u8"))) execFileSync("ffmpeg", ["-v", "error", "-i", clip, "-c", "copy", "-f", "hls", "-hls_time", "1", "-hls_list_size", "0", "-hls_segment_filename", path.join(work, "part%d.ts"), path.join(work, "list.m3u8")]);

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const asked = []; // { path, cookie, from }
const server = await new Promise((done) => {
  const s = http.createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url, "http://x");
    if (pathname !== "/favicon.ico") asked.push({ path: pathname, cookie: req.headers.cookie ?? "", from: req.headers["sec-fetch-dest"] ?? "" });
    if (pathname === "/enter") res.setHeader("set-cookie", `who=${searchParams.get("who")}; SameSite=Strict; Path=/`);
    const part = /^\/(list\.m3u8|part\d+\.ts)$/.exec(pathname)?.[1];
    if (part) return res.writeHead(200, { "content-type": part.endsWith(".ts") ? "video/mp2t" : "application/vnd.apple.mpegurl" }).end(fs.readFileSync(path.join(work, part)));
    if (!pathname.endsWith(".mp4")) return res.writeHead(200, { "content-type": "text/html" }).end("<!DOCTYPE html><title>Doors</title><body>page");
    const [, a, b] = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "") ?? [];
    const from = Number(a ?? 0);
    const to = Math.min(b ? Number(b) : Infinity, film.length - 1);
    res.writeHead(a ? 206 : 200, { "content-type": "video/mp4", "accept-ranges": "bytes", "content-length": to + 1 - from, ...(a && { "content-range": `bytes ${from}-${to}/${film.length}` }) });
    res.end(film.subarray(from, to + 1));
  });
  s.listen(0, "127.0.0.1", () => done(s));
});
const base = `http://localhost:${server.address().port}`;

/** What a page can get at, tried from inside a page. */
async function tryDoors(id) {
  const root = `chrome-extension://${id}/`;
  const late = (what) => new Promise((resolve) => setTimeout(() => resolve(what), 4000));
  const out = {};
  out["a message to the bridge"] = globalThis.chrome?.runtime?.sendMessage
    ? await Promise.race([chrome.runtime.sendMessage(id, { cmd: "state", limit: 1 }).then((a) => `ANSWERED: ${Object.keys(a ?? {}).join(", ")}`, (e) => `refused: ${e.message}`), late("no answer")])
    : "impossible: the page has no chrome.runtime";
  for (const file of ["manifest.json", "popup.html", "dist/button.js", "icons/icon48.png"]) {
    out[`fetch ${file}`] = await fetch(root + file).then((r) => `READ: ${r.status}`, () => "refused");
  }
  for (const [tag, file] of [["img", "icons/icon48.png"], ["script", "dist/button.js"]]) {
    out[`<${tag}> ${file}`] = await Promise.race([new Promise((resolve) => { const el = document.createElement(tag); el.onload = () => resolve("LOADED"); el.onerror = () => resolve("refused"); el.src = root + file; document.body.append(el); }), late("nothing happened")]);
  }
  for (const file of ["popup.html", "sandbox.html", "offscreen.html"]) {
    const frame = document.createElement("iframe");
    const loaded = new Promise((resolve) => (frame.onload = resolve));
    frame.src = root + file;
    document.body.append(frame);
    await Promise.race([loaded, late()]);
    frame.id = `f-${file.split(".")[0]}`;
  }
  return out;
}

async function run(name, extension) {
  console.log(`\n=== ${name}`);
  const t = await start(`security-doors-${name}`, { extension, fresh: true });
  endAfter(6);
  try {
    const id = new URL(t.worker.url()).host;
    if (name === "as it is") {
      await t.page.goto(`${base}/`);
      for (const [what, result] of Object.entries(await t.page.evaluate(tryDoors, id))) console.log(`${what.padEnd(28)} ${result}`);
      for (const frame of t.page.frames().slice(1)) console.log(`frame: ${(await frame.evaluate(() => `${location.href} "${document.body?.innerText.slice(0, 60).replace(/\s+/g, " ")}"`).catch((e) => e.message.split("\n")[0]))}`);
      console.log(`tab opened by the page       ${await t.page.evaluate(async (url) => { const w = window.open(url); await new Promise((r) => setTimeout(r, 1500)); try { return w ? `a window at ${w.location.href}` : "refused"; } catch (e) { return `a window of another origin`; } }, `chrome-extension://${id}/popup.html`)}`);
      console.log("tabs now:", t.ctx.pages().map((p) => p.url().slice(0, 80)));
    }

    // Allow it in InPrivate, as the person would on edge://extensions.
    const settings = await t.ctx.newPage();
    await settings.goto("edge://extensions/");
    const allowed = await settings.evaluate(async (extensionId) => {
      await chrome.developerPrivate.updateExtensionConfiguration({ extensionId, incognitoAccess: true });
      await new Promise((r) => setTimeout(r, 2500));
      const { incognitoAccess } = await chrome.developerPrivate.getExtensionInfo(extensionId);
      return JSON.stringify(incognitoAccess);
    }, id).catch((e) => `failed: ${e.message.split("\n")[0]}`);
    console.log("allowed in InPrivate:", allowed);
    await t.page.goto(`${base}/enter?who=regular`);

    const workers = () => t.ctx.serviceWorkers().filter((w) => w.url().includes(id));
    const ask = (w, f, arg) => Promise.race([w.evaluate(f, arg), wait(15_000).then(() => "no answer")]).catch((e) => `failed: ${e.message.split("\n")[0]}`);
    let opener = null;
    for (const w of workers()) if ((await ask(w, () => chrome.extension.isAllowedIncognitoAccess())) === true) opener = w;
    if (!opener) return void console.log("no worker that may go there:", workers().length);
    console.log("window:", await ask(opener, async (url) => { const w = await chrome.windows.create({ incognito: true, state: "minimized", url }); return w ? `${w.state}, incognito ${w.incognito}` : "made, not shown to this worker"; }, `${base}/enter?who=private`));
    await wait(5000);

    /** The worker that sees such a tab has the page's script send it a click. */
    const click = async (kind, file, inPrivate) => {
      const name = `${inPrivate ? "secret" : "normal"} ${kind}`;
      const url = `${base}/${file}`;
      asked.length = 0;
      let sent = "nobody sees such a tab";
      for (const w of workers()) {
        const answer = await ask(w, async ([url, kind, name, inPrivate]) => {
          const [tab] = (await chrome.tabs.query({ url: "http://localhost/*" })).filter((tab) => tab.incognito === inPrivate);
          if (!tab) return null;
          const video = { src: url, sources: [], poster: null, title: name, pageTitle: `${name} page`, duration: 2, live: false, width: 320, height: 180, index: 0, count: 1, frameUrl: tab.url };
          const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, args: [video, url, kind, name], func: (video, url, kind, name) => chrome.runtime.sendMessage({ type: "save", id: crypto.randomUUID(), video, source: { id: name.replace(" ", ":"), title: name, options: [{ kind, url }] } }) });
          return `to ${chrome.extension.inIncognitoContext ? "the InPrivate worker" : "the normal worker"}, which says ${JSON.stringify(result)}`;
        }, [url, kind, name, inPrivate]);
        if (answer) sent = answer;
      }
      await wait(12_000);
      console.log(`click on "${name}": ${sent}; the server was asked with`, JSON.stringify([...new Set(asked.filter((a) => /clip|list|part/.test(a.path)).map((a) => `${a.path} ${a.cookie || "no cookie"}`))]));
    };
    for (const [kind, file] of [["file", "clip.mp4"], ["stream", "list.m3u8"]]) await click(kind, file, true);
    for (const w of workers()) {
      console.log("downloads:", await ask(w, async () => {
        const list = await chrome.downloads.search({});
        // Does it know anything of what was saved: the names, the addresses?
        const traces = (kept) => Object.entries(kept).filter(([, value]) => /secret|clip\.mp4|list\.m3u8|who=/.test(JSON.stringify(value))).map(([key]) => key);
        const documents = (await chrome.runtime.getContexts({})).map((c) => `${c.contextType.toLowerCase()}${c.incognito ? " (InPrivate)" : ""}`);
        return `${chrome.extension.inIncognitoContext ? "InPrivate" : "normal"} worker sees ${JSON.stringify(list.map((d) => ({ state: d.state, incognito: d.incognito, name: d.filename.split(/[\\/]/).at(-1) })))}, traces in its memory ${JSON.stringify(traces(await chrome.storage.session.get(null)))}, on the disk ${JSON.stringify(traces(await chrome.storage.local.get(null)))}, open: ${JSON.stringify(documents)}`;
      }));
    }
    // What do the two workers have in common all the same?
    const kinds = {};
    for (const w of workers()) kinds[(await ask(w, () => chrome.extension.inIncognitoContext)) === true ? "secret" : "normal"] = w;
    if (kinds.secret && kinds.normal) {
      // The InPrivate window is still open: does its worker leave the other one's downloads alone?
      for (const [kind, file] of [["file", "clip.mp4"], ["stream", "list.m3u8"]]) await click(kind, file, false);
      await ask(kinds.secret, () => chrome.declarativeNetRequest.updateSessionRules({ addRules: [{ id: 7, action: { type: "block" }, condition: { urlFilter: "nowhere.invalid" } }] }));
      await ask(kinds.secret, () => chrome.storage.local.set({ fromInPrivate: 1 }));
      await wait(3000);
      const names = (w) => ask(w, async () => JSON.stringify((await chrome.downloads.search({})).map((d) => `${d.filename.split(/[\\/]/).at(-1)}${d.incognito ? " (InPrivate)" : ""}`)));
      console.log("downloads: the InPrivate worker sees", await names(kinds.secret), "the normal one", await names(kinds.normal));
      console.log("header rules of the InPrivate worker, seen by the normal one:", await ask(kinds.normal, async () => JSON.stringify((await chrome.declarativeNetRequest.getSessionRules()).map((r) => r.id))));
      console.log("storage.local of the InPrivate worker, seen by the normal one:", await ask(kinds.normal, async () => JSON.stringify(Object.keys(await chrome.storage.local.get(null)))));
    }
    console.log("files:", t.files());
  } finally {
    await t.close();
    asked.length = 0;
  }
}

try {
  await run("as it is", given);
  const split = path.join(work, "split");
  fs.rmSync(split, { recursive: true, force: true });
  fs.cpSync(given, split, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(split, "manifest.json"), "utf8"));
  fs.writeFileSync(path.join(split, "manifest.json"), JSON.stringify({ ...manifest, incognito: "split" }, null, 2));
  await run("split", split);
} finally {
  server.close();
}
