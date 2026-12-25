// One download from YouTube's media server: ask, take what comes, say what is
// there, ask again, until every file is whole. The server decides how much it
// sends at a time (10 to 20 seconds of video) and how long to wait.
//
// Only what may be an accident of the line is tried again. When the server
// says no, or falls silent about the video, that is the end: nothing here asks
// once more in some other way, and an Unplayable tells the caller not to do so
// either. A reply that makes no sense to us is a NotThisWay.

import { UserError } from "../errors.js";
import { HttpError, StalledError } from "../net.js";
import { NotThisWay, Unplayable } from "../youtube-status.js";
import { keyOf, PART, say, writeRequest } from "./request.js";
import { Parts, readNumber } from "./ump.js";

const TRIES = 3; // for a request that breaks off, or meets a fault of the server's
const STALL = 8_000; // ms without a byte: the line is dead
const FRUITLESS = 3; // replies in a row without anything new: no more will come
const REDIRECTS = 3;
const LONGEST_WAIT = 90_000; // ms in all that an advert may keep us waiting
/**
 * Without a token that it trusts the server sends about this many seconds of a
 * video (it did at 59, and no more at 62). Most Shorts are over by then. The
 * player has its real token some five seconds into the video; before that it
 * uses a stand-in.
 */
export const UNTRUSTED = 60;

/** The line broke, or the server had a fault: worth another try. `why` is for the person, if that doesn't help. */
class Broken extends Error {
  constructor(why, detail = why.message) {
    super(detail);
    this.why = why;
  }
}

export function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
}

const isMediaServer = ({ protocol, hostname, searchParams }) => protocol === "https:" && hostname.endsWith(".googlevideo.com") && searchParams.get("sabr") === "1";

/** One file that is wanted, and what is there of it. Its bytes go to `out` ({ write, close }), in order and without a gap. */
export class Track {
  started = false; // its beginning, all before the first segment, is there
  next = 1; // the segment that comes next
  haveMs = 0; // how far it can be played
  got = 0; // bytes
  last = null; // the number of its last segment
  endMs = null;

  /** `id`: { itag, lastModified, xtags }; `kind`: "video" or "audio"; `trackId`: of a sound track that has siblings; `size` in bytes, if known. */
  constructor({ id, kind, trackId, size, out }) {
    Object.assign(this, { id, kind, trackId, size, out, key: keyOf(id) });
  }

  get whole() {
    if (!this.started) return false;
    return this.got === this.size || (this.last ? this.next > this.last : !!this.endMs && this.haveMs >= this.endMs - 5);
  }
}

export class Session {
  /** What was asked and what came, a line per request, for whoever looks for a fault. */
  story = [];
  /** Has the server hinted that it will ask for proof? */
  hinted = false;
  #cookie = null;
  #contexts = new Map(); // of adverts, to be sent back: type -> bytes
  #sending = new Set(); // the types that the server wants to have back
  #status = null; // 1: fine; 2: fine for now, but proof will be asked for; 3: no
  #waitMs = 0;
  #redirected = false;
  #arrived = 0; // segments
  #patient = true; // the real token has not been waited for yet

  /**
   * `url` and `page` (readRequest() in request.js) are from a request of the
   * player's; `real`: it has the real token, or no better one will come.
   * `renew(patient)` resolves to the player's newest token, { token, real };
   * when `patient`, it waits for the real one as long as that may come.
   * `room()` resolves when there is room for more. `onBytes(n)` hears what
   * arrives; negative if it was for nothing, and 0 while there is a reason to
   * wait.
   * `stall` and `retryAfter` (ms) are shorter in tests.
   */
  constructor({ url, page, real, videoId, seconds, tracks, signal, renew = async () => null, room = async () => {}, onBytes = () => {}, stall = STALL, retryAfter = 1000 }) {
    Object.assign(this, { url, page, real, videoId, seconds, tracks, signal, renew, room, onBytes, stall, retryAfter });
  }

