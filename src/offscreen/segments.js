// Fetches a stream's segments ahead of their use, several at a time, in the
// order they will be needed. What is waiting in memory stays under a limit.

import { UserError } from "./errors.js";
import { HttpError } from "./net.js";

const AT_ONCE = 6;
const AHEAD_BYTES = 64 * 2 ** 20;
// Beyond these, a stream is a mistake or a trap: how large a piece is only
// shows while it comes in, and several do at the same time.
const MOST_PIECE = 256 * 2 ** 20;
const MOST_HELD = 512 * 2 ** 20;
// Neighbouring pieces of one file are asked for together up to this size.
const JOINED_BYTES = 1.5 * 2 ** 20;

const lastByte = ({ offset, length }) => (length == null ? null : offset + length - 1);

/** One request: a segment, or several that lie next to each other in one file. */
class Piece {
  segments = [];
  promise = null; // -> bytes of the whole request
  size = null; // what it should bring, once known
  got = 0;
  held = 0; // bytes counted for it, those still to come included
  done = false;
  unused = 0; // segments not yet released

  constructor(segment) {
    this.add(segment);
  }
  add(segment) {
    this.segments.push(segment);
    this.unused++;
  }
  get url() {
    return this.segments[0].url;
  }
  get from() {
    return this.segments[0].offset;
  }
  get to() {
    return lastByte(this.segments.at(-1));
  }
  get start() {
    return this.segments[0].at ?? this.segments[0].start;
  }
  get duration() {
    return this.segments.reduce((sum, s) => sum + s.duration, 0);
  }
  takes(segment) {
    return this.to != null && segment.length != null && segment.url === this.url && segment.offset === this.to + 1 && segment.offset + segment.length - this.from <= JOINED_BYTES;
  }
}

export class Segments {
  #net;
  #limit;
  #pieces = []; // in playing order
  #of = new Map(); // segment -> its Piece
  #next = 0; // the first of #pieces that may not have been started
  #running = new Set();
  #held = 0; // bytes in memory or on their way
  #average = new Map(); // list -> { bytes, seconds } of finished requests
  #listOf = new Map();
  #once = new Map(); // init sections and keys, by address
  #total = 0; // seconds of all lists together
  #finished = 0;

  /** `lists`: one array of segments (hls.js) per track. */
  constructor(net, lists, { ahead = AHEAD_BYTES } = {}) {
    this.#net = net;
    this.#limit = ahead;
    for (const list of lists) {
      let last = null;
      for (const segment of list) {
        if (last?.takes(segment)) last.add(segment);
        else {
          last = new Piece(segment);
          this.#pieces.push(last);
          this.#listOf.set(last, list);
        }
        this.#of.set(segment, last);
        this.#total += segment.duration;
      }
      this.#average.set(list, { bytes: 0, seconds: 0 });
    }
    this.#pieces.sort((a, b) => a.start - b.start);
    // The first init sections are needed before anything else.
    for (const list of lists) if (list[0]?.map) this.#init(list[0].map).catch(() => {});
    this.#pump();
  }

