// A small SABR client that keeps every rule. It is only here to prove that the
// server in sabr-server.mjs is right without the extension's own client: it is
// written from the protocol's description and knows neither that client nor the
// library the server is built with, so it has its own protobuf and its own UMP.
// The numbers of messages and fields are those in yt-dlp (public domain).
//
//   const { video, audio } = await download({ fetch: server.fetch, page: playerRequest(short), videoId, video, audio });

const PART = { HEADER: 20, MEDIA: 21, END: 22, POLICY: 35, FORMAT: 42, REDIRECT: 43, ERROR: 44, RELOAD: 46, CONTEXT: 57, STATUS: 58, SENDING: 59 };

// --- Protobuf ----------------------------------------------------------------------------

function varint(n) {
  const bytes = [];
  for (n = BigInt(n); n > 127n; n >>= 7n) bytes.push(Number(n & 127n) | 128);
  return [...bytes, Number(n)];
}

/**
 * A message from [number, value] pairs: numbers, texts, bytes, or pairs again.
 * Undefined ones are left out, and bytes instead of a pair go in as they are.
 */
export function message(pairs) {
  const out = [];
  for (const pair of pairs) {
    if (pair instanceof Uint8Array) out.push(pair);
    const [number, value] = pair instanceof Uint8Array ? [] : pair;
    if (value === undefined || value === null) continue;
    const bytes = Array.isArray(value) ? message(value) : typeof value === "string" ? Buffer.from(value) : value;
    if (bytes instanceof Uint8Array) out.push(Buffer.from([...varint(number * 8 + 2), ...varint(bytes.length)]), bytes);
    else out.push(Buffer.from([...varint(number * 8), ...varint(bytes)]));
  }
  return Buffer.concat(out);
}

/** The fields of a message as [number, value, whole field]: the value is a number, or bytes. */
export function pairsOf(bytes) {
  const pairs = [];
  let at = 0;
  const number = () => {
    for (let n = 0, factor = 1; ; factor *= 128) {
      if (at >= bytes.length) throw new Error("A message breaks off");
      const byte = bytes[at++];
      n += (byte & 127) * factor;
      if (byte < 128) return n;
    }
  };
  while (at < bytes.length) {
    const start = at;
    const tag = number();
    const kind = tag % 8;
    if (![0, 1, 2, 5].includes(kind)) throw new Error(`No field is of kind ${kind}`);
    const size = kind === 1 ? 8 : kind === 5 ? 4 : number();
    const value = kind === 0 ? size : bytes.subarray(at, (at += size));
    pairs.push([Math.floor(tag / 8), value, bytes.subarray(start, at)]);
  }
  return pairs;
}

/** A message as a function: read(bytes)(4) is what field 4 says, or undefined. */
const read = (bytes) => {
  const values = new Map(pairsOf(bytes));
  return (number) => values.get(number);
};
const text = (value) => (value === undefined ? "" : Buffer.from(value).toString());

// --- UMP -----------------------------------------------------------------------------------

/** The number at a place, and where it ends; null if it is not all there yet. The first bits tell its length. */
function numberAt(data, at) {
  const first = data[at];
  const size = first < 128 ? 1 : first < 192 ? 2 : first < 224 ? 3 : first < 240 ? 4 : 5;
  if (first === undefined || at + size > data.length) return null;
  if (size === 5) return { value: data.readUInt32LE(at + 1), end: at + 5 };
  const own = 2 ** (8 - size); // what the first byte itself can count
  let rest = 0;
  for (let i = size - 1; i > 0; i--) rest = rest * 256 + data[at + i];
  return { value: rest * own + (first % own), end: at + size };
}

/** What has gone wrong on the way: worth another try. */
class Broken extends Error {}

