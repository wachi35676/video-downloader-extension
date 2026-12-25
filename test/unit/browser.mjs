// A stand-in for Edge, for tests of the service worker (extension/background.js).
//
// It behaves as the installed Edge was seen to behave (test/e2e/save.mjs checks
// the same things in the real one), with two differences: time only passes when
// a test says so, and the worker can be stopped at any point, also in the
// middle of a call. An event starts it again, as in Edge.
//
//   const edge = new Browser({ "https://cdn.example/a.mp4": video(5_000_000) });
//   const button = edge.button();
//   button.click({ source: { options: [...] } });
//   await edge.run(60_000);
//   edge.files, button.state

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import * as esbuild from "esbuild";
import { cookiesFor } from "../../extension/address.js";

const ID = "abcdefghijklmnopabcdefghijklmnop";
const root = path.resolve(import.meta.dirname, "../..");
// The number of the build (scripts/build.mjs) is another one for every browser here.
const number = {
  name: "number",
  setup(build) {
    build.onResolve({ filter: /dist\/build\.js$/ }, () => ({ path: "build.js", namespace: "number" }));
    build.onLoad({ filter: /./, namespace: "number" }, () => ({ contents: "export const BUILD = globalThis.BUILD;" }));
  },
};
const { outputFiles } = await esbuild.build({ entryPoints: [path.join(root, "extension/background.js")], bundle: true, format: "iife", write: false, logLevel: "error", plugins: [number] });
const manifest = JSON.parse(fs.readFileSync(path.join(root, "extension/manifest.json"), "utf8"));
const script = new vm.Script(outputFiles[0].text, { filename: "worker.js" });

// --- Servers --------------------------------------------------------------------------

const box = (type, ...parts) => {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length + 8);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, body]);
};
const u32 = (...numbers) => {
  const out = Buffer.alloc(numbers.length * 4);
  numbers.forEach((n, i) => out.writeUInt32BE(n, i * 4));
  return out;
};

/** The beginning of an MP4 with this length and these tracks. */
export function mp4({ duration = 10, sound = true, encrypted = false } = {}) {
  const track = (kind) => box("trak", box("mdia", box("hdlr", u32(0, 0), Buffer.from(kind), Buffer.alloc(12)), box("minf", box("stbl", box("stsd", u32(0, 1), box(encrypted ? "encv" : kind === "vide" ? "avc1" : "mp4a", Buffer.alloc(8)))))));
  return Buffer.concat([box("ftyp", Buffer.from("isom"), u32(512)), box("moov", box("mvhd", u32(0, 0, 0, 1000, duration * 1000)), track("vide"), ...(sound ? [track("soun")] : [])), box("mdat", Buffer.alloc(100))]);
}

/** A server's answer. `speed`: bytes per second; `stop`: bytes after which nothing more comes; `cut`: … after which the connection ends. */
export const video = (size = 1_000_000, { speed = 5_000_000, type = "video/mp4", stop, cut, delay = 100, noRanges, live, silent, lesser, ...facts } = {}) => ({ status: 200, type, body: mp4({ sound: !silent, ...facts }), size, speed, stop, cut, delay, noRanges, live, silent, lesser });
export const page = (html = "<!DOCTYPE html><h1>Please sign in</h1>", type = "text/html") => ({ status: 200, type, body: Buffer.from(html), size: html.length, speed: 1e6, delay: 100 });
export const status = (code) => ({ status: code, type: "text/html", body: Buffer.from("<h1>no</h1>"), size: 11, speed: 1e6, delay: 100 });
export const silence = { hangs: true };
export const refused = { refuses: true };
/** The same answer, after a redirect to `url`. */
export const leadsTo = (url, answer) => ({ ...answer, url });
/** What the offscreen document never gets done with: its only thread is busy from then on. */
export const sticky = { ...video(), sticks: true };
/** … and what crashes it, together with the worker: they share a process. */
export const deadly = { ...video(), crashes: true };
/** Only for requests with a Referer of this site. */
export const guarded = (site, answer) => (request) => (request.referer?.startsWith(site) ? answer : status(403));

// --- Time -------------------------------------------------------------------------------

const MANY = 6;

class Clock {
  now = Date.UTC(2026, 11, 25, 12);
  turns = MANY; // see settle()
  #timers = new Map();
  #count = 0;

