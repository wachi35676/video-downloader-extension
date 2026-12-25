// Every request for a finished video goes through here: how many run at once
// per server, when a silent server is given up on, and what is worth another
// try. There is one Net per job; the limit per server is shared by all jobs,
// and a free place goes to the job that has the fewest.
//
// The worker gives each job a tag, "#vdl-12". It stands behind every address
// asked for, where the worker's header rule sees it and the server does not:
// so each job's requests carry the Referer of their own page.

import { fetchFor } from "../../extension/address.js";

const PER_SERVER = 6; // what a browser opens to an HTTP/1.1 server
const TRIES = 5;
// Not a byte from the server for this long: the connection is dead. On a slow
// line one request may have to wait for its neighbours, so theirs count too, up
// to four times as long.
const STALL_MS = 10_000;
const OFFLINE_MS = 60_000; // how long to wait for the network to come back
export const MOST_BYTES = 2 ** 26; // of one answer in memory, unless its reader expects more
const PROBE_BYTES = 1024;

export class HttpError extends Error {
  constructor(status, retryAfter = 0) {
    super(`HTTP ${status}`);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export class StalledError extends Error {
  constructor() {
    super("the server stopped answering");
  }
}

/** Worth asking again; any other refusal is meant. */
export const passing = (status) => status === 408 || status === 425 || status === 429 || status >= 500;

const servers = new Map(); // origin -> { limit, active, fine, heard, waiting: [{ net, go }] }

function serverOf(url) {
  const { origin } = new URL(url);
  if (!servers.has(origin)) servers.set(origin, { limit: PER_SERVER, active: 0, fine: 0, heard: 0, waiting: [] });
  return servers.get(origin);
}

function admit(server) {
  while (server.active < server.limit && server.waiting.length) {
    const next = server.waiting.reduce((a, b) => (b.net.active < a.net.active ? b : a));
    server.waiting.splice(server.waiting.indexOf(next), 1);
    server.active++;
    next.net.active++;
    next.go();
  }
}

// Asked to slow down: half as many at once, and back up while all goes well.
function slowDown(server) {
  server.limit = Math.max(1, server.limit >> 1);
  server.fine = 0;
}
function speedUp(server) {
  if (server.limit === PER_SERVER || ++server.fine < 10) return;
  server.limit++;
  server.fine = 0;
}

// Retry-After: seconds or a date.
function secondsOf(text) {
  if (!text) return 0;
  const n = Number(text);
  return Number.isFinite(n) ? n : Math.max(0, (Date.parse(text) - Date.now()) / 1000) || 0;
}

function delay(ms, signal) {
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

// What cannot be written now cannot be written by asking the server again.
async function written(write, chunk, at) {
  try {
    await write(chunk, at);
  } catch (e) {
    e.final = true;
    throw e;
  }
}

const REFUSALS = 3;

/**
 * For what is asked for again and again, as a live playlist is: what `ask()`
 * gives, or if that fails, what it gave the last time. After some refusals in a
 * row the stream is over, and it is `ended(last)`.
 */
export function patiently(net, ask, ended) {
  let last = null;
  let refused = 0;
  return async () => {
    try {
      last = await ask();
      refused = 0;
    } catch (e) {
      if (!last || net.signal.aborted) throw e;
      if (e instanceof HttpError && !passing(e.status) && ++refused >= REFUSALS) return ended(last);
    }
    return last;
  };
}

async function online(signal) {
  for (let waited = 0; globalThis.navigator?.onLine === false && waited < OFFLINE_MS; waited += 1000) await delay(1000, signal);
}

export class Net {
  #controller = new AbortController();
  #parent = null;
  #signed = new Map(); // manifests with a query: address without it -> { search, needed }
  active = 0; // requests running now
  requests = 0; // requests made
  received = 0; // bytes, each counted once

  /**
   * `init`: options for every fetch. `texts`: address -> manifest that the page
   * has been given already; some servers answer only once. `refusals`: how many
   * plain ones (403, 404 …) it takes; some servers need a moment, so two.
   * `page`: the address of the page this is for; see fetch(). `stall` and
   * `pause` (ms) are shorter in tests.
   */
  constructor({ tag = "", init = {}, texts = {}, refusals = 2, page, stall = STALL_MS, pause = 500 } = {}) {
    Object.assign(this, { tag, init, texts, refusals, page, stall, pause });
  }

  /** Resolves after `ms`, or rejects when the job ends before. */
  sleep(ms) {
    return delay(ms, this.signal);
  }

  /** The same again for one attempt, which can fail without ending the job. */
  branch() {
    const net = new Net(this);
    net.#parent = this;
    if (this.signal.aborted) net.abort(this.signal.reason);
    else this.signal.addEventListener("abort", () => net.abort(this.signal.reason), { once: true, signal: net.signal });
    return net;
  }

  get signal() {
    return this.#controller.signal;
  }

  /** Ends every request, now and later, with `reason`. */
  abort(reason) {
    this.#controller.abort(reason);
  }

  /**
   * The browser's fetch() with the job's options. A manifest is text that a
   * page may have written: it could name the person's router, or what another
   * site shows only to them. See fetchFor() for what is asked, and how.
   *
   * Some sites sign the manifest's address alone (?Policy=…&Signature=…), and
   * their player puts that query behind everything the manifest names.
   */
  async fetch(url, options) {
    const manifest = this.#manifestOf(url);
    const signed = manifest && url.replace(/#.*/s, "") + manifest.search;
    const res = await this.#fetch(manifest?.needed ? signed : url, options);
    if (!manifest || manifest.needed || (res.status !== 401 && res.status !== 403)) return res;
    const again = await this.#fetch(signed, options);
    if (!again.ok) {
      again.body?.cancel().catch(() => {});
      return res;
    }
    res.body?.cancel().catch(() => {});
    manifest.needed = true;
    return again;
  }

  #fetch(url, options) {
    const init = { ...this.init, ...options };
    return url.startsWith("data:") ? fetch(url, init) : fetchFor(this.page, url, init, this.tag);
  }

  get #job() {
    return this.#parent ? this.#parent.#job : this;
  }

  /** `url` is a manifest: what it names may need its query. See fetch(). */
  manifest(url) {
    const { origin, pathname, search } = new URL(url);
    const signed = this.#job.#signed;
    if (search) signed.set(origin + pathname, { needed: false, ...signed.get(origin + pathname), search });
  }

  // The manifest that an address without a query probably stands in: the one
  // on the same server that shares most of its path.
  #manifestOf(url) {
    const signed = this.#job.#signed;
    if (!signed.size) return null;
    const { origin, pathname, search } = new URL(url);
    if (search) return null;
    let best = null;
    let most = origin.length; // the slash behind it, too, has to be the same
    for (const [address, manifest] of signed) {
      let i = 0;
      while (i < address.length && address[i] === (origin + pathname)[i]) i++;
      if (i > most) [best, most] = [manifest, i];
    }
    return best;
  }

  #count(bytes) {
    for (let net = this; net; net = net.#parent) net.received += bytes;
  }

  async #enter(url) {
    this.signal.throwIfAborted();
    const server = serverOf(url);
    await new Promise((resolve, reject) => {
      const entry = { net: this };
      const stop = () => {
        server.waiting.splice(server.waiting.indexOf(entry), 1);
        reject(this.signal.reason);
      };
      entry.go = () => {
        this.signal.removeEventListener("abort", stop);
        resolve();
      };
      this.signal.addEventListener("abort", stop, { once: true });
      server.waiting.push(entry);
      admit(server);
    });
    return server;
  }

