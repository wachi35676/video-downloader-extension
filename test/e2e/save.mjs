// The way from a click to a file, in the installed Edge: real requests, real
// downloads, and the worker stopped on purpose.
//
//   node test/e2e/save.mjs [part of a name…]
//
// The clicks come from a button of the test's own, put next to the extension's
// content script, so that each case can offer the options it needs. It speaks
// with the worker the way src/button does. The cases "the button itself: …"
// press the real one.
//
// A page of the extension (the watcher) looks at the download list, the rules
// and the storage. It does not need the worker, and only remains() wakes it.
//
// The browser gets a copy of extension/, so files may be edited meanwhile.
//
// What cannot be made here is only in test/unit/save-worker.test.mjs: a full
// disk, a file that Edge finds suspicious, and "ask where to save each file"
// (its dialog would open on somebody's screen).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { serve } from "../bench/server.mjs";
import { probe, ROOT, start } from "../kit.mjs";

const wanted = process.argv.slice(2);
const PROFILE = "save";
// The real button stays away from pages whose address says so: it would answer
// for clicks that are not its own.
const OWN = "own-button";
const extension = path.join(ROOT, ".test", "save-extension");
fs.rmSync(extension, { recursive: true, force: true });
fs.cpSync(path.join(ROOT, "extension"), extension, { recursive: true });
const manifest = JSON.parse(fs.readFileSync(path.join(extension, "manifest.json"), "utf8"));
for (const script of manifest.content_scripts) script.exclude_globs = [`*${OWN}*`];
fs.writeFileSync(path.join(extension, "manifest.json"), JSON.stringify(manifest, null, 2));
// Notifications would show on the screen of whoever uses this PC: they are only written down.
fs.writeFileSync(
  path.join(extension, "notes.js"),
  `chrome.notifications.create = async (id, { message }) => {
  const { notes = {} } = await chrome.storage.local.get("notes");
  await chrome.storage.local.set({ notes: { ...notes, [id]: message } });
  return id;
};\n`
);
const background = path.join(extension, "background.js");
fs.writeFileSync(background, `import "./notes.js";\n${fs.readFileSync(background, "utf8")}`);
// Names of the internet that lead to the bench: two sites that are not on "this PC".
const PUBLIC = "site.bench.example";
const OTHER = "files.other.example";
const ARGS = [`--host-resolver-rules=MAP *.bench.example 127.0.0.1, MAP *.other.example 127.0.0.1`];

const site = await serve();
const publicUrl = site.url.replace("127.0.0.1", PUBLIC);
const otherUrl = site.url.replace("127.0.0.1", OTHER);
let t; // the browser (kit.mjs)
let watcher; // a page of the extension

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, test, limit = 60_000) {
  for (const end = Date.now() + limit; ; await wait(60)) {
    const value = await test();
    if (value) return value;
    if (Date.now() > end) throw new Error(`waited ${limit / 1000} s for: ${what}`);
  }
}

// --- The browser ------------------------------------------------------------------------

async function open(fresh) {
  t = await start(PROFILE, { fresh, extension, args: ARGS });
  const id = new URL(t.worker.url()).host;
  watcher = await t.ctx.newPage();
  await watcher.goto(`chrome-extension://${id}/icons/icon128.png`);
  await watcher.evaluate(() => {
    globalThis.events = [];
    const note = (type, item) => events.push({ type, at: Date.now(), ...item });
    chrome.downloads.onCreated.addListener(({ id, url }) => note("created", { id, url }));
    chrome.downloads.onChanged.addListener(({ id, state, error }) => (state || error) && note("changed", { id, state: state?.current, error: error?.current }));
    chrome.downloads.onErased.addListener((id) => note("erased", { id }));
  });
}

