// One option of a save -> one finished download.
//
//   file     The first bytes are looked at (look.js). A video: the browser
//            downloads it itself. Refused: looked at once more with the page's
//            Referer, which chrome.downloads cannot send; so then the offscreen
//            document fetches the file.
//   page     Only the page itself can load it, and hands over what it read.
//   others   The offscreen document makes one file.
//
// What the offscreen document or the page has ready goes to the browser as a
// blob, and is an ordinary download from there on.
//
// Every step is written into save.now before it is taken, and is not taken
// again when it is there already: that is how a save goes on after Edge has
// stopped the worker.
//
//   option   what is tried (a "file" that turns out to be a manifest becomes a "stream")
//   n        number of its requests' tag and header rule (rules.js)
//   via      "browser", "offscreen" or "page"
//   size, ext             of a file that was looked at
//   job                   the offscreen document's; given: it has been told
//   file                  what it, or the page, made: { url, ext, size, silent, lesser }
//   asked, name, downloadId   the browser's download
//   named    … and it was told the name (save.js)
//   wrong    … is something else than what was looked at

import { fetchFor, isWeb, mayAsk } from "./address.js";
import { download, drop, findDownload, isMisnamed, listed, watch } from "./downloads.js";
import { Cancelled, Failure } from "./failure.js";
import { doJob, Lost } from "./jobs.js";
import { look, LookError } from "./look.js";
import { plainName, sanitize } from "./names.js";
import { dropRule, referrerFor, setRule, tagOf } from "./rules.js";
import { readInPage } from "./seen.js";
import { all, keep, running, titleOf } from "./store.js";

// How many at once. Nobody clicks faster than ten downloads; the offscreen
// document shares its connections and one thread between its jobs.
const PLACES = { browser: 10, offscreen: 5 };
const lines = { browser: line(PLACES.browser), offscreen: line(PLACES.offscreen) };

// Milliseconds. A service worker may wait 30 s for an answer, not longer.
const ANSWER = { more: 12_000, last: 25_000 }; // is there another option after this one?
const EXTRA = 5_000; // to find out more when the beginning was good
const PATIENCE = { more: 30_000, last: 90_000 }; // without a single byte

/**
 * @param save  see save.js
 * @param {object} tools
 * @param {(show: object) => void} tools.hear   state, progress, paused, live, asking
 * @param {AbortSignal} tools.signal            the person stopped it
 * @param {boolean} tools.again                 it was begun before the worker was stopped
 */
export async function attempt(save, tools) {
  const { now } = save;
  if (now.option.kind === "page") now.via = "page";
  if (now.option.kind === "file" && !now.via) await choose(save, tools);
  now.via ??= "offscreen";
  if (now.via === "page") await readFile(save, tools);
  if (now.via === "offscreen") return makeFile(save, tools);
  try {
    return await saveFile(save, tools);
  } catch (e) {
    // The look got an answer and the browser's own request did not: it has
    // other headers. The offscreen document asks the way the look did.
    if (now.via !== "browser" || !isWeb(now.option.url) || !["refused", "gone", "notVideo"].includes(e.reason)) throw e;
    const { downloadId } = now;
    save.trash.push(downloadId);
    Object.assign(now, { via: "offscreen", asked: null, downloadId: null, named: false, wrong: false });
    await keep(); // before it is taken back: that looks as if the person had cancelled it
    await drop(downloadId);
    return makeFile(save, tools);
  }
}

// Whose request it is (address.js). What a player has loaded itself, the
// browser let it load, wherever that is.
const askerOf = ({ now: { option }, documentUrl }) => (option.own ? option.url : documentUrl);

// --- Looking ------------------------------------------------------------------------