  #leave(server) {
    server.active--;
    this.active--;
    admit(server);
  }

  /**
   * Reads the bytes `from` to `to` (included; null: to the end) of `url` and
   * awaits `write(chunk, at)` for each piece, `at` counted from the start of
   * the file. A connection that breaks is taken up where it stopped, or from
   * the start (seen by `at`) when the server cannot do that.
   *
   * `opened(answer)` hears { url, type, size, ranges, date } first: the address
   * after redirects, the whole file's size or null, whether parts can be asked
   * for, and the server's clock. The same is returned at the end.
   *
   * `orWhole`: a server that only gives files as a whole gives it all, beyond
   * `to`, rather than be asked a second time.
   *
   * A few servers refuse whatever does not end inside the file. So after a
   * refusal the second try asks for a little, which also tells the size.
   */
  async read(url, { from = 0, to = null, write, opened, orWhole = false, tries = TRIES } = {}) {
    const state = { at: from, to, most: from, answer: null, probe: false, probed: false };
    let refused = 0;
    for (let used = 0; ; ) {
      const before = state.at;
      const server = await this.#enter(url);
      let error;
      try {
        const complete = await this.#attempt(url, server, state, { from, write, opened, orWhole });
        speedUp(server);
        if (complete) return state.answer;
        if (state.at > before) continue; // it caps its answers: ask for the next part
        error = new Error("the server sent nothing");
      } catch (e) {
        error = e;
      } finally {
        this.#leave(server);
      }
      this.signal.throwIfAborted();
      if (state.at > before) used = refused = 0; // it got somewhere
      const { status } = error;
      if (status === 429 || status === 503) slowDown(server);
      let wait = this.pause;
      if (status != null && !passing(status)) {
        refused++;
        state.probe = !state.probed && (status === 403 || status === 416);
        state.probed ||= state.probe;
      } else if (error instanceof StalledError) used += tries - 1; // a second time, or it takes minutes
      else wait = Math.max(this.pause * 2 ** used++, Math.min(error.retryAfter ?? 0, 30) * 1000);
      if (error.final || used >= tries || refused >= this.refusals) throw error;
      await delay(wait * (0.8 + 0.4 * Math.random()), this.signal);
      await online(this.signal);
    }
  }

  // One request. True when nothing is missing afterwards.
  async #attempt(url, server, state, { from, write, opened, orWhole }) {
    this.signal.throwIfAborted();
    const attempt = new AbortController();
    const stop = () => attempt.abort(this.signal.reason);
    this.signal.addEventListener("abort", stop, { once: true });
    let heard = Date.now();
    let writing = false; // a slow disk is not a slow server
    const alive = () => (heard = server.heard = Date.now());
    const timer = setInterval(() => {
      const now = Date.now();
      if (writing) heard = now;
      else if (now - Math.max(heard, server.heard) > this.stall || now - heard > 4 * this.stall) attempt.abort(new StalledError());
    }, this.stall / 10);
    try {
      this.requests++;
      const headers = { ...this.init.headers };
      if (state.probe) headers.Range = `bytes=${state.at}-${Math.min(state.at + PROBE_BYTES - 1, state.to ?? Infinity)}`;
      else if (state.at > 0 || state.to != null) headers.Range = `bytes=${state.at}-${state.to ?? ""}`;
      const res = await this.fetch(url, { headers, signal: attempt.signal });
      alive();
      if (!res.ok) {
        res.body?.cancel().catch(() => {});
        throw new HttpError(res.status, secondsOf(res.headers.get("retry-after")));
      }
      const partial = res.status === 206;
      const [, first, whole] = res.headers.get("content-range")?.match(/bytes (\d+)-\d+\/(\d+|\*)/) ?? [];
      const packed = !!res.headers.get("content-encoding"); // its length says nothing
      const length = packed ? null : Number(res.headers.get("content-length")) || null;
      if (!state.answer) {
        state.answer = {
          url: res.url || url,
          type: res.headers.get("content-type") ?? "",
          size: partial ? Number(whole) || null : length,
          ranges: partial,
          date: Date.parse(res.headers.get("date") ?? "") || null,
          at: Date.now(), // the same moment by our clock
          modified: Date.parse(res.headers.get("last-modified") ?? "") || null,
        };
        opened?.(state.answer);
      }
      const { probe } = state;
      if (probe && partial && Number(whole)) state.to = Math.min(state.to ?? Infinity, Number(whole) - 1);
      state.probe = false;
      if (orWhole && !partial) state.to = null;
      const { to } = state;
      const resumable = partial || (res.headers.get("accept-ranges") === "bytes" && !packed);
      let position = partial ? Number(first ?? state.at) : 0; // of the next byte that comes in
      if (position > state.at) throw new Error("the server sent another part of the file");
      try {
        const reader = res.body.getReader();
        while (to == null || state.at <= to) {
          const { done, value } = await reader.read();
          if (done) break;
          alive();
          const skip = Math.max(0, state.at - position);
          const chunk = value.subarray(skip, to == null ? undefined : to + 1 - position);
          position += value.length;
          if (!chunk.length) continue;
          writing = true;
          await written(write, chunk, state.at);
          writing = false;
          heard = Date.now();
          state.at += chunk.length;
          this.#count(Math.max(0, state.at - state.most));
          state.most = Math.max(state.most, state.at);
        }
      } catch (e) {
        if (!resumable) state.at = from;
        throw e;
      }
      const { size } = state.answer;
      if (size != null && state.at >= size) return true;
      return to == null ? !partial || (size == null && !probe) : state.at > to;
    } catch (e) {
      throw attempt.signal.reason instanceof StalledError ? attempt.signal.reason : e;
    } finally {
      clearInterval(timer);
      this.signal.removeEventListener("abort", stop);
      attempt.abort(); // the rest of a file that was not needed
    }
  }

  /** The bytes themselves, at most `limit`. `onBytes(n)` hears how many more have come in. */
  async bytes(url, { from = 0, to = null, limit = MOST_BYTES, onBytes, tries } = {}) {
    let expected = to == null ? null : to + 1 - from;
    const refuseLarge = () => {
      if (expected > limit) throw Object.assign(new Error("too much for one piece"), { final: true });
    };
    refuseLarge();
    let buffer = new Uint8Array(0);
    let end = 0;
    let counted = 0;
    const answer = await this.read(url, {
      from,
      to,
      tries,
      opened: ({ size }) => {
        if (size > from) expected = Math.min(expected ?? Infinity, size - from);
        refuseLarge();
      },
      write: (chunk, at) => {
        const start = at - from;
        end = start + chunk.length;
        if (end > limit) throw new Error("the server sent too much");
        if (end > buffer.length) {
          // Never far ahead of what has come in: a size is only what somebody says.
          const larger = new Uint8Array(Math.max(end, Math.min(expected ?? limit, Math.max(4 * end, 2 ** 20))));
          larger.set(buffer.subarray(0, start));
          buffer = larger;
        }
        buffer.set(chunk, start);
        if (end > counted) {
          onBytes?.(end - counted);
          counted = end;
        }
      },
    });
    return { ...answer, bytes: end === buffer.length ? buffer : buffer.slice(0, end) };
  }

  /** { url, type, size, ranges, date, at, modified, text }; `fresh`: from the server, whatever is known. */
  async text(url, { fresh = false } = {}) {
    const known = fresh ? null : this.known(url);
    if (known) return known;
    const { bytes, ...answer } = await this.bytes(url);
    return { ...answer, text: new TextDecoder().decode(bytes) };
  }

  /** The same without asking the server, or null. */
  known(url) {
    const text = Object.hasOwn(this.texts, url) ? this.texts[url] : null;
    return typeof text === "string" ? { url, type: "", size: null, ranges: false, date: null, at: null, modified: null, text } : null;
  }
}
