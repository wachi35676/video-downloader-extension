// The last resort: a hidden second copy of the page plays the video through,
// and what its player hands to the browser is kept and written into one MP4.
//
// It works for whatever a page can play, because nothing is fetched here: the
// site's own code does that, with its one-time addresses, its scrambling, its
// checks. The page the person is looking at is not touched. The price: the
// page loads once more, and it takes as long as the player needs to fetch it all.
//
// The page's half is src/page/capture.js. It talks through a MessagePort, so
// pieces are handed over, not copied, and never go through extension messages.

import { StreamTarget } from "mediabunny";
import { Film, ProtectedError } from "./capture/film.js";
import { plan, write } from "./capture/join.js";
import { UserError } from "./errors.js";

const HELLO = 25_000; // ms until some document of the copy must have spoken
const FOUND = 45_000; // ms until the video must have been found in it
const HOLE = 0.25; // s

/**
 * @param {object} look  see src/page/capture/look.js
 * @param {string} page  address of the tab, for a player that does not work outside its page
 * @param {object} tools
 * @param {(kind: string) => Promise<FileSystemFileHandle>} tools.newFile
 * @param {AbortSignal} tools.signal
 * @param {(p: { progress: number, writing?: boolean }) => void} tools.onProgress
 * @returns {Promise<File>}
 */
export async function capture({ look, page }, { newFile, signal, onProgress, log = () => {} }) {
  const tries = [];
  for (const url of new Set([look.url, page])) {
    if (!/^https?:/.test(url ?? "")) continue;
    // Chat apps play H.264, so the copy first says that nothing else will do.
    for (const h264Only of [true, false]) tries.push({ url, h264Only });
  }
  let last = null;
  for (const attempt of tries) {
    signal.throwIfAborted();
    // Trying other codecs only helps when the page asked for them.
    if (last && last.url === attempt.url && !last.codecs) continue;
    const store = await rawFile(await newFile("raw"));
    try {
      const { film, tracks } = await watch(attempt, { look, store, signal, onProgress, log });
      await store.close();
      const out = await newFile("mp4");
      onProgress({ progress: 1, writing: true });
      await write(film, tracks, new StreamTarget(await out.createWritable(), { chunked: true }), { signal });
      return await out.getFile();
    } catch (e) {
      log("attempt", attempt, String(e?.message ?? e), e);
      if (e instanceof ProtectedError) throw new UserError("errDrm");
      if (!(e instanceof NoVideo)) throw e;
      last = { ...attempt, codecs: e.codecs };
    } finally {
      await store.close().catch(() => {});
    }
  }
  throw new UserError("errNoTracks");
}

/** The copy did not come up with the video; another way of opening it might. */
class NoVideo extends Error {
  constructor(message, codecs = true) {
    super(message);
    this.codecs = codecs;
  }
}

/** Opens a copy and stays with it until it has handed over the whole film. */
function watch({ url, h264Only }, { look, store, signal, onProgress, log }) {
  const { promise, resolve, reject } = Promise.withResolvers();
  const copies = []; // one per document in the frame: the page, and frames inside it
  let chosen = null;

  const frame = document.createElement("iframe");
  // No windows, no dialogs, no taking over: a page that nobody sees must not be able to bother anybody.
  frame.sandbox = "allow-scripts allow-same-origin allow-forms";
  frame.name = JSON.stringify({ h264Only, origin: look.origin, cookies: look.cookies, referrer: look.referrer });
  frame.style.cssText = `position:fixed;left:0;top:0;border:0;width:${Math.max(1280, look.view.width)}px;height:${Math.max(720, look.view.height)}px`;

  const timers = [
    // Nothing is painted here. Asking for its place makes the browser work out how big it is all the same.
    setInterval(() => frame.getBoundingClientRect(), 250),
    setTimeout(() => copies.length || reject(new NoVideo("the page did not open", false)), HELLO),
    setTimeout(() => chosen || reject(new NoVideo("no such video in it")), FOUND),
  ];

  const hello = ({ data, ports: [port], source }) => {
    if (data?.type !== "vdl:copy" || !port || !isInside(source, frame.contentWindow)) return;
    const copy = { port, url: data.url, film: new Film(store), sources: new Set(), work: Promise.resolve(), asked: 0 };
    copies.push(copy);
    log("copy", data.url);
    port.onmessage = ({ data }) => heard(copy, data);
    port.postMessage({ type: "look", look });
  };

  // Everything of one copy is done strictly in turn.
  const inTurn = (copy, f) => (copy.work = copy.work.then(f).catch(reject));

  function heard(copy, m) {
    switch (m.type) {
      case "buffer":
        return inTurn(copy, () => copy.film.buffer(m.buffer, m.mime, m.source));
      case "append":
        return inTurn(copy, () => copy.film.append(m.buffer, new Uint8Array(m.bytes), m));
      case "reset":
        return inTurn(copy, () => copy.film.reset(m.buffer));
      case "appended":
        return;
      case "found":
        log("found", m);
        copy.sources.add(m.source);
        if (chosen) return;
        chosen = copy;
        for (const other of copies) if (other !== copy) other.port.postMessage({ type: "stop" });
        return;
      case "progress":
        return void (copy === chosen && onProgress({ progress: m.covered }));
      case "protected":
        return reject(new ProtectedError());
      case "covered":
        return inTurn(copy, () => covered(copy));
      case "stuck":
        return reject(new Error(`the player stopped at ${m.at} s`));
      default:
        log(m);
    }
  }

  function covered(copy) {
    const tracks = plan(copy.film, copy.sources);
    log("covered", tracks.map((t) => ({ type: t.type, codec: t.quality.codec, size: `${t.quality.width}x${t.quality.height}`, start: t.start, end: t.end, holes: t.holes, strange: t.strange, n: t.line.length })));
    if (!tracks.length) throw new NoVideo("nothing could be read");
    const holes = tracks.flatMap((t) => t.holes.filter(([a, b]) => b - a > HOLE));
    if (holes.length) log("holes", holes);
    resolve({ film: copy.film, tracks });
  }

  const abort = () => reject(signal.reason);
  signal.addEventListener("abort", abort);
  addEventListener("message", hello);
  document.body.append(frame);
  frame.src = url;

  return promise.finally(() => {
    timers.forEach(clearTimeout);
    removeEventListener("message", hello);
    signal.removeEventListener("abort", abort);
    copies.forEach((copy) => copy.port.close());
    frame.remove();
  });
}

function isInside(window, frame) {
  for (let w = window; w && w !== w.parent; w = w.parent) if (w === frame) return true;
  return false;
}

/** Pieces wait on disk, not in memory: a long film is bigger than what is free. */
async function rawFile(handle) {
  const out = await handle.createWritable();
  let size = 0;
  let last = Promise.resolve();
  let file = null;
  const close = () => (file ??= last.then(() => out.close()).then(() => handle.getFile()));
  return {
    write(bytes) {
      const at = size;
      size += bytes.byteLength;
      last = last.then(() => out.write(bytes));
      last.catch(() => {}); // told by close()
      return at;
    },
    close,
    read: async (at, length) => new Uint8Array(await (await close()).slice(at, at + length).arrayBuffer()),
  };
}