async function choose(save, { signal }) {
  const { now } = save;
  const { option } = now;
  // Data the page holds itself. It has no server to ask.
  if (!isWeb(option.url)) return void Object.assign(now, { via: "browser", size: option.size ?? null, ext: option.ext });

  const referrer = referrerFor(option.url, save.documentUrl ?? save.pageUrl);
  const leave = await take("browser", save, signal);
  try {
    let found;
    let guarded = !!(option.referrer && referrer);
    try {
      found = await lookAt(save, guarded && referrer, signal);
    } catch (e) {
      if (guarded || !referrer || !["refused", "gone", "notVideo"].includes(e.reason)) throw e;
      guarded = true;
      found = await lookAt(save, referrer, signal);
    }
    if (found.kind === "stream") return void Object.assign(now, { option: { ...option, kind: "stream" }, via: "offscreen" });
    compare(found, save);
    Object.assign(now, { via: guarded ? "offscreen" : "browser", size: found.size, ext: found.ext });
  } finally {
    leave();
  }
}

async function lookAt(save, referrer, signal) {
  const { n, option } = save.now;
  let extraTime = null;
  const get = (headers, extra) => {
    const time = extra ? (extraTime ??= AbortSignal.timeout(EXTRA)) : AbortSignal.timeout(save.options.length ? ANSWER.more : ANSWER.last);
    return fetchFor(askerOf(save), option.url, { headers, cache: "no-store", signal: AbortSignal.any([signal, time]) }, referrer ? tagOf(n) : "");
  };
  if (referrer) await setRule(n, referrer);
  try {
    const found = await look(get, option.url);
    signal.throwIfAborted();
    return found;
  } catch (e) {
    if (signal.aborted) throw new Cancelled();
    if (e.final) throw new Failure("refused", e.message);
    if (e instanceof LookError) throw new Failure(e.reason === "empty" ? "notVideo" : e.reason, e.message);
    throw new Failure(navigator.onLine ? "network" : "offline", e.message);
  } finally {
    if (referrer) await dropRule(n);
  }
}

// Is it what was wanted?
function compare(found, { now: { option }, duration }) {
  if (found.protected) throw new Failure("protected");
  if (anotherLength(found.duration, option.duration ?? duration)) throw new Failure("wrong", `${found.duration} s long`);
  if (found.sound === false && !option.silent) throw new Failure("silent");
}

/** Players and files round differently; another video differs by more. */
export const anotherLength = (found, wanted) => found > 0 && wanted > 0 && Math.abs(found - wanted) > Math.max(2, wanted * 0.02);

// --- The offscreen document -----------------------------------------------------------

// A recording takes as long as the film, and mostly waits: it needs no place.
const isRecording = ({ now }) => now?.option.kind === "capture";

async function makeFile(save, tools) {
  if (!save.losses || isRecording(save)) {
    await fetchFile(save, tools);
    return saveFile(save, tools);
  }
  // It was there when the document was lost. Now it gets every place, until its
  // file has been copied: if it was to blame, it takes nothing down with it this
  // time, and if it was not, nothing else does.
  const leave = await take("offscreen", save, tools.signal, PLACES.offscreen);
  try {
    if (!save.now.file && running().some((other) => other !== save && isRecording(other))) throw new Failure("other", "not beside a recording");
    await fetchFile(save, tools, true);
    return await saveFile(save, tools);
  } finally {
    leave();
  }
}

