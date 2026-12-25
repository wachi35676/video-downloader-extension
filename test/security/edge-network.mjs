// What Edge itself lets an extension with our rights (<all_urls>) do on behalf
// of a page: may its requests reach the person's own network, and which cookies
// go along? Uses a tiny extension of its own, so it says something about Edge
// and not about our code. No site is visited: both servers run here.
//
//   node test/security/edge-network.mjs
//
// One server plays the internet (--ip-address-space-overrides says so), the
// other one the router: it is on 127.0.0.1 and Edge knows that.

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { ROOT, start } from "../kit.mjs";

const listen = (handler) => new Promise((done) => { const s = http.createServer(handler).listen(0, "127.0.0.1", () => done(s)); });

const seen = []; // what arrived: { at, method, host, path, cookie }
const note = (at) => (req) => seen.push({ at, method: req.method, host: req.headers.host.split(":")[0], path: req.url, cookie: req.headers.cookie ?? "", referer: req.headers.referer ?? "" });

const router = await listen((req, res) => {
  note("router")(req);
  res.writeHead(200, { "content-type": "text/plain" }).end("router");
});
const R = router.address().port;
const internet = await listen((req, res) => {
  note("internet")(req);
  const { pathname, searchParams } = new URL(req.url, "http://x");
  if (pathname === "/login") res.setHeader("set-cookie", ["strict=1; SameSite=Strict; Path=/", "lax=1; SameSite=Lax; Path=/", "plain=1; Path=/"]);
  if (pathname === "/go") return res.writeHead(302, { location: searchParams.get("to") }).end();
  res.writeHead(200, { "content-type": "text/html" }).end("<!DOCTYPE html><title>internet</title>hello");
});
const I = internet.address().port;

const folder = path.join(ROOT, ".test", "tiny-extension");
fs.mkdirSync(folder, { recursive: true });
const files = {
  "manifest.json": JSON.stringify({ manifest_version: 3, name: "tiny", version: "1", permissions: ["offscreen"], host_permissions: ["<all_urls>"], background: { service_worker: "worker.js" } }),
  "ask.js": `globalThis.ask = async (url, init) => { try { const r = await fetch(url, { signal: AbortSignal.timeout(8000), cache: "no-store", ...init }); return r.type + " " + r.status + " " + new URL(r.url || "http://none").host; } catch (e) { return e.name + ": " + e.message; } };`,
  "worker.js": `importScripts("ask.js"); chrome.runtime.onMessage.addListener(() => {}); globalThis.off = async (url, init) => { if (!(await chrome.offscreen.hasDocument())) await chrome.offscreen.createDocument({ url: "off.html", reasons: ["BLOBS"], justification: "x" }); return chrome.runtime.sendMessage({ url, init }); };`,
  "off.html": `<script src="ask.js"></script><script src="off.js"></script>`,
  "off.js": `chrome.runtime.onMessage.addListener((m, s, answer) => { ask(m.url, m.init).then(answer); return true; });`,
};
for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(folder, name), text);

const t = await start("security-network", {
  extension: folder,
  fresh: true,
  args: [`--ip-address-space-overrides=127.0.0.1:${I}=public`, "--host-resolver-rules=MAP *.example 127.0.0.1"],
});
try {
  console.log("Edge", await t.page.evaluate(() => navigator.userAgent.match(/Edg\/\S+/)[0]));
  const internetAt = (host, p) => `http://${host}.example:${I}${p}`;
  const inside = `http://127.0.0.1:${R}/direct`;
  const cases = {
    "internet": internetAt("video", "/a"),
    "own network, by address": inside,
    "own network, by a public name": `http://inside.example:${R}/named`,
    "own network, by a redirect": internetAt("video", `/go?to=${encodeURIComponent(`http://127.0.0.1:${R}/redirected`)}`),
  };
  for (const [where, fn] of [["worker", "ask"], ["offscreen", "off"]])
    for (const [init, name] of [[{}, "nothing said"], [{ targetAddressSpace: "public" }, "public"], [{ targetAddressSpace: "local" }, "local"], [{ targetAddressSpace: "loopback" }, "loopback"]])
      for (const [label, url] of Object.entries(cases)) {
        if (name !== "nothing said" && name !== "public" && label !== "own network, by address") continue;
        seen.length = 0;
        const answer = await t.worker.evaluate(([fn, url, init]) => globalThis[fn](url, init), [fn, url, init]);
        console.log(`${where.padEnd(9)} | ${name.padEnd(12)} | ${label.padEnd(30)} | ${String(answer).padEnd(60)} | router heard: ${seen.filter((r) => r.at === "router").map((r) => `${r.method} ${r.path}`).join(", ") || "nothing"}`);
      }

  console.log("\n--- cookies: the person has been to other.example before");
  await t.page.goto(internetAt("other", "/login"));
  const echo = internetAt("other", "/private");
  for (const [label, url, init] of [
    ["include", echo, { credentials: "include" }],
    ["same-origin", echo, { credentials: "same-origin" }],
    ["omit", echo, { credentials: "omit" }],
    ["include, sent there by a redirect", internetAt("video", `/go?to=${encodeURIComponent(echo)}`), { credentials: "include" }],
    ["omit, sent there by a redirect", internetAt("video", `/go?to=${encodeURIComponent(echo)}`), { credentials: "omit" }],
  ]) {
    seen.length = 0;
    await t.worker.evaluate(([url, init]) => off(url, init), [url, init]);
    console.log(`${label.padEnd(36)} | ${seen.filter((r) => r.path === "/private").map((r) => r.cookie || "no cookies").join(" / ") || "not asked"}`);
  }
  // For comparison: what a page can do by itself.
  await t.page.goto(internetAt("video", "/page"));
  seen.length = 0;
  await t.page.evaluate((url) => fetch(url, { mode: "no-cors", credentials: "include" }).catch(() => {}), echo);
  console.log(`${"a page's own fetch()".padEnd(36)} | ${seen.filter((r) => r.path === "/private").map((r) => r.cookie || "no cookies").join(" / ") || "not asked"}`);
} finally {
  await t.close();
  router.close();
  internet.close();
}
