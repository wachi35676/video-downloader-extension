// Behind a proxy (some VPN clients, ad blockers, companies) every connection
// goes to the proxy. How does that look to an extension, and can it be told
// apart from a page that leads us into the person's own network?
//
//   node test/security/edge-proxy.mjs [direct|local|both]
//
// See edge-network.mjs for the two servers. The proxy runs here, too.

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { ROOT, start } from "../kit.mjs";
import { endAfter } from "./which.mjs";

const listen = (handler) => new Promise((done) => { const s = http.createServer(handler).listen(0, "127.0.0.1", () => done(s)); });
const router = await listen((req, res) => res.writeHead(200, { "content-type": "text/plain" }).end("router"));
const internet = await listen((req, res) => {
  const { pathname, searchParams } = new URL(req.url, "http://x");
  if (pathname === "/go") return res.writeHead(302, { location: searchParams.get("to") }).end();
  res.writeHead(200, { "content-type": "text/html", "cache-control": pathname === "/kept" ? "max-age=600" : "no-store" }).end("<!DOCTYPE html><title>internet</title>hello");
});
const [R, I] = [router, internet].map((s) => s.address().port);
let through = 0;
const proxy = await listen((req, res) => {
  through++;
  const url = new URL(req.url);
  const ask = http.request({ host: "127.0.0.1", port: url.port || 80, path: url.pathname + url.search, method: req.method, headers: req.headers }, (answer) => {
    res.writeHead(answer.statusCode, answer.headers);
    answer.pipe(res);
  });
  ask.on("error", () => res.writeHead(502).end());
  req.pipe(ask);
});

const folder = path.join(ROOT, ".test", "tiny-extension-ip");
fs.mkdirSync(folder, { recursive: true });
const files = {
  "manifest.json": JSON.stringify({ manifest_version: 3, name: "tiny ip", version: "1", permissions: ["webRequest"], host_permissions: ["<all_urls>"], background: { service_worker: "worker.js" } }),
  "worker.js": `
    globalThis.heard = [];
    const note = (event) => (d) => heard.push({ event, type: d.type, tab: d.tabId >= 0, path: new URL(d.url).pathname, ip: d.ip ?? null, fromCache: d.fromCache ?? null, error: d.error ?? null });
    const filter = { urls: ["*://*/*"] };
    chrome.webRequest.onResponseStarted.addListener(note("started"), filter);
    chrome.webRequest.onBeforeRedirect.addListener(note("redirect"), filter);
    chrome.webRequest.onErrorOccurred.addListener(note("error"), filter);
    globalThis.ask = async (url, init) => { try { const r = await fetch(url, { signal: AbortSignal.timeout(8000), cache: "no-store", ...init }); return r.status + " " + new URL(r.url).pathname; } catch (e) { return e.name + ": " + e.message; } };`,
};
for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(folder, name), text);

const which = process.argv[2] ?? "both";
for (const mode of ["direct", "local"].filter((m) => which === "both" || which === m)) {
  through = 0;
  const t = await start(`security-proxy-${mode}`, {
    extension: folder,
    fresh: true,
    args: [
      `--ip-address-space-overrides=127.0.0.1:${I}=public`,
      "--host-resolver-rules=MAP *.example 127.0.0.1",
      ...(mode === "local" ? [`--proxy-server=127.0.0.1:${proxy.address().port}`, "--proxy-bypass-list=<-loopback>"] : []),
    ],
  });
  endAfter(6);
  try {
    const told = async (label, act) => {
      await t.worker.evaluate(() => void (heard.length = 0));
      const answer = await act();
      await t.wait(400);
      const heard = await t.worker.evaluate(() => heard);
      console.log(`${mode.padEnd(6)} | ${label.padEnd(44)} | ${String(answer ?? "").padEnd(28)} | ${heard.filter((h) => h.path !== "/favicon.ico").map((h) => `${h.event} ${h.type}${h.tab ? "" : " (ours)"} ${h.path} ip=${h.ip}${h.fromCache ? " cached" : ""}${h.error ? ` ${h.error}` : ""}`).join("; ")}`);
    };
    const at = (p) => `http://video.example:${I}${p}`;
    const ours = (url, init = {}) => () => t.worker.evaluate(([url, init]) => ask(url, init), [url, init]);
    await told("the person opens a page", async () => void (await t.page.goto(at("/page"))));
    await told("... and one that is kept", async () => void (await t.page.goto(at("/kept"))));
    await told("... and that one again", async () => void (await t.page.goto(at("/page2")), await t.page.goto(at("/kept"))));
    await told("the page's own fetch", () => t.page.evaluate((u) => fetch(u).then((r) => r.status), at("/fetch")));
    await told("ours, nothing said", ours(at("/a")));
    await told("ours, public", ours(at("/a"), { targetAddressSpace: "public" }));
    await told("ours, public, to the router by a name", ours(`http://inside.example:${R}/named`, { targetAddressSpace: "public" }));
    await told("ours, public, to the router by a redirect", ours(at(`/go?to=${encodeURIComponent(`http://127.0.0.1:${R}/redirected`)}`), { targetAddressSpace: "public" }));
    await told("ours, public, nobody there", ours(`http://nobody.example:9/x`, { targetAddressSpace: "public" }));
    if (mode === "local") console.log(`       through the proxy: ${through}`);
  } finally {
    await t.close();
  }
}
for (const s of [router, internet, proxy]) s.close();