async function fetchFile(save, { hear, signal, again }, placed = isRecording(save)) {
  const { now } = save;
  if (now.file) return;
  const { n, option } = now;
  const leave = placed ? () => {} : await take("offscreen", save, signal);
  try {
    const before = { again: again && !!now.job, was: !!now.given };
    now.job = `${save.key}.${n}`;
    signal.throwIfAborted(); // or its rule would stay
    await setHeaders(save);
    await keep();
    signal.throwIfAborted();
    const job = {
      type: option.kind,
      key: now.job,
      url: option.url.replace(/#.*/s, ""),
      tag: tagOf(n),
      init: { cache: "no-store" },
      ext: now.ext,
      duration: option.duration ?? save.duration ?? undefined,
      ...pick(option, "candidates", "exact", "silent", "texts", "liveFrom", "quality", "plain", "look", "quick"),
      ...pick(save, "tabId", "frameId"),
      page: askerOf(save) ?? "",
    };
    const given = () => {
      now.given = true;
      keep();
    };
    now.file = await doJob(job, (m) => (heard(m, hear), m.type === "stream-live" && leave()), { ...before, given });
    await keep();
  } catch (e) {
    if (e instanceof Lost) throw new Failure("lost");
    if (e.reason === "stopped") throw new Cancelled();
    throw e;
  } finally {
    leave();
  }
}

const pick = (from, ...names) => Object.fromEntries(names.filter((name) => from[name] != null).map((name) => [name, from[name]]));

function heard(m, hear) {
  if (m.type === "stream-live") hear({ state: "recording", live: true, progress: null });
  else if (m.type === "stream-progress") hear({ state: m.live || m.recording ? "recording" : "downloading", live: !!m.live, progress: m.live || (m.total === null && !m.progress) ? null : m.progress, ...pick(m, "path", "waiting") });
}

// The page's Referer. A stream's player is a script, and its requests have an Origin too.
async function setHeaders(save) {
  const { n, option } = save.now;
  // #if youtube
  // Asked the way YouTube's own page asks, also for a player embedded elsewhere.
  // A library makes these requests, so they do not carry the tag.
  if (option.kind === "youtube") return setRule(n, "https://www.youtube.com/", { origin: true, domains: ["youtube.com", "googlevideo.com"] });
  // #endif
  const referrer = option.kind === "capture" ? null : referrerFor(option.url, save.documentUrl ?? save.pageUrl);
  if (referrer) await setRule(n, referrer, { origin: option.kind !== "file" });
}

// --- The page ----------------------------------------------------------------------------

async function readFile(save, { hear, signal }) {
  const { now } = save;
  if (now.file) return;
  const leave = await take("offscreen", save, signal);
  try {
    const onProgress = (progress) => {
      signal.throwIfAborted(); // no more parts
      hear({ state: "downloading", progress });
    };
    now.file = await readInPage(save, now.option.url, onProgress, (found) => compare(found, save));
  } catch (e) {
    if (signal.aborted) throw new Cancelled();
    throw e instanceof Failure ? e : new Failure(e instanceof LookError ? "notVideo" : "network", e.message);
  } finally {
    leave();
  }
  await keep();
}

// --- The browser's download -------------------------------------------------------------

/** What the browser is asked to download, the way its list has it. */
export const addressOf = (now) => listed(now.file?.url ?? now.option.url);

/** Makes the download `id` this save's own, unless it has one, or that one is another save's. */
export function claim(save, id) {
  if (save.now.downloadId == null && !all().some(({ ids }) => ids?.includes(id))) {
    save.now.downloadId = id;
    (save.ids ??= []).push(id);
  }
  return save.now.downloadId === id;
}

// (When the browser asks for its name, save.js may find it first.)
const findAsked = (save) => findDownload(addressOf(save.now), save.now.asked, (ids) => save.now.downloadId != null || ids.some((id) => claim(save, id)));

/** Given up before the browser had begun what it was asked for: it begins all the same, and is taken back then. */
export async function dropLate(save) {
  if (!save.now?.asked || save.now.downloadId != null) return;
  await findAsked(save);
  await drop(save.now.downloadId);
}

async function saveFile(save, { hear, signal, again }) {
  const { now } = save;
  const url = addressOf(now);
  const leave = now.via === "browser" ? await take("browser", save, signal) : () => {};
  try {
    // Asked for, and then the worker was stopped.
    if (now.asked && now.downloadId == null) await findAsked(save);
    if (again && now.downloadId != null && !now.named && (await isMisnamed(now.downloadId, now.name))) {
      const { downloadId } = now;
      save.trash.push(downloadId);
      now.downloadId = null;
      await keep();
      await drop(downloadId);
    }
    if (now.downloadId == null) {
      signal.throwIfAborted();
      const id = await ask(save, url);
      // The first call was answered after all, very late: one of the two is enough.
      if (now.downloadId !== id) await drop(id);
      if (signal.aborted) save.trash.push(now.downloadId);
      await keep();
    }
    if (now.wrong) throw new Failure("notVideo", "the browser got something else");
    const tell = ({ progress, paused, asking }) => hear({ state: "downloading", live: false, progress, paused: paused || !!asking, asking });
    const item = await watch(now.downloadId, tell, save.options.length ? PATIENCE.more : PATIENCE.last);
    check(save, item);
    return item;
  } catch (e) {
    // It was ready, and only had to be copied: then whoever held it is gone, a
    // crashed offscreen document or a closed page.
    if (now.file && ["other", "network", "gone", "refused", "notVideo"].includes(e.reason)) throw new Failure("lost", e.message);
    throw e;
  } finally {
    leave();
  }
}

async function ask(save, url) {
  const { now } = save;
  for (const name of [sanitize(titleOf(save)), plainName(save.sourceId, save.pageUrl)]) {
    now.name = name + (now.file?.ext ?? now.ext ?? ".mp4");
    now.asked = Date.now();
    await keep();
    try {
      return await download(url, now.name, (id) => save.now === now && claim(save, id));
    } catch (e) {
      if (e instanceof Failure) throw e;
      // Whatever sanitize() let through: any name is better than no file.
      if (!/filename/i.test(e.message)) throw new Failure("other", e.message);
      console.warn("name refused", now.name);
    }
  }
  throw new Failure("disk", "no name was good enough");
}

function check(save, item) {
  const { now } = save;
  const { fileSize, bytesReceived, exists } = item;
  const size = Math.max(fileSize, bytesReceived);
  if (!nameFor(save, item)) throw new Failure("notVideo", item.mime);
  const wanted = now.file?.size ?? now.size;
  if (!size) throw new Failure("notVideo", "empty");
  if (wanted && size < wanted * 0.99) throw new Failure("network", `${size} of ${wanted} bytes`);
  if (!exists) throw new Failure("blocked", "the file is gone");
}

/** The name for a download of ours. Null: it is not what was looked at. */
export function nameFor(save, { mime, totalBytes, finalUrl }) {
  const { now } = save;
  if (now.via === "browser") {
    if (isWeb(finalUrl) && !mayAsk(finalUrl, askerOf(save))) return null;
    if (/^(text\/html|application\/(json|xml|xhtml))/.test(mime)) return null;
    if (now.size && totalBytes > 0 && Math.abs(totalBytes - now.size) > now.size * 0.01) return null;
  }
  return now.name;
}

// --- Places -------------------------------------------------------------------------------

// First come, first served, also when the first one needs more room than there is.
function line(free) {
  const waiting = [];
  const next = () => {
    while (waiting.length && waiting[0].many <= free) {
      const { many, resolve } = waiting.shift();
      free -= many;
      resolve(() => ((free += many), next()));
    }
  };
  return {
    full: (many) => waiting.length > 0 || free < many,
    take: (many, signal) =>
      new Promise((resolve, reject) => {
        const one = { many, resolve };
        waiting.push(one);
        signal.addEventListener("abort", () => {
          const at = waiting.indexOf(one);
          if (at >= 0) waiting.splice(at, 1);
          reject(new Cancelled());
          next();
        });
        next();
      }),
  };
}

async function take(kind, save, signal, many = 1) {
  const wait = lines[kind].full(many);
  if (wait) {
    save.waiting = true;
    keep();
  }
  const leave = await lines[kind].take(many, signal);
  if (wait) save.waiting = false;
  let left = false;
  return () => {
    if (!left) leave();
    left = true;
  };
}