  set(fn, ms = 0, { every = false, owner = null } = {}) {
    this.#timers.set(++this.#count, { fn, at: this.now + Math.max(0, ms), every: every ? Math.max(1, ms) : 0, owner });
    return this.#count;
  }
  clear(id) {
    this.#timers.delete(id);
  }
  drop(owner) {
    for (const [id, timer] of this.#timers) if (timer.owner === owner) this.#timers.delete(id);
  }
  async run(ms) {
    const end = this.now + ms;
    this.turns = MANY;
    for (;;) {
      await settle(this.turns);
      this.turns = 1;
      let next = null;
      for (const [id, timer] of this.#timers) if (timer.at <= end && (!next || timer.at < next[1].at)) next = [id, timer];
      if (!next) break;
      const [id, timer] = next;
      this.now = Math.max(this.now, timer.at);
      if (timer.every) timer.at = Math.max(timer.at, this.now - timer.every) + timer.every; // what was missed is not made up for
      else this.#timers.delete(id);
      timer.fn();
    }
    this.now = end;
  }
}
// Everything that can go on without time passing. One turn of Node's loop does
// it, except for reading a server's answer; and each turn is slow under node:test.
const settle = async (turns) => {
  for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
};

// --- Edge ---------------------------------------------------------------------------------

const INVALID_NAME = /[\p{Cc}\p{Cf}\p{Cs}\p{Noncharacter_Code_Point}"*:<>?|~]|^[\s.]|^(con|prn|aux|nul|clock\$|com\d|lpt\d)(\.|$)/iu;
const ERRORS = { 401: "SERVER_UNAUTHORIZED", 403: "SERVER_FORBIDDEN", 404: "SERVER_BAD_CONTENT" };
const copy = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const matches = (pattern, url) => new RegExp(`^${pattern.replace(/[.?+^$()|]/g, "\\$&").replace("*:", "https?:").replace("*\\.", "([^/]+\\.)?").replace(/\*/g, ".*")}$`).test(url);

export class Browser {
  clock = new Clock();
  online = true;
  storage = {};
  rules = new Map();
  downloads = new Map(); // id -> item with `file` when something is on the disk
  notifications = [];
  document = null; // the offscreen document: { jobs: Map(key -> { last, blob, timer }), stuck }
  documents = 0; // how many there were
  blobs = new Map();
  disk = new Set(); // names of the offscreen document's files
  tabs = new Map(); // documentId -> button
  requests = []; // { url, referer, by }
  problems = []; // what must never happen
  warnings = []; // what the worker writes into its console
  worker = null;
  starts = 0;
  calls = 0;
  answersLate = 0; // ms until the worker hears the id of its download
  /** (n, name, argument) => "before" | "after" | undefined: stops the worker at its n-th call. */
  stopAt = null;
  diskFull = false;
  refuses = null; // names it does not take, beside the ones Edge does not
  inPage = {}; // what functions run inside a page answer, by name (extension/in-page.js)
  code = "build 1"; // what the worker is made of …
  folder = "build 1"; // … and what lies in the extension's folder; null: nothing
  folderReads = 0;
  sticks = false; // loading the extension again brings the old code all the same
  reloads = 0;
  local = {}; // chrome.storage.local
  popupOpen = false;
  injected = []; // files put into pages: "tab/frame world files"
  badge = "";

  /** @param servers address -> answer, or a function of the request */
  constructor(servers = {}) {
    this.servers = servers;
  }

  run(ms) {
    return this.clock.run(ms);
  }

  /** Finished files by name. */
  get files() {
    return [...this.downloads.values()].filter((d) => d.state === "complete" && d.file).map((d) => d.name);
  }
  /** Everything in the download list: "name state". */
  get list() {
    return [...this.downloads.values()].map((d) => `${d.name ?? "?"} ${d.state}${d.error ? ` ${d.error}` : ""}`);
  }
  /** What must be gone when everything has ended. */
  get remains() {
    return [...[...this.rules.keys()].map((id) => `rule ${id}`), ...[...(this.document?.jobs.keys() ?? [])].map((key) => `job ${key}`), ...[...this.downloads.values()].filter((d) => d.state !== "complete").map((d) => `download ${d.id} ${d.state}`)];
  }

  // --- The worker's life ---

  start() {
    const life = { alive: true, listeners: {} };
    this.worker = life;
    this.starts++;
    const { clock } = this;
    const browser = this;
    class Time extends Date {
      constructor(...args) {
        super(...(args.length ? args : [clock.now]));
      }
      static now() {
        return clock.now;
      }
    }
    const context = {
      chrome: this.#api(life),
      fetch: (url, init) => this.#fetch(url, init, life),
      setTimeout: (fn, ms, ...args) => clock.set(() => fn(...args), ms, { owner: life }),
      setInterval: (fn, ms) => clock.set(fn, ms, { owner: life, every: true }),
      clearTimeout: (id) => clock.clear(id),
      clearInterval: (id) => clock.clear(id),
      Date: Time,
      AbortController,
      AbortSignal: {
        // Node keeps a combined signal with a listener for ever when that listener
        // holds one of its sources, and with it this whole browser.
        any(signals) {
          const controller = new AbortController();
          for (const signal of signals) {
            if (signal.aborted) controller.abort(signal.reason);
            else signal.addEventListener("abort", () => controller.abort(signal.reason), { once: true });
          }
          return controller.signal;
        },
        timeout(ms) {
          const controller = new AbortController();
          clock.set(() => controller.abort(new DOMException("too slow", "TimeoutError")), ms, { owner: life });
          return controller.signal;
        },
      },
      navigator: Object.defineProperty({ storage: { getDirectory: async () => ({ keys: async function* () { yield* [...browser.disk]; }, removeEntry: async (name) => void browser.disk.delete(name) }) } }, "onLine", { get: () => browser.online }),
      console: { log() {}, debug() {}, warn: (...parts) => browser.warnings.push(parts.join(" ")), error: (...parts) => browser.problems.push(parts.map((p) => p?.stack ?? String(p)).join(" ")) },
      BUILD: this.code,
      ...{ URL, URLSearchParams, TextEncoder, TextDecoder, Response, Headers, DOMException, performance, crypto, btoa, atob, structuredClone },
    };
    context.globalThis = context.self = context;
    script.runInContext(vm.createContext(context));
  }

  /** As Edge does it: at once, without a word, whatever it is doing. */
  kill() {
    if (!this.worker) return;
    this.worker.alive = false;
    this.clock.drop(this.worker);
    this.worker = null;
  }

  // An event starts the worker when it is not running.
  #emit(name, ...args) {
    if (!this.worker) this.start();
    return (this.worker?.listeners[name] ?? []).map((listener) => listener(...args));
  }

  /** chrome.runtime.reload(): everything of the extension ends, and is loaded from its folder. The pages and the downloads stay. */
  reload() {
    this.reloads++;
    this.kill();
    this.closeDocument();
    this.storage = {};
    this.rules.clear();
    this.popupOpen = false;
    if (!this.sticks) this.code = this.folder;
    for (const button of this.tabs.values()) button.dead = true;
    this.clock.set(() => this.#emit("installed", { reason: "update" }), 150);
  }

  /** Everything ends, and starts again: only the download list and the files are still there. */
  restart() {
    this.kill();
    this.closeDocument();
    this.storage = {};
    this.rules.clear();
    this.tabs.clear();
    for (const item of this.downloads.values()) if (item.state === "in_progress") Object.assign(item, { state: "interrupted", error: "USER_SHUTDOWN" });
    this.#emit("startup");
  }

  // --- chrome.* as the worker sees it ---

  #api(life) {
    const browser = this;
    const event = (name) => ({ addListener: (fn) => (life.listeners[name] ??= []).push(fn) });
    // A call takes effect at once and answers a moment later; a stopped worker never hears the answer.
    const calls = (area, functions) =>
      Object.fromEntries(
        Object.entries(functions).map(([name, fn]) => [
          name,
          (...args) =>
            new Promise((resolve, reject) => {
              if (!life.alive) return;
              const n = ++browser.calls;
              const when = browser.stopAt?.(n, `${area}.${name}`, args[0]);
              if (when === "before") return browser.kill();
              let result;
              try {
                result = Promise.resolve(fn(...args));
              } catch (e) {
                result = Promise.reject(e);
              }
              if (when === "after") browser.kill();
              const late = name === "download" ? browser.answersLate : 0;
              result.then(
                (value) => browser.clock.set(() => life.alive && resolve(value), 1 + late),
                (error) => browser.clock.set(() => life.alive && reject(error), 1)
              );
            }),
        ])
      );
    return {
      runtime: {
        id: ID,
        getURL: (p) => `chrome-extension://${ID}/${p}`,
        getManifest: () => copy(manifest),
        onMessage: event("message"),
        onStartup: event("startup"),
        onInstalled: event("installed"),
        ...calls("runtime", {
          getContexts: ({ contextTypes }) => [...(browser.document && contextTypes.includes("OFFSCREEN_DOCUMENT") ? [{}] : []), ...(browser.popupOpen && contextTypes.includes("POPUP") ? [{}] : [])],
          reload: () => browser.reload(),
          sendMessage: (m) => browser.#toOffscreen(copy(m)),
        }),
      },
      storage: {
        session: calls("storage", {
          get: (keys) => copy(Object.fromEntries([keys].flat().filter((k) => k in browser.storage).map((k) => [k, browser.storage[k]]))),
          set(values) {
            const all = { ...browser.storage, ...copy(values) };
            if (JSON.stringify(all).length > 10 * 1024 * 1024) throw new Error("Session storage quota bytes exceeded. Values were not stored.");
            browser.storage = all;
          },
        }),
        local: calls("local", {
          get: (key) => copy(key in browser.local ? { [key]: browser.local[key] } : {}),
          set: (values) => void Object.assign(browser.local, copy(values)),
          remove: (key) => void delete browser.local[key],
        }),
      },
      tabs: {
        TAB_ID_NONE: -1,
        onUpdated: event("tabs.updated"),
        onRemoved: event("tabs.removed"),
        ...calls("tabs", {
          get: async () => ({}),
          query: ({ url }) => [...new Map([...browser.tabs.values()].filter(({ sender }) => [url].flat().some((pattern) => matches(pattern, sender.url))).map(({ sender }) => [sender.tab.id, { ...sender.tab }])).values()],
          sendMessage(tabId, message, { documentId, frameId } = {}) {
            const frames = [...browser.tabs.values()].filter(({ sender, dead }) => !dead && sender.tab.id === tabId);
            const heard = documentId || frameId !== undefined ? [frames.find(({ sender }) => sender.documentId === documentId) ?? frames.find(({ sender }) => sender.frameId === frameId)].filter(Boolean) : frames;
            if (!heard.length) throw new Error("Could not establish connection. Receiving end does not exist.");
            return heard.map((button) => button.hear(copy(message))).find((answer) => answer !== undefined);
          },
        }),
      },
      webRequest: { onHeadersReceived: event("wr1"), onBeforeRequest: event("wr2") },
      scripting: calls("scripting", {
        async executeScript({ target: { tabId, frameIds, documentIds, allFrames }, func, args = [], files, world = "ISOLATED" }) {
          const frames = [...browser.tabs.values()].filter(({ sender }) => sender.tab.id === tabId && (frameIds ?? [sender.frameId]).includes(sender.frameId) && (documentIds ?? [sender.documentId]).includes(sender.documentId));
          const results = (answer) => frames.map((button) => ({ frameId: button.sender.frameId, documentId: button.sender.documentId, result: answer(button) }));
          if (func?.name === "whatIsHere") return results(({ dead, site, sender }) => ({ host: new URL(sender.url).hostname, button: !dead, site }));
          const answer = func && copy(await browser.inPage[func.name]?.(...copy(args)));
          // In all frames (whatIsTyped): the test says { frameId, result } for each, or nobody has typed anything.
          if (func && allFrames) return answer ?? results(() => ({ typed: false, place: [] }));
          if (func) return [{ result: answer ?? null }];
          if (!frames.length) throw new Error("No document with that id");
          return results((button) => {
            browser.injected.push(`${tabId}/${button.sender.frameId} ${world} ${files}`);
            if (world === "MAIN") button.site = true;
            if (!files.includes("dist/button.js")) return;
            if (!button.dead) browser.problems.push(`two buttons in tab ${tabId}`);
            button.dead = false;
          });
        },
      }),
      i18n: { getMessage: (key, values) => (key ? [key, ...[values ?? []].flat()].join("|") : "") },
      action: calls("action", { setBadgeText: ({ text }) => void (browser.badge = text), setBadgeBackgroundColor() {}, setTitle() {} }),
      notifications: { onClicked: event("notification"), create: (id, options) => void browser.notifications.push({ id, message: options.message }), clear() {}, getAll: async () => ({}) },
      declarativeNetRequest: calls("rules", {
        getSessionRules: () => [...browser.rules.values()],
        updateSessionRules({ removeRuleIds = [], addRules = [] }) {
          for (const id of removeRuleIds) browser.rules.delete(id);
          for (const rule of addRules) {
            if (browser.rules.has(rule.id)) throw new Error(`Rule with id ${rule.id} does not have a unique ID.`);
            browser.rules.set(rule.id, rule);
          }
        },
      }),
      offscreen: calls("offscreen", {
        createDocument() {
          if (browser.document) throw new Error("Only a single offscreen document may be created.");
          browser.document = { jobs: new Map() };
          browser.documents++;
        },
        closeDocument: () => browser.closeDocument(),
      }),
      downloads: {
        onChanged: event("downloads.changed"),
        onErased: event("downloads.erased"),
        onCreated: event("downloads.created"),
        onDeterminingFilename: event("downloads.determining"),
        show() {},
        ...calls("downloads", {
          download: (options) => browser.#download(options),
          search: (query) => browser.#search(query),
          cancel: (id) => browser.#stopDownload(id, "USER_CANCELED"),
          resume: (id) => browser.resume(id),
          erase({ id }) {
            const known = browser.downloads.delete(id);
            if (known) browser.clock.set(() => browser.#emit("downloads.erased", id), 1);
            return known ? [id] : [];
          },
          removeFile(id) {
            const item = browser.downloads.get(id);
            if (item?.state !== "complete") throw new Error("Download must be complete");
            item.file = false;
          },
        }),
      },
    };
  }

  // --- Requests ---

  // The rules of the extension change what it fetches itself, not chrome.downloads.
  #ask(address, by, cookies) {
    const url = new URL(address).href;
    const plain = url.replace(/#.*/s, "");
    let referer = null;
    if (by !== "download")
      for (const { condition, action } of this.rules.values()) {
        const tag = condition.urlFilter?.replace(/\|$/, "");
        const fits = tag ? url.endsWith(tag) : condition.requestDomains?.some((d) => new URL(url).hostname.endsWith(d));
        if (fits) referer = action.requestHeaders.find((h) => h.header === "Referer").value;
      }
    this.requests.push({ url: plain, referer, by, cookies });
    const answer = this.servers[plain];
    if (!this.online || answer === undefined) return refused;
    return typeof answer === "function" ? answer({ url: plain, referer, by, cookies, times: this.requests.filter((r) => r.url === plain).length }) : answer;
  }

  #fetch(url, { headers = {}, signal, credentials } = {}, life) {
    return new Promise((resolve, reject) => {
      if (!life.alive) return;
      if (String(url) === `chrome-extension://${ID}/dist/build.js`) {
        this.folderReads++;
        const text = `export const BUILD = "${this.folder}";\n`;
        return void this.clock.set(() => (this.folder ? resolve(new Response(text)) : reject(new TypeError("Failed to fetch"))), 2, { owner: life });
      }
      const answer = this.#ask(String(url), "look", credentials === "include");
      signal?.addEventListener("abort", () => life.alive && reject(signal.reason));
      if (answer.hangs) return;
      this.clock.set(
        () => {
          if (answer.refuses) return reject(new TypeError("Failed to fetch"));
          this.clock.turns = MANY;
          const { status: code, type, body, size } = answer;
          const at = answer.url ?? String(url).replace(/#.*/s, "");
          const reply = (...parts) => resolve(Object.defineProperty(new Response(...parts), "url", { value: at }));
          const [, from, to] = /bytes=(\d+)-(\d+)/.exec(headers.Range ?? "") ?? [];
          if (code !== 200 || from === undefined || answer.noRanges) return reply(body, { status: code, headers: { "content-type": type, "content-length": String(size) } });
          const part = body.subarray(Number(from), Number(to) + 1);
          reply(part, { status: 206, headers: { "content-type": type, "content-range": `bytes ${from}-${Number(from) + part.length - 1}/${size}` } });
        },
        answer.delay ?? 100,
        { owner: life }
      );
    });
  }

  // --- Downloads ---

  #search({ id, url, state }) {
    const items = [...this.downloads.values()].filter((d) => (id === undefined || d.id === id) && (url === undefined || d.url === url) && (state === undefined || d.state === state));
    return items.reverse().map((d) => ({ id: d.id, url: d.url, finalUrl: d.answer.url ?? d.url, state: d.state, error: d.error, paused: d.paused, canResume: d.canResume, bytesReceived: Math.floor(d.bytes), totalBytes: d.total, fileSize: d.total, filename: d.name ? `C:\\Downloads\\${d.name}` : "", danger: d.danger, mime: d.mime, startTime: new Date(d.startedAt).toISOString(), exists: !!d.file, byExtensionId: ID }));
  }

  #download({ url: given, filename }) {
    const url = new URL(given).href; // as it stands in the list
    return new Promise((resolve, reject) => {
      if (filename !== undefined && (INVALID_NAME.test(filename) || !filename || this.refuses?.test(filename))) return reject(new Error("Invalid filename"));
      const blob = this.blobs.get(url);
      if (url.startsWith("blob:") && !blob) return reject(new Error("Invalid URL"));
      const answer = blob ? { status: 200, type: "video/mp4", size: blob.size, speed: 100_000_000 } : this.#ask(url, "download", true);
      if (answer.hangs) return;
      this.clock.set(() => {
        const id = (this.lastId = (this.lastId ?? 0) + 1);
        const item = { id, url, answer, state: "in_progress", error: undefined, paused: false, canResume: false, bytes: 0, total: answer.size ?? -1, mime: answer.type ?? "", name: null, danger: "safe", startedAt: this.clock.now, file: false, ...this.nextItem };
        this.nextItem = null;
        this.downloads.set(id, item);
        resolve(id);
        if (answer.refuses || answer.status >= 400) {
          item.name = "x.htm";
          return this.clock.set(() => this.#stopDownload(id, answer.refuses ? "NETWORK_FAILED" : ERRORS[answer.status] ?? "SERVER_FAILED"), 2);
        }
        this.clock.set(() => this.#determine(item), 2);
      }, answer.delay ?? 5);
    });
  }

  // Asks the worker for the name. A worker that is stopped before it answers is not asked again.
  #determine(item) {
    const fallback = decodeURIComponent(item.url.split("/").pop().split(/[?#]/)[0]).slice(0, 60) || "download";
    const go = (suggestion) => {
      if (item.name) return void this.problems.push("suggested twice");
      if (item.state !== "in_progress") return;
      if (item.asks) return void (item.asks = () => ((item.asks = null), go(suggestion))); // where to save it?
      const wanted = suggestion?.filename ?? fallback;
      if (INVALID_NAME.test(wanted)) this.problems.push(`suggested ${wanted}`);
      const taken = new Set([...this.downloads.values()].filter((d) => d !== item && d.name && (d.file || d.state === "in_progress")).map((d) => d.name));
      let name = wanted;
      for (let i = 1; taken.has(name); i++) name = wanted.replace(/(\.\w+)?$/, ` (${i})$1`);
      item.name = name;
      this.#changed(item, { filename: { current: name } });
      this.#move(item);
    };
    if (!this.worker) this.start();
    const { worker } = this; // null: stopped at its very first call
    let waits = !worker;
    const suggest = (suggestion) => worker.alive && go(suggestion);
    for (const listener of worker?.listeners["downloads.determining"] ?? []) waits = listener({ ...this.#search({ id: item.id })[0], filename: fallback }, suggest) === true || waits;
    if (!waits) go();
    else this.clock.set(() => !item.name && typeof item.asks !== "function" && go(), 15_000);
  }

  // Bytes arrive four times a second.
  #move(item) {
    const step = () => {
      const { answer } = item;
      if (item.state !== "in_progress" || !this.downloads.has(item.id)) return;
      if (!this.online && !item.url.startsWith("blob:")) return this.#stopDownload(item.id, "NETWORK_DISCONNECTED", true);
      if (item.paused) return this.clock.set(step, 250);
      if (this.diskFull) return this.#stopDownload(item.id, "FILE_NO_SPACE");
      const limit = Math.min(item.total, answer.stop ?? Infinity, answer.cut ?? Infinity);
      item.bytes = Math.min(limit, item.bytes + answer.speed / 4);
      if (item.bytes >= item.total && ["safe", "accepted"].includes(item.danger)) {
        Object.assign(item, { state: "complete", file: true });
        return this.#changed(item, { state: { current: "complete" } });
      }
      if (answer.cut && item.bytes >= answer.cut) return this.#stopDownload(item.id, "SERVER_CONTENT_LENGTH_MISMATCH");
      this.clock.set(step, 250);
    };
    this.clock.set(step, 50);
  }

  #stopDownload(id, error, canResume = false) {
    const item = this.downloads.get(id);
    if (!item || item.state !== "in_progress") return;
    Object.assign(item, { state: "interrupted", error, canResume });
    this.#changed(item, { state: { current: "interrupted" }, error: { current: error } });
  }

  #changed(item, delta) {
    this.clock.set(() => this.#emit("downloads.changed", { id: item.id, ...delta }), 1);
  }

  // --- The person, in Edge's own download list ---

  get current() {
    return [...this.downloads.values()].findLast((d) => d.state === "in_progress");
  }
  cancel(id = this.current.id) {
    this.#stopDownload(id, "USER_CANCELED");
  }
  erase(id = this.current.id) {
    this.downloads.delete(id);
    this.clock.set(() => this.#emit("downloads.erased", id), 1);
  }
  /** Answers "Where do you want to save this?". */
  choose(item = this.current) {
    item.asks();
  }
  pause(paused = true, item = this.current) {
    item.paused = paused;
    this.#changed(item, { paused: { current: paused } });
  }
  resume(id) {
    const item = this.downloads.get(id);
    if (item?.state !== "interrupted" || !item.canResume) throw new Error("Download must be interrupted and resumable");
    Object.assign(item, { state: "in_progress", error: undefined, canResume: false, paused: false });
    this.#changed(item, { state: { current: "in_progress" } });
    this.#move(item);
  }

  // --- The offscreen document (src/offscreen) ---

  closeDocument() {
    for (const { timer, blob } of this.document?.jobs.values() ?? []) {
      this.clock.clear(timer);
      this.blobs.delete(blob);
    }
    for (const close of this.document?.unanswered ?? []) close();
    this.document = null;
  }

  #toOffscreen(m) {
    if (m.target !== "offscreen") return;
    if (!this.document) throw new Error("Could not establish connection. Receiving end does not exist.");
    if (this.document.stuck) return new Promise((_, reject) => (this.document.unanswered ??= []).push(() => reject(new Error("The message port closed before a response was received."))));
    const { jobs } = this.document;
    if (m.type === "jobs") return [...jobs.values()].map((job) => job.last);
    if (m.type === "revoke") {
      const job = jobs.get(m.key);
      if (job) this.clock.clear(job.timer);
      this.blobs.delete(job?.blob);
      return void jobs.delete(m.key);
    }
    if (m.type === "stop") {
      const job = jobs.get(m.key);
      return void (job?.live ? job.finish() : job?.fail("stopped"));
    }
    if (jobs.has(m.key)) this.problems.push(`job ${m.key} twice`);
    this.#work(m, jobs);
  }

  #work(m, jobs) {
    const job = { live: false, last: { type: "stream-progress", key: m.key, progress: 0, total: null } };
    jobs.set(m.key, job);
    const say = (message) => {
      job.last = { key: m.key, ...message };
      this.#emit("message", copy(job.last), { id: ID, url: `chrome-extension://${ID}/offscreen.html` }, () => {});
    };
    job.fail = (reason) => {
      this.clock.clear(job.timer);
      say({ type: "stream-failed", reason, error: { key: `err-${reason}`, substitutions: [] } });
    };
    job.finish = (size = 1_000_000, { silent, lesser } = {}) => {
      this.clock.clear(job.timer);
      job.blob = `blob:chrome-extension://${ID}/${m.key}-${this.blobs.size}`;
      this.blobs.set(job.blob, { size });
      say({ type: "stream-done", files: [{ url: job.blob, suffix: "", ext: m.ext ?? ".mp4", size }], ...(silent && { silent }), ...(lesser && { lesser }) });
    };
    job.say = say;
    const answers = (m.candidates ?? [m.url]).map((url) => this.#ask(url + (m.tag ?? ""), "offscreen", cookiesFor(url, m.page) === "include"));
    const bad = answers.find((a) => a.hangs || a.refuses || a.status >= 400 || a.type.startsWith("text/"));
    const [answer] = answers;
    if (answer.sticks)
      return void (job.timer = this.clock.set(() => {
        this.document.stuck = true;
        for (const { timer } of jobs.values()) this.clock.clear(timer);
      }, 300));
    if (answer.crashes)
      return void (job.timer = this.clock.set(() => {
        this.closeDocument();
        this.kill();
      }, 300));
    if (bad) return void (job.timer = this.clock.set(() => job.fail(bad.hangs || bad.refuses ? "network" : bad.status >= 400 ? "refused" : "other"), bad.hangs ? 60_000 : 200));
    if (answer.silent && !m.silent) return void (job.timer = this.clock.set(() => job.fail("silent"), 300));
    if (answer.live) {
      job.live = true;
      say({ type: "stream-live" });
    }
    let bytes = 0;
    const step = () => {
      bytes += answer.speed / 4;
      if (!answer.live && bytes >= answer.size) return job.finish(answer.size, answer);
      say({ type: "stream-progress", live: job.live, progress: job.live ? 0 : bytes / answer.size, bytes, total: job.live ? null : answer.size, seconds: 1 });
    };
    job.timer = this.clock.set(step, 250, { every: true });
  }

  // --- A page with a button -----------------------------------------------------------------

  /** A tab (one frame) whose button behaves as src/button does. */
  button({ tabId = 7, frameId = 0, url = "https://www.site.example/post/1", documentId = `doc-${tabId}${frameId ? `-${frameId}` : ""}`, visible = true, dead = false } = {}) {
    const browser = this;
    const sender = { id: ID, tab: { id: tabId, url }, frameId, documentId, url, origin: new URL(url).origin };
    const button = {
      sender,
      visible,
      asleep: false, // Edge has put the tab to sleep: nothing runs in it, and messages wait …
      waiting: [],
      wake() {
        this.asleep = false;
        for (const deliver of this.waiting.splice(0)) deliver();
      },
      dead, // there is none, or the extension was loaded again and it reaches nobody any more
      site: !dead, // the site's own script, which goes on without an extension
      near: false, // it is up, or a click is still with the site's own script
      states: [], // every state, once
      messages: [],
      clicks: 0,
      get state() {
        return this.last?.state;
      },
      get last() {
        return this.messages.at(-1);
      },
      /** The last word about one click. */
      about(id) {
        return this.messages.findLast((m) => m.id === id);
      },
      hear(m) {
        if (this.asleep) return new Promise((resolve) => this.waiting.push(() => resolve(this.hear(m))));
        if (m.type === "save-near") return this.near || undefined;
        this.messages.push({ ...m, at: browser.clock.now });
        const word = m.live ? "live" : m.paused ? "paused" : m.state;
        if (this.states.at(-1) !== word) this.states.push(word);
        return this.visible;
      },
      ask: (message) =>
        new Promise((resolve, reject) => {
          if (button.dead) return reject(new Error("Extension context invalidated."));
          if (!browser.worker) browser.start();
          const life = browser.worker;
          const waits = life.listeners.message.map((listener) => listener(copy(message), sender, (answer) => resolve(copy(answer))));
          if (!waits.includes(true)) resolve(undefined);
          const check = () => (life.alive ? browser.clock.set(check, 200) : reject(new Error("The message port closed before a response was received.")));
          browser.clock.set(check, 200);
        }),
      /** Sends the click, up to three times, and asks when it hears nothing for long. */
      click({ id = `click-${documentId}-${++this.clicks}`, video = {}, ...rest } = {}) {
        const message = { type: "save", id, video: { src: "blob:https://www.site.example/1", duration: 10, title: "", pageTitle: "A page", ...video }, ...rest };
        this.messages.push({ state: "preparing", id, at: browser.clock.now });
        const send = (tries) =>
          this.ask(message).then(
            (answer) => (this.answer = answer),
            () => (tries ? browser.clock.set(() => send(tries - 1), 1000) : this.hear({ state: "failed", reason: "no answer", id }))
          );
        send(2);
        let asked = 0;
        const watch = () => {
          if (this.asleep) return browser.clock.set(watch, 1000);
          const { state, at } = this.about(id);
          if (!["preparing", "downloading", "recording"].includes(state)) return;
          if (browser.clock.now - Math.max(at, asked) >= 10_000) {
            asked = browser.clock.now;
            this.ask({ type: "save-check", id }).then((m) => m && this.hear({ ...m, id }), () => {});
          }
          browser.clock.set(watch, 1000);
        };
        browser.clock.set(watch, 1000);
        return id;
      },
      close: () => browser.tabs.delete(documentId),
    };
    this.tabs.set(documentId, button);
    return button;
  }

  /** The toolbar popup asks for one of its entries. */
  popup(job) {
    if (!this.worker) this.start();
    return new Promise((resolve) => {
      for (const listener of this.worker.listeners.message) listener({ type: "enqueue-one", job }, { id: ID, url: `chrome-extension://${ID}/popup.html` }, (answer) => resolve(copy(answer)));
    });
  }
  popupStop(key) {
    this.#emit("message", { type: "stop-live", key }, { id: ID, url: `chrome-extension://${ID}/popup.html` }, () => {});
  }
}