  /** How much has come in, 0 to 1, by playing time. */
  get progress() {
    let seconds = this.#finished;
    for (const f of this.#running) seconds += f.duration * Math.min(0.95, f.got / (f.size ?? this.#guess(f) ?? Infinity) || 0);
    return this.#total ? Math.min(1, seconds / this.#total) : 0;
  }

  /** { bytes, init } of a segment, decrypted; `init` is null when it has none. */
  async get(segment) {
    const piece = this.#of.get(segment);
    const [bytes, init] = await Promise.all([this.#start(piece), segment.map ? this.#init(segment.map) : null]);
    const from = segment.offset - piece.from;
    const own = piece.segments.length === 1 ? bytes : bytes.subarray(from, from + segment.length);
    return { bytes: segment.key ? await this.#decrypt(own, segment.key) : own, init };
  }

  /** The segment has been used: its memory is free for the next ones. */
  release(segment) {
    const piece = this.#of.get(segment);
    if (!this.#of.delete(segment) || --piece.unused > 0) return;
    this.#hold(piece, 0);
    piece.promise = null;
    this.#pump();
  }

  #hold(piece, bytes) {
    this.#held += bytes - piece.held;
    piece.held = bytes;
  }

  // What a request will probably bring, from what its list has brought so far.
  #guess(piece) {
    if (piece.to != null) return piece.to + 1 - piece.from;
    const { bytes, seconds } = this.#average.get(this.#listOf.get(piece));
    return seconds ? (bytes / seconds) * piece.duration : null;
  }

  #pump() {
    while (this.#running.size < AT_ONCE && this.#next < this.#pieces.length) {
      const piece = this.#pieces[this.#next];
      if (!piece.promise && !piece.done) {
        if (this.#held > 0 && this.#held + (this.#guess(piece) ?? 0) > this.#limit) return;
        this.#start(piece).catch(() => {});
      }
      this.#next++;
    }
  }

  #start(piece) {
    if (piece.promise) return piece.promise;
    if (piece.done) throw new Error("a segment was used twice");
    this.#running.add(piece);
    piece.size = this.#guess(piece);
    this.#hold(piece, piece.size ?? 0);
    piece.promise = (async () => {
      try {
        const { bytes } = await this.#net.bytes(piece.url, {
          from: piece.from,
          to: piece.to,
          limit: MOST_PIECE,
          onBytes: (n) => {
            piece.got += n;
            if (piece.got > piece.held) this.#hold(piece, piece.got);
            if (this.#held > MOST_HELD) throw new Error("the stream's pieces are too large");
          },
        });
        if (!bytes.length && piece !== this.#pieces.at(-1)) throw new HttpError(204);
        piece.size = bytes.length;
        this.#hold(piece, bytes.length);
        const average = this.#average.get(this.#listOf.get(piece));
        average.bytes += bytes.length;
        average.seconds += piece.duration;
        this.#finished += piece.duration;
        return bytes;
      } catch (e) {
        if (piece.segments[0].optional && (e.status === 404 || e.status === 410)) return new Uint8Array(0);
        e.part = true;
        this.#net.abort(e); // without this one there is no file: stop the rest
        throw e;
      } finally {
        piece.done = true;
        this.#running.delete(piece);
        this.#pump();
      }
    })();
    return piece.promise;
  }

  #cached(name, make) {
    if (!this.#once.has(name)) this.#once.set(name, make());
    return this.#once.get(name);
  }

  #init(map) {
    return this.#cached(`${map.url} ${map.offset}`, async () => {
      const { bytes } = await this.#net.bytes(map.url, { from: map.offset, to: lastByte(map), limit: MOST_PIECE });
      return map.key ? this.#decrypt(bytes, map.key) : bytes;
    });
  }

  #key(url) {
    return this.#cached(url, async () => {
      const { bytes } = await this.#net.bytes(url, { limit: 2 ** 20 });
      if (bytes.length !== 16) throw new UserError("errEncrypted", "the server did not give the key");
      return crypto.subtle.importKey("raw", bytes, "AES-CBC", false, ["encrypt", "decrypt"]);
    });
  }

  async #decrypt(bytes, { url, iv }) {
    const key = await this.#key(url);
    const cbc = (from) => ({ name: "AES-CBC", iv: from });
    if (bytes.length % 16) bytes = bytes.subarray(0, bytes.length - (bytes.length % 16));
    try {
      return new Uint8Array(await crypto.subtle.decrypt(cbc(iv), key, bytes));
    } catch {
      // Some packagers leave out the padding, which WebCrypto insists on. One
      // more block that decrypts to nothing but padding makes up for it.
      const padding = new Uint8Array(await crypto.subtle.encrypt(cbc(bytes.slice(-16)), key, new Uint8Array(0)));
      const padded = new Uint8Array(bytes.length + 16);
      padded.set(bytes);
      padded.set(padding, bytes.length);
      return new Uint8Array(await crypto.subtle.decrypt(cbc(iv), key, padded));
    }
  }
}
