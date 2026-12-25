// A file on googlevideo, read while it is still arriving: fetched in pieces by
// a few requests at once, and handed to whoever reads it in any order. Picture
// and sound can so be joined during the download, without a second pass.

import { UserError } from "./errors.js";

const MB = 1024 * 1024;
// googlevideo slows down long requests, so nobody asks for more than 10 MB at
// a time (yt-dlp does the same). Short videos are cut finer, so that several
// requests have something to do.
const pieceFor = (size) => (size > 64 * MB ? 10 * MB : 4 * MB);
const AHEAD = 4; // pieces fetched before they are asked for
const KEEP = 12; // pieces held at most, of a file too big to hold whole
const TRIES = 5;
const STALL = 20_000;

const wait = (ms, signal) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(timer), reject(signal.reason)), { once: true });
  });

/** Lets `size` tasks run at once; the others wait their turn. */
export class Gate {
  #free;
  #queue = [];
  constructor(size) {
    this.#free = size;
  }
  async run(task) {
    if (this.#free > 0) this.#free--;
    else await new Promise((r) => this.#queue.push(r));
    try {
      return await task();
    } finally {
      const next = this.#queue.shift();
      if (next) next();
      else this.#free++;
    }
  }
}

export class RemoteFile {
  #pieces = new Map(); // number -> promise of its bytes

  /** `onBytes(n)` hears of every bit that arrives; negative when some has to be fetched again. */
  constructor(url, size, { gate = new Gate(4), signal, onBytes = () => {}, piece = pieceFor(size), retryAfter = 300, stall = STALL } = {}) {
    Object.assign(this, { url, size, gate, signal, onBytes, piece, retryAfter, stall });
    this.count = Math.ceil(size / piece);
  }

  async read(start, end) {
    const first = Math.floor(start / this.piece);
    const last = Math.floor((end - 1) / this.piece);
    for (let i = first; i <= Math.min(last + AHEAD, this.count - 1); i++) this.#get(i);
    const out = new Uint8Array(end - start);
    for (let i = first; i <= last; i++) {
      const data = await this.#get(i);
      const from = i * this.piece;
      out.set(data.subarray(Math.max(start - from, 0), end - from), Math.max(from - start, 0));
    }
    for (const i of this.#pieces.keys()) if (this.#pieces.size > KEEP && i < first - 1) this.#pieces.delete(i);
    return out;
  }

  #get(i) {
    let piece = this.#pieces.get(i);
    if (!piece) {
      piece = this.gate.run(() => this.#fetch(i));
      piece.catch(() => {}); // whoever reads it hears of the error
      this.#pieces.set(i, piece);
    }
    return piece;
  }

  async #fetch(i) {
    const start = i * this.piece;
    const length = Math.min(this.piece, this.size - start);
    for (let attempt = 1; ; attempt++) {
      let got = 0;
      try {
        return await this.#request(start, length, (n) => {
          got += n;
          this.onBytes(n);
        });
      } catch (e) {
        if (got) this.onBytes(-got);
        if (this.signal?.aborted) throw this.signal.reason;
        if (e instanceof UserError || attempt >= TRIES) throw e;
        await wait(this.retryAfter * 2 ** (attempt - 1), this.signal);
      }
    }
  }

  async #request(start, length, onBytes) {
    const stalled = new AbortController();
    let timer;
    const alive = () => {
      clearTimeout(timer);
      timer = setTimeout(() => stalled.abort(new Error("the server stopped sending")), this.stall);
    };
    alive();
    try {
      const signal = this.signal ? AbortSignal.any([this.signal, stalled.signal]) : stalled.signal;
      const res = await fetch(this.url, { headers: { Range: `bytes=${start}-${start + length - 1}` }, credentials: "omit", signal });
      if (res.status === 403) throw new UserError("yt_errRefused"); // the token is not good (any more): asking again won't help
      const whole = res.status === 200 && start === 0 && length === this.size;
      if (res.status !== 206 && !whole) throw new Error(`HTTP ${res.status}`);
      const data = new Uint8Array(length);
      let at = 0;
      for (const reader = res.body.getReader(); ; alive()) {
        const { done, value } = await reader.read();
        if (done) break;
        if (at + value.length > length) throw new Error("more data than asked for");
        data.set(value, at);
        at += value.length;
        onBytes(value.length);
      }
      if (at !== length) throw new Error(`the connection broke off after ${at} of ${length} bytes`);
      return data;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** The size of a file whose size YouTube left out. */
export async function sizeOf(url, signal) {
  const res = await fetch(url, { headers: { Range: "bytes=0-0" }, credentials: "omit", signal });
  await res.body?.cancel();
  if (res.status === 403) throw new UserError("yt_errRefused");
  const total = Number(res.headers.get("content-range")?.split("/")[1]);
  if (!total) throw new UserError("yt_errSize", res.status);
  return total;
}
