// The last resort: the video is recorded while its own page plays it.
//
// The page, or the frame the video is in, is loaded once more with a recorder
// in it (extension/capture.js, src/page/capture.js). What its player hands to
// the browser comes here piece by piece, waits on disk, and becomes one MP4
// when all of it is there. Nothing is fetched here and nothing re-encoded: the
// site's own code does what it always does, and this is its result.

import { StreamTarget } from "mediabunny";
import { join as joined } from "../page/capture/ranges.js";
import { differences, missing } from "./capture/compare.js";
import { Film, ProtectedError } from "./capture/film.js";
import { HOLE, plan, write } from "./capture/join.js";
import { UserError } from "./errors.js";

const BACK = 45_000; // ms for the page to come back
const START = 180_000; // ms for the video to start; the person may have to press play
const OTHER = 15_000; // ms to find the right one once a wrong one was seen
const ROUNDS = 3; // times to ask for what is missing, or came in another quality
const MOST = 1e7; // bytes a second of video: no real one has that much, but a page could go on for ever

// --- Recorders that call ------------------------------------------------------------

const expected = new Map(); // "tab frame" -> function(port)

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "capture") return;
  const { tab, frameId } = port.sender ?? {};
  const take = expected.get(`${tab?.id} ${frameId}`);
  if (!take) return port.disconnect(); // another frame of the page, or another tab of the site
  expected.delete(`${tab.id} ${frameId}`);
  take(patient(port));
});

/** Keeps what the recorder says until somebody listens; a port alone would lose it. */
function patient(port) {
  const early = [];
  const keep = (message) => early.push(message);
  let gone = false;
  port.onMessage.addListener(keep);
  port.onDisconnect.addListener(() => (gone = true));
  return {
    tell: (message) => gone || port.postMessage(message),
    close: () => gone || port.disconnect(),
    listen(hear, left) {
      port.onMessage.removeListener(keep);
      for (const message of early.splice(0)) hear(message);
      port.onMessage.addListener(hear);
      port.onDisconnect.addListener(left);
      if (gone) left();
    },
  };
}

const ask = (message) => chrome.runtime.sendMessage(message);

/**
 * A job of kind "capture", for perform() in jobs.js. What the button has to
 * know besides the progress is in job.state: { recording, waiting, path }.
 */
export async function recordPage(job, message) {
  let done = 0;
  job.progress = () => done;
  job.state = { recording: true };
  const file = await capture(message, {
    signal: job.net.signal,
    newFile: () => job.newFile(),
    onProgress({ progress = done, waiting = false, path }) {
      done = progress;
      Object.assign(job.state, { waiting }, path && { path });
    },
    // #if dev
    log: (...parts) => globalThis.devLog("capture", ...parts),
    // #endif
  });
  return { blob: new Blob([file], { type: "video/mp4" }), ext: ".mp4" };
}

/** Has the page loaded again, and waits for the recorder in it. */
async function loadAgain({ tabId, frameId, url }, anyCodec) {
  const key = `${tabId} ${frameId}`;
  const { promise, resolve, reject } = Promise.withResolvers();
  const late = setTimeout(() => reject(new UserError("rec_notBack")), BACK);
  expected.set(key, resolve);
  try {
    const { error } = (await ask({ type: "capture-load", tabId, frameId, url, anyCodec })) ?? {};
    if (error) throw new Error(error);
    return await promise;
  } finally {
    clearTimeout(late);
    expected.delete(key);
    ask({ type: "capture-loaded" }).catch(() => {});
  }
}

// --- One recording ------------------------------------------------------------------------

/** The site has nothing that chat apps play; it has to be asked without that wish. */
class NoSuchCodec extends Error {}

/**
 * @param {object} job
 * @param {import("../page/capture/look.js").Look} job.look  which video
 * @param {number} job.tabId
 * @param {number} job.frameId
 * @param {string} job.url    address of the document the video is in
 * @param {boolean} job.quick  jump along without sound; otherwise it plays as always
 * @param {object} tools
 * @param {(kind: string) => Promise<FileSystemFileHandle>} tools.newFile
 * @param {AbortSignal} tools.signal
 * @param {(p: { progress?: number, waiting?: "play"|"advert", path?: any[] }) => void} tools.onProgress
 *   waiting: for the person to start the video, or for an advert to end; path: it was found, and is this element (look.js)
 * @returns {Promise<File>} an MP4
 */
export async function capture(job, tools) {
  const { newFile, signal, onProgress } = tools;
  for (const anyCodec of [false, true]) {
    const store = await rawFile(await newFile("raw"), 5e8 + job.look.duration * MOST);
    try {
      onProgress({ progress: 0 });
      const { film, tracks } = await follow(await loadAgain(job, anyCodec), job, store, tools);
      const out = await newFile("mp4");
      await write(film, tracks, new StreamTarget(await out.createWritable(), { chunked: true }), { signal, onProgress: (part) => onProgress({ progress: 0.97 + part * 0.03 }) });
      return await out.getFile();
    } catch (e) {
      if (e instanceof ProtectedError) throw new UserError("errDrm");
      if (!(e instanceof NoSuchCodec) || anyCodec) throw e;
    } finally {
      await store.close().catch(() => {});
    }
  }
}

const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