const list = () => watcher.evaluate(async () => (await chrome.downloads.search({})).map(({ id, url, state, error, filename, bytesReceived, totalBytes, paused, exists }) => ({ id, url, state, error, name: filename.split("\\").pop(), bytesReceived, totalBytes, paused, exists })));
const events = () => watcher.evaluate(() => events);
const tabs = () => watcher.evaluate(async () => (await chrome.tabs.query({})).length);
const hasDocument = () => watcher.evaluate(async () => (await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length > 0);
const notifications = () => watcher.evaluate(async () => Object.keys((await chrome.storage.local.get("notes")).notes ?? {}));
const clearNotifications = () => watcher.evaluate(() => chrome.storage.local.remove("notes"));

/** What a finished save must not leave behind. */
const remains = () =>
  watcher.evaluate(async () => {
    const { active = {}, queue = [] } = await chrome.storage.session.get(["active", "queue"]);
    const rules = (await chrome.declarativeNetRequest.getSessionRules()).filter((r) => r.id < 2_000_000_000);
    const document = (await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length > 0;
    const jobs = document ? ((await chrome.runtime.sendMessage({ target: "offscreen", type: "jobs" })) ?? []) : [];
    const downloads = (await chrome.downloads.search({})).filter((d) => d.state !== "complete");
    return [...Object.keys(active), ...queue.map((j) => `queued ${j.title}`), ...rules.map((r) => `rule ${r.id}`), ...jobs.map((j) => `job ${j.key}`), ...downloads.map((d) => `download ${d.state} ${d.error} ${d.url}`)];
  });
const halfFiles = () => fs.readdirSync(t.downloads).filter((f) => /\.(crdownload|tmp|part)$/i.test(f));

/** The running worker's number, or null. */
async function workerId(close = false) {
  const cdp = await t.ctx.newCDPSession(watcher);
  const { targetInfos } = await cdp.send("Target.getTargets");
  const { targetId = null } = targetInfos.find((x) => x.type === "service_worker" && x.url.startsWith("chrome-extension://") && x.url.endsWith("/background.js")) ?? {};
  if (targetId && close) await cdp.send("Target.closeTarget", { targetId });
  await cdp.detach();
  return targetId;
}
/** Stops the worker as Edge does: at once, whatever it is doing. Gives its number, or null when none was running. */
const stopWorker = () => workerId(true);
/** The worker, for a look inside; started if it is not running. */
async function worker() {
  await watcher.evaluate(() => chrome.runtime.sendMessage({ type: "wake up" }).catch(() => {}));
  return until("the worker", () => t.ctx.serviceWorkers().at(-1), 10_000);
}

// --- A page with a button of our own ----------------------------------------------------------

// Runs in the extension's own world of the page. Sends a click again when it is
// not answered, and asks when it hears nothing for long (docs/on-video-button.md).
function button() {
  if (globalThis.testButton) return;
  const saves = {};
  const over = (s) => ["done", "failed", "cancelled"].includes(s.messages.at(-1)?.state);
  const hear = (id, m) => {
    saves[id].messages.push({ ...m, at: Date.now() });
    saves[id].heard = Date.now();
  };
  chrome.runtime.onMessage.addListener((m, sender, reply) => {
    if (m.type !== "save-state" || !saves[m.id]) return;
    hear(m.id, m);
    reply(globalThis.testButton.visible);
  });
  globalThis.testButton = {
    visible: true,
    saves,
    click(id, message) {
      const s = (saves[id] ??= { messages: [], heard: Date.now(), clicked: Date.now(), sent: 0 });
      const send = async (tries) => {
        s.sent++;
        const answer = await chrome.runtime.sendMessage({ type: "save", id, video: { src: "", duration: 0 }, ...message }).catch((e) => ({ error: e.message }));
        if (answer?.ok || s.messages.length) return;
        if (tries) setTimeout(send, 1000, tries - 1);
        else hear(id, { state: "failed", reason: "no answer" });
      };
      send(2);
      const watch = setInterval(async () => {
        if (over(s)) return clearInterval(watch);
        if (Date.now() - s.heard < 10_000) return;
        s.heard = Date.now();
        s.asked = (s.asked ?? 0) + 1;
        const answer = await chrome.runtime.sendMessage({ type: "save-check", id }).catch(() => null);
        if (answer) hear(id, answer);
      }, 1000);
    },
  };
}

let clicks = 0;
class Page {
  /** A page without a video, unless told otherwise. */
  static async open(url = `${site.url}/cookie/set?${OWN}`) {
    const page = await t.ctx.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded" });
    const p = new Page();
    p.page = page;
    p.tabId = await watcher.evaluate(async (url) => (await chrome.tabs.query({})).filter((tab) => tab.url === url).at(-1)?.id, page.url());
    await p.run(button);
    return p;
  }
  // As text: the extension's pages may not turn text into functions themselves.
  run(func, ...args) {
    return watcher.evaluate(`chrome.scripting.executeScript({ target: { tabId: ${this.tabId} }, func: ${func}, args: ${JSON.stringify(args)} }).then(([r]) => r.result)`);
  }
  /** Clicks; resolves to the id of the click. `options` as a site's script gives them. */
  async click(source, message = {}) {
    const id = message.id ?? `click-${++clicks}`;
    await this.run((id, message) => testButton.click(id, message), id, { source, ...message });
    return id;
  }
  messages(id) {
    return this.run((id) => testButton.saves[id]?.messages ?? [], id);
  }
  async state(id) {
    return (await this.messages(id)).at(-1) ?? {};
  }
  ask(message) {
    return this.run((message) => chrome.runtime.sendMessage(message), message);
  }
  end(id, limit = 90_000) {
    return until(`the end of ${id}`, async () => ["done", "failed", "cancelled"].includes((await this.state(id)).state) && this.state(id), limit).catch(async (e) => {
      throw new Error(`${e.message}; last heard: ${JSON.stringify(await this.state(id))}; list: ${JSON.stringify((await list()).filter((d) => d.state !== "complete"))}`);
    });
  }
  close() {
    return this.page.close();
  }
}

// --- What is checked ----------------------------------------------------------------------------

const rows = [];
let count = 0;
/** A name nothing else in the folder has. */
const title = (word) => `${word} ${++count}`;
const at = (url) => (url.startsWith("/") ? site.url + url : url);
const file = (url, more) => ({ kind: "file", url: at(url), ...more });
const video = (name, duration, ...options) => ({ id: `bench:${name}`, title: name, duration, options });

/** The file of `name`: exactly one, whole, and right. A row for the report. */
async function check(name, { seconds, from, ext = ".mp4", as = name, tries = "1 of 1" }) {
  const items = (await list()).filter((d) => d.name === as + ext);
  assert.equal(items.length, 1, `one entry "${as + ext}" in the list, not ${items.length}: ${JSON.stringify((await list()).map((d) => d.name).slice(0, 8))}`);
  assert.equal(items[0].state, "complete");
  const facts = probe(path.join(t.downloads, as + ext));
  assert.ok(facts.video && facts.audio, JSON.stringify(facts));
  assert.ok(Math.abs(facts.seconds - seconds) < 0.3, `${facts.seconds} s instead of ${seconds}`);
  rows.push([from, seconds, facts.seconds, facts.mb, `${facts.video} ${facts.audio}`, facts.name, tries]);
  return facts;
}

const created = async (since) => (await events()).filter((e) => e.type === "created" && e.at >= since);

// --- The cases -------------------------------------------------------------------------------------

const A = 8; // seconds of a.mp4
const B = 12;

const cases = {
  async "a plain file is an ordinary download"() {
    const p = await Page.open();
    const tabsBefore = await tabs();
    const name = title("Plain");
    site.hits.splice(0);
    const since = Date.now();
    const id = await p.click(video(name, A, file("/media/a.mp4")));
    const end = await p.end(id);
    assert.equal(end.state, "done");
    await check(name, { seconds: A, from: "/media/a.mp4" });
    const asked = site.hits.filter((h) => h.path === "/media/a.mp4" && h.time >= since);
    assert.deepEqual(asked.map((h) => h.range), ["bytes=0-65535", null], "one look, one download");
    assert.equal(await tabs(), tabsBefore, "no tab was opened");
    assert.equal(await hasDocument(), false, "no offscreen document was needed");
    assert.deepEqual(await notifications(), []);
    await p.close();
  },

  async "a file that needs the page's Referer, and one that needs a cookie as well"() {
    const p = await Page.open();
    const tabsBefore = await tabs();
    for (const [url, more] of [["/guarded/b.mp4"], ["/guarded/b.mp4", { referrer: "https://not-what-is-sent.example/" }], ["/cookie/b.mp4"], ["/cookie/b.mp4", { referrer: "x" }]]) {
      const name = title(more ? "Guarded, known" : "Guarded");
      site.hits.splice(0);
      const end = await p.end(await p.click(video(name, B, file(url, more))));
      assert.equal(end.state, "done", JSON.stringify(end));
      await check(name, { seconds: B, from: url + (more ? " (referrer)" : "") });
      assert.deepEqual(site.hits.filter((h) => h.path === url).map((h) => !!h.referer), more ? [true, true] : [false, true, true]);
    }
    assert.equal(await tabs(), tabsBefore, "no tab was opened");
    await p.close();
  },

  async "the look was answered, the browser's own request was not"() {
    const p = await Page.open();
    for (const area of ["only-look", "swap", "other"]) {
      const name = title(`Changed (${area})`);
      const end = await p.end(await p.click(video(name, A, file(`/${area}/a.mp4`))));
      assert.equal(end.state, "done", JSON.stringify(end));
      await check(name, { seconds: A, from: `/${area}/a.mp4` });
    }
    await p.close();
  },

  async "the next option is tried, and nothing of the bad one shows in the list"() {
    const p = await Page.open();
    const bad = { "status/403": 0, "status/404": 0, "status/410": 0, "status/429": 0, "status/500": 0, "page-instead": 0, json: 0, empty: 0, never: 0, "media/b.mp4": 1, "http://127.0.0.1:9/a.mp4": 1 };
    const since = Date.now();
    const saves = await Promise.all(
      Object.entries(bad).map(async ([area, whole]) => {
        const name = title(`Next (${area.replace(/[:/]+/g, " ")})`);
        const url = area.startsWith("http") ? area : whole ? `/${area}` : `/${area}/a.mp4`;
        return { area, name, id: await p.click(video(name, A, file(url), file(`/media/a.mp4?${encodeURIComponent(name)}`))) };
      })
    );
    let good = 0;
    for (const { area, name, id } of saves) {
      const end = await p.end(id);
      assert.equal(end.state, "done", `${area}: ${JSON.stringify(end)}`);
      good++;
      await check(name, { seconds: A, from: `${area}, then /media/a.mp4` });
    }
    assert.equal(good, saves.length);
    const urls = (await created(since)).map((e) => new URL(e.url).pathname);
    assert.deepEqual([...new Set(urls)], ["/media/a.mp4"], "the bad ones were never in the download list");
    await p.close();
  },

  async "a download that breaks off or stands still gives way to the next option"() {
    const p = await Page.open();
    const names = ["cut", "stop"].map((area) => [area, title(`Broken (${area})`)]);
    const ids = await Promise.all(names.map(([area, name]) => p.click(video(name, A, file(`/${area}/a.mp4`), file(`/media/a.mp4?${area}`)))));
    for (const [i, [area, name]] of names.entries()) {
      const end = await p.end(ids[i], 150_000);
      assert.equal(end.state, "done", `${area}: ${JSON.stringify(end)}`);
      await check(name, { seconds: A, from: `/${area}/a.mp4, then /media/a.mp4` });
    }
    assert.deepEqual(halfFiles(), []);
    await p.close();
  },

  async "when all options fail, one reason, and an empty list"() {
    const p = await Page.open();
    const since = Date.now();
    const all = [
      ["refused", ["/status/403/a.mp4", "/status/500/a.mp4"]],
      ["gone", ["/status/404/a.mp4", "/status/410/a.mp4"]],
      ["notVideo", ["/page-instead/a.mp4", "/json/a.mp4", "/empty/a.mp4"]],
      ["notFound", ["/media/b.mp4", "/media/tall.mp4"]],
      ["network", ["/status/503/a.mp4", "http://127.0.0.1:9/a.mp4"]],
    ];
    const ids = await Promise.all(all.map(([, urls]) => p.click(video(title("Failing"), A - 3, ...urls.map((u) => file(u))))));
    for (const [i, [reason]] of all.entries()) {
      const end = await p.end(ids[i]);
      assert.deepEqual([end.state, end.reason, end.text], ["failed", reason, null]);
    }
    assert.deepEqual(await created(since), []);
    assert.deepEqual(await notifications(), [], "the button said it");
    await p.close();
  },

  async "progress, and done only with the whole file"() {
    const p = await Page.open();
    const name = title("Slowly");
    const id = await p.click(video(name, A, file("/pace/300/a.mp4")));
    await until("half of it", async () => (await p.state(id)).progress > 0.5);
    assert.equal(fs.existsSync(path.join(t.downloads, `${name}.mp4`)), false);
    assert.equal((await p.end(id)).state, "done");
    const [item] = (await list()).filter((d) => d.name === `${name}.mp4`);
    assert.deepEqual([item?.state, item?.exists], ["complete", true]);
    const steps = (await p.messages(id)).filter((m) => m.state === "downloading").map((m) => m.progress);
    assert.ok(steps.length >= 5, `${steps.length} steps`);
    assert.deepEqual(steps, steps.toSorted((a, b) => a - b));
    await check(name, { seconds: A, from: "/pace/300/a.mp4" });
    await p.close();
  },

  async "cancelled and removed in the list: back to normal, no other option"() {
    const p = await Page.open();
    for (const act of ["cancel", "erase"]) {
      const name = title(`Unwanted (${act})`);
      const id = await p.click(video(name, A, file(`/pace/100/a.mp4?${act}`), file(`/media/a.mp4?${act}`)));
      const item = await until("the download", async () => (await list()).find((d) => d.url.includes(act) && d.bytesReceived > 0));
      await watcher.evaluate(([act, id]) => chrome.downloads[act](act === "erase" ? { id } : id), [act, item.id]);
      const end = await p.end(id);
      assert.equal(end.state, "cancelled", JSON.stringify(end));
      await wait(1500);
      assert.ok(!site.hits.some((h) => h.path === "/media/a.mp4" && h.time > Date.now() - 1500));
      // What the person cancelled stays in Edge's list, to be started again there.
      const entry = (await list()).filter((d) => d.url.includes(act)).map((d) => [d.state, d.error]);
      assert.deepEqual(entry, act === "cancel" ? [["interrupted", "USER_CANCELED"]] : []);
      await watcher.evaluate((id) => chrome.downloads.erase({ id }), item.id);
    }
    assert.deepEqual([await notifications(), halfFiles()], [[], []]);
    await p.close();
  },

  async "paused and resumed in the list"() {
    const p = await Page.open();
    const name = title("Paused");
    const id = await p.click(video(name, A, file("/pace/250/a.mp4?paused"), file("/media/a.mp4?paused")));
    const item = await until("the download", async () => (await list()).find((d) => d.url.endsWith("?paused") && d.bytesReceived > 0));
    await watcher.evaluate((id) => chrome.downloads.pause(id), item.id);
    await until("paused", async () => (await p.state(id)).paused);
    await wait(35_000); // longer than it would wait for a server that is silent
    assert.equal((await p.state(id)).paused, true);
    await watcher.evaluate((id) => chrome.downloads.resume(id), item.id);
    assert.equal((await p.end(id)).state, "done");
    await check(name, { seconds: A, from: "/pace/250/a.mp4, paused 35 s" });
    await p.close();
  },

  async "twelve quick clicks: all saved, none mixed up"() {
    const p = await Page.open();
    const all = Array.from({ length: 12 }, (_, i) => {
      const [name, seconds, url] = [[title("Quick a"), A, `/pace/900/a.mp4?${i}`], [title("Quick b"), B, `/guarded/b.mp4?${i}`], [title("Quick tall"), 9, `/pace/900/tall.mp4?${i}`]][i % 3];
      return { name, seconds, url };
    });
    const from = Date.now();
    const ids = await Promise.all(all.map(({ name, seconds, url }) => p.click(video(name, seconds, file(url)))));
    let most = 0;
    const ends = ids.map((id) => p.end(id));
    const watching = (async () => {
      for (let now = 0; Date.now() - from < 2000 || now; await wait(50)) most = Math.max(most, (now = (await list()).filter((d) => d.state === "in_progress").length));
    })();
    for (const end of await Promise.all(ends)) assert.equal(end.state, "done", JSON.stringify(end));
    const took = Date.now() - from;
    await watching;
    for (const { name, seconds, url } of all) await check(name, { seconds, from: url });
    console.log(`     12 saves in ${(took / 1000).toFixed(1)} s, up to ${most} downloads at once`);
    await p.close();
  },

  async "the same video: twice by accident is one file, again on purpose is (1)"() {
    const p = await Page.open();
    const q = await Page.open(`${site.url}/cookie/set?${OWN}-too`);
    const name = title("Same");
    const source = video(name, A, file("/pace/500/a.mp4?same"));
    const ids = [await p.click(source), await p.click(source)];
    ids.push(await q.click(source));
    assert.deepEqual([(await p.end(ids[0])).state, (await p.end(ids[1])).state, (await q.end(ids[2])).state], ["done", "done", "done"]);
    await check(name, { seconds: A, from: "/pace/500/a.mp4, 3 clicks" });
    assert.equal((await p.end(await p.click(source))).state, "done");
    await check(name, { seconds: A, from: "/pace/500/a.mp4, once more", as: `${name} (1)` });
    await p.close();
    await q.close();
  },

  async "two videos behind one address keep their names"() {
    const p = await Page.open();
    const names = [title("One address"), title("One address")];
    const ids = await Promise.all(names.map((name) => p.click(video(name, A, file("/pace/500/a.mp4?shared")))));
    for (const [i, name] of names.entries()) {
      assert.equal((await p.end(ids[i])).state, "done");
      await check(name, { seconds: A, from: "/pace/500/a.mp4, two at once" });
    }
    await p.close();
  },

  async "the worker is stopped at some moment: one file each"() {
    const p = await Page.open();
    const kinds = {
      plain: (n) => [A, file(`/pace/400/a.mp4?${n}`)],
      guarded: (n) => [B, file(`/guarded/b.mp4?${n}`)],
      stream: (n) => [B, { kind: "stream", url: at(`/delay/300/hls/master.m3u8?${n}`) }],
      second: (n) => [A, file(`/status/404/a.mp4?${n}`), file(`/pace/400/a.mp4?${n}-2`)],
    };
    const moments = [0, 20, 60, 120, 250, 400, 700, 1100, 1800, 2600];
    const good = Object.fromEntries(Object.keys(kinds).map((k) => [k, 0]));
    for (const ms of moments) {
      const saves = [];
      for (const [kind, make] of Object.entries(kinds)) {
        const name = title(`Stopped ${kind}`);
        const [seconds, ...options] = make(name);
        saves.push({ kind, name, seconds, id: `stop-${ms}-${kind}`, source: video(name, seconds, ...options) });
      }
      await p.run((all) => all.forEach(([id, source]) => testButton.click(id, { source })), saves.map((s) => [s.id, s.source]));
      await wait(ms);
      const stopped = await stopWorker();
      assert.ok(stopped, "there was a worker to stop");
      for (const { kind, name, seconds, id } of saves) {
        const end = await p.end(id);
        assert.equal(end.state, "done", `${kind}, stopped after ${ms} ms: ${JSON.stringify(end)}`);
        const items = (await list()).filter((d) => d.name.startsWith(name));
        assert.deepEqual(items.map((d) => [d.name, d.state]), [[`${name}.mp4`, "complete"]], `${kind}, stopped after ${ms} ms`);
        const facts = probe(path.join(t.downloads, `${name}.mp4`));
        assert.ok(facts.video && facts.audio && Math.abs(facts.seconds - seconds) < 0.3, JSON.stringify(facts));
        good[kind]++;
        if (ms === moments.at(-1)) rows.push([`${kind}, worker stopped`, seconds, facts.seconds, facts.mb, `${facts.video} ${facts.audio}`, facts.name, `${good[kind]} of ${moments.length}`]);
      }
      assert.notEqual(await workerId(), stopped, "another worker went on");
      assert.deepEqual(await remains(), [], `after ${ms} ms`);
    }
    await p.close();
  },

  async "stopped again and again while it runs"() {
    const p = await Page.open();
    const names = [title("Hunted"), title("Hunted"), title("Hunted")];
    const ids = [
      await p.click(video(names[0], A, file("/pace/150/a.mp4?hunted"))),
      await p.click(video(names[1], B, file("/guarded/b.mp4?hunted"))),
      await p.click(video(names[2], B, { kind: "stream", url: at("/delay/700/hls/master.m3u8?hunted") })),
    ];
    let stops = 0;
    for (let i = 0; i < 6; i++) {
      await wait(900);
      if (await stopWorker()) stops++;
    }
    for (const [i, name] of names.entries()) {
      const end = await p.end(ids[i]);
      assert.equal(end.state, "done", JSON.stringify(end));
      await check(name, { seconds: i ? B : A, from: `worker stopped ${stops} times` });
    }
    await p.close();
  },

  async "stopped while Edge waits for the file's name"() {
    const p = await Page.open();
    const name = title("Naming");
    // Its answer to download() comes late, so the question for the name waits for it.
    await (await worker()).evaluate(() => {
      const real = chrome.downloads.download.bind(chrome.downloads);
      chrome.downloads.download = (options) => real(options).then((id) => new Promise((r) => setTimeout(r, 1800, id)));
    });
    const id = await p.click(video(name, A, file("/media/a.mp4?naming")));
    await until("the download", async () => (await list()).some((d) => d.url.endsWith("?naming")));
    await wait(300);
    const [item] = (await list()).filter((d) => d.url.endsWith("?naming"));
    const nameless = item.name;
    assert.ok(await stopWorker());
    const end = await p.end(id);
    assert.equal(end.state, "done", JSON.stringify(end));
    console.log(`     name while waiting: "${nameless}"; in the end: ${JSON.stringify((await list()).filter((d) => d.url.endsWith("?naming")).map((d) => d.name))}`);
    await check(name, { seconds: A, from: "/media/a.mp4, stopped while naming" });
    await p.close();
  },

  async "the answer to a click is lost: sent again, one file"() {
    const p = await Page.open();
    const name = title("Lost answer");
    const source = video(name, A, file("/pace/500/a.mp4?lost"));
    await p.run((source) => {
      for (let i = 0; i < 3; i++) testButton.click("lost-answer", { source });
    }, source);
    await stopWorker();
    await p.run((source) => testButton.click("lost-answer", { source }), source);
    assert.equal((await p.end("lost-answer")).state, "done");
    await p.run((source) => testButton.click("lost-answer", { source }), source); // long after its end
    await wait(3000);
    assert.equal((await list()).filter((d) => d.name.startsWith(name)).length, 1);
    await check(name, { seconds: A, from: "/pace/500/a.mp4, one id 5 times" });
    await p.close();
  },

  async "the tab is closed, or goes on to another page: the save goes on, and says so"() {
    for (const way of ["closed", "navigated"]) {
      const p = await Page.open();
      const name = title(`Tab ${way}`);
      await clearNotifications();
      await p.click(video(name, A, file(`/pace/400/a.mp4?${way}`)));
      await until("the download", async () => (await list()).some((d) => d.url.endsWith(way) && d.bytesReceived > 0));
      await (way === "closed" ? p.close() : p.page.goto(`${site.url}/pages/two.html`));
      await until("the file", async () => (await list()).some((d) => d.name === `${name}.mp4` && d.state === "complete"));
      await until("a notification", async () => (await notifications()).some((id) => id.startsWith("saved:")), 10_000);
      await check(name, { seconds: A, from: `/pace/400/a.mp4, tab ${way}` });
      if (way !== "closed") await p.close();
    }
    await clearNotifications();
  },

  async "a failure nobody sees on the page becomes a notification"() {
    const p = await Page.open();
    for (const [visible, wantedNotes] of [[true, 0], [false, 1]]) {
      await p.run((visible) => (testButton.visible = visible), visible);
      const end = await p.end(await p.click(video(title("Unseen"), A, file("/status/404/a.mp4"))));
      assert.equal(end.reason, "gone");
      await wait(500);
      assert.equal((await notifications()).filter((id) => id.startsWith("failed:")).length, wantedNotes);
    }
    await clearNotifications();
    await p.close();
  },

  async "streams, and picture and sound apart"() {
    const p = await Page.open();
    const all = [
      [B, "/media/hls/master.m3u8", { kind: "stream", url: at("/media/hls/master.m3u8") }],
      [A, "/media/dash/index.mpd", { kind: "stream", url: at("/media/dash/index.mpd") }],
      [B, "/media/hls/master.m3u8 as a file", file("/media/hls/master.m3u8")],
    ];
    for (const [seconds, from, option] of all) {
      const name = title("Stream");
      const end = await p.end(await p.click(video(name, seconds, option)));
      assert.equal(end.state, "done", JSON.stringify(end));
      await check(name, { seconds, from });
    }
    await p.close();
  },

  async "a live stream is recorded until the button says stop, over a stop of the worker"() {
    const p = await Page.open();
    const name = title("Live");
    const id = await p.click({ title: name, options: [{ kind: "stream", url: at(`/live/save-${process.pid}/hls/v0.m3u8`) }] });
    await until("recording", async () => (await p.state(id)).state === "recording", 30_000);
    assert.equal((await p.state(id)).live, true);
    await wait(2500);
    await stopWorker();
    await wait(2500);
    assert.deepEqual(await p.ask({ type: "save-stop", id }), { ok: true });
    const end = await p.end(id);
    assert.equal(end.state, "done", JSON.stringify(end));
    const facts = probe(path.join(t.downloads, `${name}.mp4`));
    assert.ok(facts.video && facts.audio && facts.seconds > 3, JSON.stringify(facts));
    rows.push(["/live/…/v0.m3u8", "-", facts.seconds, facts.mb, `${facts.video} ${facts.audio}`, facts.name, "1 of 1"]);
    await p.close();
  },

  async "names from titles"() {
    const p = await Page.open();
    const titles = {
      "دیکھیں یہ خوب\u200cصورت منظر ❤️\u200d🩹": "دیکھیں یہ خوب صورت منظر ❤️🩹",
      "علی ظفر - جھوم (آفیشل ویڈیو)": "علی ظفر - جھوم (آفیشل ویڈیو)",
      "Family 👨\u200d👩\u200d👧 at 10:30 \"live\"": "Family 👨👩👧 at 10.30 'live'",
      CON: "_CON",
      "aux.mp4": "_aux",
      "../../Start Menu/Startup/evil.exe": null,
      "C:\\Windows\\win.ini": null,
      "ends with dots...   ": null,
      "~$tilde ~ and * ? < > |": null,
      "half an emoji \ud83d": "half an emoji",
      "\u202egnp.exe": null,
      "50% off #sale; a & b": null,
      "": "video",
      "   \u200b  ": "video",
    };
    titles[`${"Very long words that go on ".repeat(12)}`] = null;
    titles["ایک بہت لمبا عنوان ".repeat(20)] = null;
    let good = 0;
    for (const [text, expected] of Object.entries(titles)) {
      const id = await p.click({ id: `name:${++count}`, title: text, options: [file(`/media/a.mp4?name${count}`)] }, { video: { src: "", duration: 0, pageTitle: "" } });
      const end = await p.end(id);
      assert.equal(end.state, "done", `${JSON.stringify(text)}: ${JSON.stringify(end)}`);
      const [item] = (await list()).filter((d) => d.url.endsWith(`?name${count}`));
      const name = item.name.replace(/( \(\d+\))?\.mp4$/, "");
      assert.ok(item.name.endsWith(".mp4"), item.name);
      assert.ok(fs.existsSync(path.join(t.downloads, item.name)), `${item.name} is in the downloads folder itself`);
      if (expected != null) assert.equal(name, expected);
      assert.ok(!/^bench|^127\.0/.test(name), `not the reserve name: ${name}`);
      console.log(`     ${JSON.stringify(text).slice(0, 60).padEnd(62)} -> ${item.name}`);
      good++;
    }
    rows.push(["/media/a.mp4, titles", A, A, "", "", `${good} names`, `${good} of ${Object.keys(titles).length}`]);
    // What a server calls its file does not count.
    const name = title("Named by the page");
    assert.equal((await p.end(await p.click(video(name, A, file("/named/a.mp4"))))).state, "done");
    await check(name, { seconds: A, from: "/named/a.mp4 (evil.exe)" });
    await p.close();
  },

  async "a page of the internet cannot have the person's own network asked"() {
    const p = await Page.open(`${publicUrl}/cookie/set?${OWN}`);
    site.hits.splice(0);
    const port = new URL(site.url).port;
    for (const url of [`http://127.0.0.1:${port}/media/a.mp4`, `http://localhost:${port}/media/a.mp4`, `http://127.1:${port}/media/a.mp4`, `http://[::1]:${port}/media/a.mp4`, "http://192.168.1.1/a.mp4", "file:///C:/Windows/win.ini", "data:video/mp4;base64,AAAA", "javascript:alert(1)", "http://user:secret@site.bench.example/a.mp4"]) {
      const end = await p.end(await p.click(video(title("Inside"), A, { kind: "file", url }, { kind: "stream", url }, { kind: "media", candidates: [url] })));
      assert.equal(end.state, "failed", url);
    }
    assert.deepEqual(site.hits.filter((h) => h.path.startsWith("/media/")), []);
    // The same page may name what is on the internet.
    const name = title("Outside");
    assert.equal((await p.end(await p.click(video(name, A, file(`${publicUrl}/media/a.mp4`))))).state, "done");
    await check(name, { seconds: A, from: "http://site.bench.example/media/a.mp4" });
    await p.close();
  },

  async "cookies go to the page's own site alone, also behind a redirect"() {
    // The person is known on both sites.
    await (await Page.open(`${otherUrl}/cookie/set?${OWN}`)).close();
    const p = await Page.open(`${publicUrl}/cookie/set?${OWN}`);
    const asked = (path) => site.hits.filter((h) => h.path.endsWith(path)).map((h) => [h.host.split(":")[0], !!h.cookie]);

    // The page's own site: the file needs its cookie, and is saved.
    const name = title("With its cookie");
    assert.equal((await p.end(await p.click(video(name, B, file(`${publicUrl}/cookie/b.mp4`))))).state, "done");
    await check(name, { seconds: B, from: "http://site.bench.example/cookie/b.mp4" });

    // Another one: asked as a stranger would, and not a second time with cookies.
    site.hits.splice(0);
    let end = await p.end(await p.click(video(title("Elsewhere"), A, file(`${otherUrl}/cookie/a.mp4`), { kind: "stream", url: `${otherUrl}/cookie/a.mp4` })));
    assert.deepEqual([end.state, end.reason], ["failed", "refused"]);
    assert.ok(asked("/cookie/a.mp4").length >= 2);
    assert.deepEqual([...new Set(asked("/cookie/a.mp4").map(String))], [`${OTHER},false`]);

    // Its own server sends on to the other one: what counts is the answer without cookies.
    site.hits.splice(0);
    end = await p.end(await p.click(video(title("Sent on"), A, file(`${publicUrl}/to/${otherUrl}/cookie/a.mp4`))));
    assert.deepEqual([end.state, end.reason], ["failed", "refused"]);
    assert.deepEqual(asked("/cookie/a.mp4").at(-1), [OTHER, false]);
    const sent = title("Sent on, free");
    assert.equal((await p.end(await p.click(video(sent, A, file(`${publicUrl}/to/${otherUrl}/media/a.mp4`))))).state, "done");
    await check(sent, { seconds: A, from: "/to/http://files.other.example/media/a.mp4" });

    // Sent into the person's own network: whatever it finds there is not saved.
    const since = Date.now();
    end = await p.end(await p.click(video(title("Sent inside"), A, file(`${publicUrl}/to/${site.url}/media/a.mp4`), { kind: "stream", url: `${publicUrl}/to/${site.url}/media/hls/master.m3u8` })));
    assert.equal(end.state, "failed", JSON.stringify(end));
    assert.deepEqual(await created(since), []);
    await p.close();
  },

  async "offline is said at once"() {
    const p = await Page.open();
    // As near as a test can get without pulling the plug.
    await (await worker()).evaluate(() => Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false }));
    const from = Date.now();
    const end = await p.end(await p.click(video(title("Offline"), A, file("http://127.0.0.1:9/a.mp4"), file("/media/a.mp4"))));
    assert.deepEqual([end.state, end.reason], ["failed", "offline"]);
    console.log(`     after ${Date.now() - from} ms`);
    await (await worker()).evaluate(() => delete navigator.onLine);
    await p.close();
  },

  async "the toolbar popup"() {
    for (const [page, seconds] of [["guarded", B], ["hls", B], ["plain", A]]) {
      const p = await t.ctx.newPage();
      await p.goto(`${site.url}/pages/${page}.html`);
      await wait(1500);
      const tabId = await watcher.evaluate(async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url).id, p.url());
      const popup = await t.ctx.newPage();
      await popup.goto(`${new URL(watcher.url()).origin}/popup.html?tabId=${tabId}`);
      const download = popup.locator("#videos .item button").first();
      await download.waitFor({ timeout: 30_000 });
      const name = title(`From the popup (${page})`);
      await popup.locator("#videos .item input.title").first().fill(name);
      const before = (await notifications()).length;
      await download.click();
      await until("the file", async () => (await list()).some((d) => d.name === `${name}.mp4` && d.state === "complete"));
      await until("a notification", async () => (await notifications()).length > before, 10_000);
      await check(name, { seconds, from: `popup on pages/${page}.html` });
      await popup.close();
      await p.close();
    }
    await clearNotifications();
  },

  async "the button itself: pages of the bench"() {
    let good = 0;
    const pages = ["plain", "guarded", "hls", "mse", "blob", "iframe", "two", "overlay"];
    const results = [];
    for (const name of pages) {
      await t.page.bringToFront();
      await t.open(`${site.url}/pages/${name}.html`, 1800);
      const r = await t.save(undefined, { timeout: 60_000 }).catch((e) => ({ error: e.message }));
      const ok = r.state === "done" && r.file?.video && r.file.audio && Math.abs(r.file.seconds - r.player) < 0.6;
      if (ok) good++;
      results.push(`${ok ? "ok  " : "FAIL"} ${name} ${JSON.stringify(r)}`);
      if (ok) rows.push([`pages/${name}.html, real button`, r.player, r.file.seconds, r.file.mb, `${r.file.video} ${r.file.audio}`, r.file.name, `1 of 1, ${r.took} s`]);
    }
    console.log(results.map((r) => `     ${r}`).join("\n"));
    assert.equal(good, pages.length, `${good} of ${pages.length}`);
  },

  async "what the look costs"() {
    const p = await Page.open();
    const looked = [];
    const direct = [];
    // One after the other in turn, so that both meet the same PC.
    for (let i = 0; i < 10; i++) {
      const id = await p.click(video(title("Timed"), A, file(`/media/a.mp4?timed${i}`)));
      await p.end(id);
      const clicked = await p.run((id) => testButton.saves[id].clicked, id);
      looked.push((await created(0)).find((e) => e.url.endsWith(`?timed${i}`)).at - clicked);
      // The worker takes back a download it knows nothing of; its beginning is enough here.
      const asked = await (await worker()).evaluate((url) => [Date.now(), chrome.downloads.download({ url })][0], at(`/media/a.mp4?direct${i}`));
      direct.push((await until("the download", async () => (await created(0)).find((e) => e.url.endsWith(`?direct${i}`)))).at - asked);
      await wait(300);
    }
    const middle = (n) => n.toSorted((a, b) => a - b)[n.length >> 1];
    console.log(`     click to entry in the list: ${middle(looked)} ms with the look (${Math.min(...looked)}-${Math.max(...looked)}), ${middle(direct)} ms without (${Math.min(...direct)}-${Math.max(...direct)}), median of 10, local server`);
    await p.close();
  },

  async "the browser is closed in the middle, and opened again"() {
    const p = await Page.open();
    await p.click(video(title("Closing plain"), A, file("/pace/60/a.mp4?closing")));
    await p.click(video(title("Closing stream"), B, { kind: "stream", url: at("/delay/3000/hls/master.m3u8?closing") }));
    await until("the download", async () => (await list()).some((d) => d.url.endsWith("?closing") && d.bytesReceived > 0));
    await until("the offscreen document", hasDocument);
    await wait(1500);
    await t.close();
    await open(false);
    await wait(4000);
    const left = await list();
    const open_ = left.filter((d) => d.state !== "complete");
    console.log(`     left in the list: ${JSON.stringify(open_.map((d) => [d.name, d.state, d.error, new URL(d.url).protocol]))}`);
    assert.ok(open_.every((d) => d.state === "interrupted" && !d.url.startsWith("blob:")), "nothing pretends to go on");
    const disk = await watcher.evaluate(async () => {
      const names = [];
      for await (const name of (await navigator.storage.getDirectory()).keys()) names.push(name);
      return names;
    });
    assert.deepEqual(disk, []);
    const q = await Page.open();
    assert.deepEqual(await q.ask({ type: "save-check", id: "from before" }), { state: "cancelled" });
    const name = title("After the restart");
    assert.equal((await q.end(await q.click(video(name, A, file("/media/a.mp4"))))).state, "done");
    await check(name, { seconds: A, from: "/media/a.mp4, after a restart" });
    for (const { id } of open_) await watcher.evaluate(async (id) => chrome.downloads.erase({ id }), id);
    await q.close();
  },
};

