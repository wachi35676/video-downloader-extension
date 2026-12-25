// Every request for a finished video goes through here: how many run at once
// per server, when a silent server is given up on, and what is worth another
// try. There is one Net per job; the limit per server is shared by all jobs,
// and a free place goes to the job that has the fewest.
//
// The worker gives each job a tag, "#vdl-12". It stands behind every address
// asked for, where the worker's header rule sees it and the server does not:
// so each job's requests carry the Referer of their own page.

const PER_SERVER = 6; // what a browser opens to an HTTP/1.1 server
const TRIES = 5;
const STALL_MS = 15_000; // not a byte for this long: the connection is dead
const OFFLINE_MS = 60_000; // how long to wait for the network to come back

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

// Worth asking again; any other refusal is meant.
const passing = (status) => status === 408 || status === 425 || status === 429 || status >= 500;

const servers = new Map(); // origin -> { limit, active, fine, waiting: [{ net, go }] }

function serverOf(url) {
  const { origin } = new URL(url);
  if (!servers.has(origin)) servers.set(origin, { limit: PER_SERVER, active: 0, fine: 0, waiting: [] });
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

async function online(signal) {
  for (let waited = 0; globalThis.navigator?.onLine === false && waited < OFFLINE_MS; waited += 1000) await delay(1000, signal);
}

/** `url` with the job's tag in place of a fragment. */
export const tagged = (url, tag = "") => url.replace(/#.*/s, "") + tag;

export class Net {
  #controller = new AbortController();
  #parent = null;
  active = 0; // requests running now
  requests = 0; // requests made
  received = 0; // bytes, each counted once

  /**
   * `init`: options for every fetch. `texts`: address -> manifest that the page
   * has been given already; some servers answer only once. `stall` and `pause`
   * (ms) are shorter in tests.
   */
  constructor({ tag = "", init = { credentials: "include" }, texts = {}, stall = STALL_MS, pause = 500 } = {}) {
    Object.assign(this, { tag, init, texts, stall, pause });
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
   */
  async read(url, { from = 0, to = null, write, opened, orWhole = false, tries = TRIES } = {}) {
    const state = { at: from, to, most: from, answer: null };
    for (let used = 0; ; ) {
      const before = state.at;
      const server = await this.#enter(url);
      let error;
      try {
        const complete = await this.#attempt(url, state, { from, write, opened, orWhole });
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
      if (state.at > before) used = 0; // it got somewhere
      const { status } = error;
      if (status === 429 || status === 503) slowDown(server);
      // A plain refusal gets one more chance, as some servers need a moment.
      // Silence counts double, or giving up would take minutes.
      const refused = status != null && !passing(status);
      used += refused ? Math.max(1, tries - 1) : error instanceof StalledError ? 2 : 1;
      if (used >= tries || error.final) throw error;
      const wait = Math.max(this.pause * 2 ** (refused ? 0 : used - 1), Math.min(error.retryAfter ?? 0, 30) * 1000);
      await delay(wait * (0.8 + 0.4 * Math.random()), this.signal);
      await online(this.signal);
    }
  }

  // One request. True when nothing is missing afterwards.
  async #attempt(url, state, { from, write, opened, orWhole }) {
    this.signal.throwIfAborted();
    const attempt = new AbortController();
    const stop = () => attempt.abort(this.signal.reason);
    this.signal.addEventListener("abort", stop, { once: true });
    let timer;
    const alive = () => {
      clearTimeout(timer);
      timer = setTimeout(() => attempt.abort(new StalledError()), this.stall);
    };
    try {
      this.requests++;
      alive();
      const headers = { ...this.init.headers };
      if (state.at > 0 || state.to != null) headers.Range = `bytes=${state.at}-${state.to ?? ""}`;
      const res = await fetch(tagged(url, this.tag), { ...this.init, headers, signal: attempt.signal });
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
        };
        opened?.(state.answer);
      }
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
          clearTimeout(timer); // a slow disk is not a slow server
          await written(write, chunk, state.at);
          state.at += chunk.length;
          this.#count(Math.max(0, state.at - state.most));
          state.most = Math.max(state.most, state.at);
          alive();
        }
      } catch (e) {
        if (!resumable) state.at = from;
        throw e;
      }
      const { size } = state.answer;
      return to == null ? !partial || !size || state.at >= size : state.at > to || (size != null && state.at >= size);
    } catch (e) {
      throw attempt.signal.reason instanceof StalledError ? attempt.signal.reason : e;
    } finally {
      clearTimeout(timer);
      this.signal.removeEventListener("abort", stop);
      attempt.abort(); // the rest of a file that was not needed
    }
  }

  /** The bytes themselves. `onBytes(n)` hears how many more have come in. */
  async bytes(url, { from = 0, to = null, onBytes, tries } = {}) {
    let buffer = new Uint8Array(to != null ? to + 1 - from : 0);
    let end = 0;
    let counted = 0;
    const answer = await this.read(url, {
      from,
      to,
      tries,
      opened: ({ size }) => {
        if (to == null && size > from) buffer = new Uint8Array(size - from);
      },
      write: (chunk, at) => {
        const start = at - from;
        end = start + chunk.length;
        if (end > buffer.length) {
          const larger = new Uint8Array(Math.max(end, buffer.length * 2, 65536));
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

  /** { url, type, size, ranges, date, text } */
  async text(url) {
    const known = this.known(url);
    if (known) return known;
    const { bytes, ...answer } = await this.bytes(url);
    return { ...answer, text: new TextDecoder().decode(bytes) };
  }

  /** The same without asking the server, or null. */
  known(url) {
    const text = Object.hasOwn(this.texts, url) ? this.texts[url] : null;
    return typeof text === "string" ? { url, type: "", size: null, ranges: false, date: null, text } : null;
  }
}