/** Listens to one recorder until the film is whole; gives the video back in any case. */
function follow(port, { look, quick }, store, { signal, onProgress, log = () => {} }) {
  const { promise, resolve, reject } = Promise.withResolvers();
  const film = new Film(store);
  const held = new Map(); // buffer -> all it ever held, as the browser says
  const modes = new Map(); // buffer -> "segments" or "sequence"
  const sources = new Set(); // MediaSources that are the wanted video
  let duration = look.duration;
  let rounds = 0;
  let whole = null; // the film as it could be saved, if it only were in one quality
  let limit = setTimeout(() => reject(new UserError("rec_notStarted")), START);
  const until = (ms, key) => {
    clearTimeout(limit);
    limit = ms && setTimeout(() => reject(new UserError(key)), ms);
  };

  const { signal: over, abort } = signals(signal, reject);
  store.broken.then(reject);
  let line = Promise.resolve(); // everything strictly in turn
  const inTurn = (f) => (line = line.then(() => over.aborted || f()).catch(reject));

  let parts = []; // of a lump that is still arriving
  const hear = ({ text, more, ...m }) => {
    if (text != null) {
      parts.push(Uint8Array.fromBase64(text));
      if (more) return port.tell({ type: "got" });
      m.lump = parts;
      parts = [];
    }
    inTurn(() => heard(m)).then(() => text != null && port.tell({ type: "got" }));
  };

  async function heard(m) {
    switch (m.type) {
      case "buffer":
        return film.buffer(m.buffer, m.mime, m.source);
      case "append": {
        modes.set(m.buffer, m.mode);
        // JSON has no Infinity.
        return film.append(m.buffer, m.lump.length === 1 ? m.lump[0] : concat(m.lump), { offset: m.offset, from: m.from, to: m.to ?? Infinity });
      }
      case "appended":
        if (modes.get(m.buffer) === "sequence") film.settle(m.buffer, m.offset);
        return void held.set(m.buffer, joined([...(held.get(m.buffer) ?? []), ...m.ranges], 0.02));
      case "reset":
        return film.reset(m.buffer);
      case "protected":
        throw new ProtectedError();
      case "waiting":
        return onProgress({ waiting: m.why });
      case "nothing":
        throw new NoSuchCodec();
      case "other":
        log("another video", m.likeness);
        return until(OTHER, "rec_otherVideo");
      case "unsure":
        throw new UserError("rec_otherVideo");
      case "found":
        log("found", m);
        sources.add(m.source);
        duration = m.duration;
        onProgress({ path: m.path });
        return until(0);
      case "anew":
        log("anew", m.source);
        sources.clear();
        return void sources.add(m.source);
      case "progress":
        return onProgress({ progress: m.covered * 0.97 });
      case "failed": // the recorder itself
        throw new Error(m.text);
      case "left":
        throw new UserError("rec_left");
      case "stuck":
        if (whole) return resolve(whole); // the player does not repeat what it has given
        throw new UserError("rec_stuck", clock(m.at));
      case "covered":
        return covered();
      default:
        log(m);
    }
  }

  function covered() {
    const tracks = plan(film, sources);
    for (const { source, error } of film.troubles) if (sources.has(source)) log("cannot be read:", String(error?.stack ?? error));
    log("covered", tracks.map((t) => ({ type: t.type, codec: t.quality.codec, size: `${t.quality.width}x${t.quality.height}`, start: t.start, end: t.end, holes: t.holes, strange: t.strange })));
    if (!tracks.length) throw new UserError("errNoTracks");
    const wrong = differences(film, tracks, held);
    if (wrong.length) throw new Error(`not what the browser played: ${wrong.join("; ")}`);
    const holes = missing(tracks, duration, HOLE);
    const again = joined([...holes, ...tracks.flatMap((t) => t.strange)], 1);
    if (!holes.length) whole = { film, tracks };
    if (!again.length) return resolve(whole);
    if (rounds++ < ROUNDS) {
      log("again", again);
      return port.tell({ type: "again", ranges: again, must: holes.length > 0 });
    }
    if (!whole) throw new UserError("rec_holes");
    resolve(whole);
  }

  port.listen(hear, () => reject(new UserError("rec_left")));
  port.tell({ type: "go", look, quick });
  return promise.finally(() => {
    clearTimeout(limit);
    abort();
    port.close(); // link.js: the recorder stops, the video is given back
  });
}

function signals(signal, reject) {
  const own = new AbortController();
  const passOn = () => reject(signal.reason);
  if (signal.aborted) passOn();
  signal.addEventListener("abort", passOn);
  return {
    signal: own.signal,
    abort() {
      signal.removeEventListener("abort", passOn);
      own.abort();
    },
  };
}

function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.byteLength, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
}

/** Pieces wait on disk, not in memory: a long film is bigger than what is free. `broken`: the disk is full, or this is more than `most`. */
async function rawFile(handle, most) {
  const out = await handle.createWritable();
  const { promise: broken, resolve: fail } = Promise.withResolvers();
  let size = 0;
  let last = Promise.resolve();
  let file = null;
  const close = () => (file ??= last.then(() => out.close()).then(() => handle.getFile()));
  return {
    write(bytes) {
      const at = size;
      size += bytes.byteLength;
      if (size > most) fail(new Error("the page hands over more than its video can be"));
      else last = last.then(() => out.write(bytes));
      last.catch(fail);
      return at;
    },
    broken,
    close,
    read: async (at, length) => new Uint8Array(await (await close()).slice(at, at + length).arrayBuffer()),
  };
}