// --- Running them -------------------------------------------------------------------------------------

const names = Object.keys(cases).filter((name) => !wanted.length || wanted.some((w) => name.includes(w)));
let bad = 0;
try {
  await open(true);
  for (const name of names) {
    const from = Date.now();
    try {
      await cases[name]();
      const left = await until("everything put away", async () => !(await remains()).length, 5000).then(() => [], remains);
      assert.deepEqual([left, halfFiles()], [[], []], "left behind");
      console.log(`ok   ${name} (${((Date.now() - from) / 1000).toFixed(1)} s)`);
    } catch (e) {
      bad++;
      console.log(`FAIL ${name} (${((Date.now() - from) / 1000).toFixed(1)} s)\n     ${e.message.split("\n").slice(0, 14).join("\n     ")}`);
      for (const page of t.ctx.pages()) if (page !== watcher && page !== t.page) await page.close().catch(() => {});
    }
  }
} finally {
  await t?.close();
  await site.close();
}
console.log(`\n${names.length - bad} of ${names.length} cases\n`);
const table = [["address", "expected s", "saved s", "MB", "codecs", "name", "tries"], ...rows].map((r) => r.map(String));
const widths = table[0].map((_, i) => Math.max(...table.map((r) => [...r[i]].length)));
for (const r of table) console.log(r.map((cell, i) => cell + " ".repeat(widths[i] - [...cell].length)).join("  "));
process.exitCode = bad ? 1 : 0;