/** The parts of a reply as they come in. `seen(chunk, torn)`: whether it ended inside a part's type or size. */
async function* partsOf(body, seen) {
  let rest = Buffer.alloc(0);
  for (const reader = body.getReader(); ; ) {
    const { done, value } = await reader.read().catch((error) => {
      throw new Broken(`cut: ${error.message}`);
    });
    if (done) break;
    rest = Buffer.concat([rest, value]);
    let torn = false;
    while (rest.length) {
      const type = numberAt(rest, 0);
      const size = type && numberAt(rest, type.end);
      torn = !size;
      if (torn || size.end + size.value > rest.length) break;
      yield { type: type.value, data: rest.subarray(size.end, size.end + size.value) };
      rest = rest.subarray(size.end + size.value);
    }
    seen(value, torn);
  }
  if (rest.length) throw new Broken("cut: the reply ends inside a part");
}

// --- What it has ------------------------------------------------------------------------------

const newTrack = (format) => ({ format, init: null, segments: [], total: null, endMs: null });
const endOf = ({ startMs, durationMs }) => startMs + durationMs;
const complete = ({ init, segments, total }) => init !== null && total !== null && segments.filter(Boolean).length === total;

/** Its segments in unbroken rows: [{ first, last }]. */
function rowsOf({ segments }) {
  const rows = [];
  for (const segment of segments.filter(Boolean)) {
    if (rows.at(-1)?.last.number === segment.number - 1) rows.at(-1).last = segment;
    else rows.push({ first: segment, last: segment });
  }
  return rows;
}
/** Until when it can be played without a gap. */
const playable = (track) => (track.segments[1] ? endOf(rowsOf(track)[0].last) : 0);

// --- Asking -----------------------------------------------------------------------------------

/** The page gives lastModified as text, but it is a number here. */
export const idOf = ({ itag, lastModified, xtags }) => [[1, itag], [2, BigInt(lastModified)], [3, xtags]];