  // As if all that is there had been played: the server sends what comes after
  // that. A file that is whole holds nothing back.
  get #playerMs() {
    return Math.min(...this.tracks.filter((t) => !t.whole).map((t) => t.haveMs));
  }

  get #isLong() {
    return this.seconds > UNTRUSTED;
  }

  /** Resolves when all files are whole. */
  async run() {
    const { signal } = this;
    const most = 30 + this.seconds; // requests; it takes a tenth of that
    let broken = 0;
    let fruitless = 0;
    let redirects = 0;
    let waited = 0;
    for (let n = 1; !this.tracks.every((t) => t.whole); n++) {
      if (n > most) throw new NotThisWay(`not done after ${n - 1} requests`);
      for (let left = this.#waitMs; left > 0; left -= 1000) {
        this.onBytes(0);
        await pause(Math.min(left, 1000), signal);
      }
      await this.room();
      await this.#freshToken(fruitless > 0);
      const before = this.#arrived;
      try {
        await this.#ask(n);
      } catch (e) {
        signal.throwIfAborted();
        if (!(e instanceof Broken)) throw e;
        broken = this.#arrived > before ? 1 : broken + 1;
        if (broken === TRIES) throw e.why;
        this.onBytes(0);
        await pause(this.retryAfter * 3 ** (broken - 1), signal);
        continue;
      }
      broken = 0;
      // YouTube is about to ask for proof that its own player is asking. What
      // is over within a minute comes all the same; more is not for us to have.
      if (this.hinted && this.#isLong) throw this.#no("yt_errCheck");
      if (this.#arrived > before) fruitless = redirects = waited = 0;
      else if (this.#redirected) {
        if (++redirects > REDIRECTS) throw new NotThisWay("sent from one address to the next");
      } else if (this.#waitMs && this.#sending.size) {
        // An advert: the video comes when that would be over.
        waited += this.#waitMs;
        if (waited > LONGEST_WAIT) throw this.#no("yt_errNotSent");
      } else {
        if (++fruitless === FRUITLESS) throw this.#no("yt_errNotSent");
        await pause(this.retryAfter, signal);
      }
    }
  }

  // The player's own token, as soon as it has the real one. The stand-in is
  // enough for a short video, so only a longer one waits for it, or one that
  // the server sends no more of.
  async #freshToken(stuck) {
    if (this.real) return;
    const needed = stuck || (this.#isLong && this.#playerMs > UNTRUSTED * 500);
    const newest = await this.renew(needed && this.#patient);
    if (needed) this.#patient = false;
    if (!newest?.token) return;
    this.page = { ...this.page, token: newest.token };
    this.real = newest.real;
  }

  // What the person is told. Without the real token it helps to let the video
  // play for a while.
  #no(key) {
    return new Unplayable(this.real ? key : "yt_errNoToken");
  }

  async #ask(n) {
    const url = new URL(this.url);
    url.searchParams.set("rn", n);
    // These are about the player's own playback: its name, and how it is told
    // to go to another server.
    url.searchParams.delete("cpn");
    url.searchParams.delete("alr");
    const held = [...this.#contexts];
    const body = writeRequest(this.page, {
      playerMs: this.#playerMs,
      tracks: this.tracks,
      cookie: this.#cookie,
      contexts: held.filter(([type]) => this.#sending.has(type)),
      unsent: held.filter(([type]) => !this.#sending.has(type)).map(([type]) => type),
    });
    this.#waitMs = 0;
    this.#redirected = false;

    const line = new AbortController();
    let timer;
    const overLine = async (promise) => {
      clearTimeout(timer);
      timer = setTimeout(() => line.abort(), this.stall);
      try {
        return await promise;
      } catch (e) {
        throw line.signal.aborted ? new Broken(new StalledError()) : new Broken(new UserError("errNetwork"), e?.message);
      }
    };
    const open = new Map(); // header number -> the segment that is arriving
    const note = { from: this.#playerMs, at: Date.now(), bytes: 0, segments: [], others: new Set(), end: "" };
    let reader;
    try {
      const res = await overLine(fetch(url.href, { method: "POST", body, credentials: "omit", cache: "no-store", redirect: "manual", signal: AbortSignal.any([this.signal, line.signal]) }));
      reader = res.body?.getReader();
      // Another server is named in the reply itself (part 43). HTTP's way would ask there without the body.
      if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) throw new NotThisWay("sent on by HTTP");
      if (res.status >= 500) throw new Broken(new HttpError(res.status));
      if ([401, 403, 429].includes(res.status)) throw Object.assign(this.#no("yt_errRefused"), { cause: `HTTP ${res.status}` });
      if (!res.ok) throw new NotThisWay(`HTTP ${res.status}`);
      const type = res.headers.get("content-type") ?? "nothing";
      if (!type.startsWith("application/vnd.yt-ump")) throw new NotThisWay(`${type} came instead of video`);
      const parts = new Parts();
      for (;;) {
        const { done, value } = await overLine(reader.read());
        if (done) break;
        note.bytes += value.length;
        for (const part of parts.add(value)) this.#take(part, open, note);
      }
      if (parts.rest) throw new Broken(new UserError("errNetwork"), "the reply broke off");
    } catch (e) {
      note.end = e.cause ?? e.message;
      throw e;
    } finally {
      clearTimeout(timer);
      reader?.cancel().catch(() => {});
      for (const segment of open.values()) this.onBytes(-segment.counted);
      for (const track of this.tracks) if (track.whole) track.out.close();
      const said = [`status ${this.#status}`, this.#waitMs && `wait ${this.#waitMs} ms`, note.others.size && `parts ${[...note.others].join(" ")}`, note.end].filter(Boolean);
      this.story.push(`${n}: from ${note.from} ms, ${note.bytes} bytes in ${Date.now() - note.at} ms: ${note.segments.join(" ") || "no media"}; ${said.join(", ")}`);
    }
  }

  #take({ type, data }, open, note) {
    if (type === PART.MEDIA || type === PART.MEDIA_END) {
      const { value, end } = readNumber(data);
      const segment = open.get(value);
      if (type === PART.MEDIA) this.#add(segment, data.subarray(end));
      else if (open.delete(value)) this.#finish(segment, note);
      return;
    }
    const said = say[type]?.(data);
    switch (type) {
      case PART.HEADER: {
        const track = this.#trackOf(said);
        if (said.compression) throw new NotThisWay(`the media is compressed (${said.compression})`);
        // Only what comes next. All else is there already, or lies behind a
        // gap: the next request says what is missing.
        const wanted = said.init ? !track.started : track.started && said.number === track.next;
        open.set(said.header, { ...said, track, wanted, pieces: [], got: 0, counted: 0 });
        break;
      }
      case PART.FORMAT: {
        const track = this.#trackOf(said);
        track.last = said.last ?? track.last;
        track.endMs = said.endMs ?? track.endMs;
        break;
      }
      case PART.POLICY:
        this.#waitMs = said.waitMs;
        this.#cookie = said.cookie?.slice() ?? this.#cookie;
        break;
      case PART.PROTECTION:
        this.#status = said.status;
        this.hinted ||= said.status === 2;
        if (said.status === 3) throw this.#no("yt_errRefused");
        break;
      case PART.REDIRECT: {
        const to = URL.parse(said.url);
        if (!to || !isMediaServer(to)) throw new NotThisWay("sent to an address that is no media server");
        this.url = to.href;
        this.#redirected = true;
        break;
      }
      case PART.CONTEXT:
        if (!said.type || !said.value) break;
        if (!(said.keepOld && this.#contexts.has(said.type))) this.#contexts.set(said.type, said.value.slice());
        if (said.send) this.#sending.add(said.type);
        break;
      case PART.CONTEXT_POLICY:
        for (const t of said.start) this.#sending.add(t);
        for (const t of said.stop) this.#sending.delete(t);
        for (const t of said.discard) this.#contexts.delete(t);
        break;
      case PART.RELOAD: // this address is used up
        throw new Unplayable("yt_errReload");
      case PART.ERROR:
        throw new NotThisWay(`the server says ${said.type} (${said.code})`);
      case PART.LIVE:
      case PART.SEEK:
        throw new NotThisWay("this is a live stream");
      default:
        note.others.add(type);
    }
  }

  // Never another video's bytes, and nothing we did not ask for: that would
  // mean waiting for files that never come.
  #trackOf({ videoId, id }) {
    if (videoId && videoId !== this.videoId) throw new NotThisWay(`video ${videoId} came instead of ${this.videoId}`);
    const track = this.tracks.find((t) => t.key === keyOf(id));
    if (!track) throw new NotThisWay(`file ${keyOf(id)} came, which was not asked for`);
    return track;
  }

  #add(segment, piece) {
    if (!segment?.wanted) return;
    segment.pieces.push(piece);
    segment.counted += piece.length;
    this.onBytes(piece.length);
  }

  #finish({ track, wanted, pieces, counted, size, start, init, number, startMs, durationMs }, note) {
    if (!wanted) return;
    // Not all of it: it will be asked for again.
    if (size !== undefined && counted !== size) return this.onBytes(-counted);
    if (start !== undefined && start !== track.got) throw new NotThisWay(`segment ${number} of ${track.key} belongs at ${start}, not at ${track.got}`);
    if (init) track.started = true;
    else {
      track.next = number + 1;
      track.haveMs = startMs + durationMs;
    }
    track.got += counted;
    for (const piece of pieces) track.out.write(piece);
    this.#arrived++;
    note.segments.push(`${track.kind}:${init ? "start" : number}`);
  }
}