/** The request's bytes. `more`: further fields, by message (0 is the request itself). */
function body({ time, tracks, sound, drc, inits, ranges, config, audio, video, client, token, cookie, contexts, unsent, more }) {
  const range = ({ format, startMs, durationMs, first, last, ticks }) => [[1, idOf(format)], [2, startMs], [3, durationMs], [4, first], [5, last], [6, ticks]];
  return message([
    [1, [[28, time], [40, tracks], [46, drc], [69, sound], ...(more[1] ?? [])]],
    ...inits.map((format) => [2, idOf(format)]),
    ...ranges.map((r) => [3, range(r)]),
    [5, config],
    ...audio.map((format) => [16, idOf(format)]),
    ...video.map((format) => [17, idOf(format)]),
    [19, [[1, client], [2, token], [3, cookie], ...contexts.map(({ type, value }) => [5, [[1, type], [2, value]]]), ...unsent.map((type) => [6, type]), ...(more[19] ?? [])]],
    ...(more[0] ?? []),
  ]);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Fetches a whole video, or only its sound without `video`. What it needs is
 * taken from `page`, the request of the page's own player: { url, body }.
 *
 * `renew(why)`: gives another `page` when the address is used up; `tries`:
 * replies in a row that may bring nothing new; `patience`: ms without a byte;
 * `rewind`: after a reply that broke off, go on as if it had never come,
 * instead of keeping what was complete; `restart`: at a new address begin a new
 * session, without the cookie and counting from 0, but with all the media.
 * For breaking rules on purpose: `meddle(ask, n, past)` may change the n-th
 * request, and `hurry` is the number of a request sent without waiting.
 *
 * Returns { video, audio, saw }: the files, and what the replies were like, as
 * proof that the server did what it was told to: `torn`, how many pieces from
 * the network ended inside a part's type or size; `ids`, the header ids in each
 * reply; `fields`, the fields that parts 20 (of media) and 42 had; `gaps`, how
 * many segments do not end where the next one starts. Throws "gave up: <why>".
 */
export async function download({ fetch, page, videoId, video = null, audio, renew = null, tries = 4, patience = 2000, rewind = false, restart = false, meddle = null, hurry = 0 }) {
  let tracks = [video, audio].filter(Boolean).map(newTrack);
  const trackOf = (id) => tracks.find(({ format }) => id(1) === format.itag && String(id(2)) === format.lastModified && text(id(3)) === (format.xtags ?? ""));
  let contexts = new Map(); // type -> value
  let sending = new Set(); // types to send back
  const past = [];
  let own; // config, client and token: all that is taken from the page
  let url;
  let cookie;
  let rn = 0;
  const saw = { torn: 0, ids: [], fields: { [PART.HEADER]: new Set(), [PART.FORMAT]: new Set() }, gaps: 0 };

  function begin(from) {
    const request = read(from.body);
    const streamer = read(request(19));
    own = { config: request(5), client: streamer(1), token: streamer(2) };
    url = new URL(from.url);
    for (const name of ["cpn", "cver", "alr"]) url.searchParams.delete(name);
  }

  function nextRequest() {
    const ranges = tracks.flatMap(({ format, ...track }) =>
      rowsOf(track).map(({ first, last }) => {
        const durationMs = endOf(last) - first.startMs;
        return { format, startMs: first.startMs, durationMs, first: first.number, last: last.number, ticks: [[1, first.startMs], [2, durationMs], [3, 1000]] };
      }),
    );
    const address = new URL(url);
    address.searchParams.set("rn", rn++);
    return {
      ...{ url: address, method: "POST", headers: { "content-type": "application/x-protobuf", accept: "application/vnd.yt-ump" } },
      ...{ time: Math.min(...tracks.filter((t) => !complete(t)).map(playable)), tracks: video ? 0 : 1, sound: audio.audioTrack?.id, drc: audio.isDrc ? 1 : undefined },
      ...{ inits: tracks.filter((t) => t.init).map((t) => t.format), ranges, audio: [audio], video: video ? [video] : [], ...own, cookie },
      ...{ contexts: [...sending].filter((type) => contexts.has(type)).map((type) => ({ type, value: contexts.get(type) })), unsent: [], more: {} },
    };
  }

  /** Everything as it is now, to come back to. */
  function snapshot() {
    const copy = { tracks: tracks.map((t) => ({ ...t, segments: [...t.segments] })), contexts: new Map(contexts), sending: new Set(sending), url, cookie };
    return () => ({ tracks, contexts, sending, url, cookie } = copy);
  }

  /** Reads one part. `open`: segments that are not complete yet, by header id; `news`: what this reply brought. */
  function take(type, data, open, news) {
    if (type === PART.HEADER) {
      const header = read(data);
      saw.ids.at(-1).push(header(1) ?? 0);
      if (!header(8)) for (const [number] of pairsOf(data)) saw.fields[type].add(number);
      const track = text(header(2)) === videoId && !header(7) && trackOf(read(header(13)));
      const ticks = header(15) && read(header(15));
      const ms = (n) => (ticks ? Math.round(((ticks(n) ?? 0) * 1000) / ticks(3)) : 0);
      open.set(header(1) ?? 0, track ? { track, number: header(8) ? 0 : header(9), startMs: header(11) ?? ms(1), durationMs: header(12) ?? ms(2), size: header(14), at: header(6) ?? 0, chunks: [] } : null);
    } else if (type === PART.MEDIA) {
      const id = numberAt(data, 0);
      if (!open.has(id.value)) throw new Error(`Media for header ${id.value}, which is not open`);
      open.get(id.value)?.chunks.push(Buffer.from(data.subarray(id.end)));
    } else if (type === PART.END) {
      const id = numberAt(data, 0).value;
      const { track, chunks, size, ...segment } = open.get(id) ?? {};
      open.delete(id);
      if (!track) return; // nothing this client asked for
      segment.bytes = Buffer.concat(chunks);
      if (size !== undefined && size !== segment.bytes.length) throw new Error(`Segment ${segment.number} has ${segment.bytes.length} bytes, not ${size}`);
      if (segment.number === 0) track.init ??= segment.bytes;
      else if (!track.segments[segment.number]) {
        track.segments[segment.number] = segment;
        news.segments++;
        if (track.endMs !== null && endOf(segment) >= track.endMs - 5) track.total ??= segment.number;
      }
    } else if (type === PART.FORMAT) {
      const format = read(data);
      for (const [number] of pairsOf(data)) saw.fields[type].add(number);
      const track = text(format(1)) === videoId && trackOf(read(format(2)));
      if (track) Object.assign(track, { total: format(4) ?? track.total, endMs: format(3) });
    } else if (type === PART.POLICY) {
      const policy = read(data);
      cookie = policy(7);
      news.wait = policy(4) ?? 0;
    } else if (type === PART.REDIRECT) {
      url = new URL(text(read(data)(1)));
      news.redirected = true;
    } else if (type === PART.CONTEXT) {
      const update = read(data);
      const keep = update(5) === 2 && contexts.has(update(1));
      if (!keep) contexts.set(update(1), update(3));
      if (!keep && update(4)) sending.add(update(1));
    } else if (type === PART.SENDING) {
      const lists = pairsOf(data).flatMap(([list, types]) => (typeof types === "number" ? [[list, types]] : [...types].map((t) => [list, t])));
      for (const [list, t] of lists) list === 1 ? sending.add(t) : list === 2 ? sending.delete(t) : contexts.delete(t);
    } else if (type === PART.STATUS) news.status = read(data)(1);
    else if (type === PART.ERROR) news.trouble = `SABR error ${text(read(data)(1))}`;
    else if (type === PART.RELOAD) news.trouble = "reload";
  }

  async function exchange(ask) {
    const news = { segments: 0, wait: 0, status: null, trouble: null, redirected: false };
    const open = new Map();
    saw.ids.push([]);
    const patient = new AbortController();
    let alarm;
    const alive = () => {
      clearTimeout(alarm);
      alarm = setTimeout(() => patient.abort(), patience);
    };
    alive();
    try {
      const response = await fetch(ask.url, { method: ask.method, headers: ask.headers, body: ask.method === "GET" ? undefined : (ask.raw ?? body(ask)), signal: patient.signal }).catch((error) => {
        throw new Broken(`no reply: ${error.message}`);
      });
      if (response.status !== 200) return { ...news, trouble: `HTTP ${response.status}` };
      const parts = partsOf(response.body, (_, inside) => {
        saw.torn += inside;
        alive();
      });
      for await (const { type, data } of parts) take(type, data, open, news);
    } catch (error) {
      if (!(error instanceof Broken)) throw error;
      news.trouble = patient.signal.aborted ? "stalled" : error.message;
    } finally {
      clearTimeout(alarm);
    }
    return news;
  }

  begin(page);
  let idle = 0;
  let news = null;
  let notBefore = 0; // what the server asked for holds until it is over, whatever comes in between
  for (let n = 1; !tracks.every(complete); n++) {
    if (idle >= tries) throw new Error(`gave up: ${news.trouble ?? (news.status === 3 ? "refused" : "nothing new")}`);
    if (n !== hurry && notBefore > performance.now()) await sleep(notBefore - performance.now());
    const ask = nextRequest();
    meddle?.(ask, n, past);
    past.push(ask);
    const goBack = snapshot();
    news = await exchange(ask);
    if (news.wait) notBefore = performance.now() + news.wait;
    if (rewind && news.trouble) goBack();
    if (["reload", "HTTP 403"].includes(news.trouble) || news.status === 3) {
      const other = renew?.(news.trouble ?? "refused");
      if (!other && news.trouble === "reload") throw new Error("gave up: reload");
      if (other) begin(other);
      if (other && restart) [cookie, rn] = [undefined, 0];
      if (other && news.trouble === "reload") [contexts, sending].forEach((all) => all.clear());
    }
    idle = news.segments || news.redirected ? 0 : idle + 1;
    if (past.length > 500) throw new Error("gave up: this never ends");
  }
  /** All of it in a row. Every header has said where in the file its segment belongs. */
  const file = ({ init, segments }) => {
    let end = init.length;
    for (const { number, at, bytes } of segments.filter(Boolean)) {
      if (at !== end) throw new Error(`Segment ${number} belongs at ${at}, not at ${end}`);
      end += bytes.length;
    }
    return Buffer.concat([init, ...segments.filter(Boolean).map((s) => s.bytes)]);
  };
  for (const { segments } of tracks) saw.gaps += segments.filter((s, i) => s && segments[i + 1] && endOf(s) !== segments[i + 1].startMs).length;
  return { video: video && file(tracks[0]), audio: file(tracks.at(-1)), saw };
}
