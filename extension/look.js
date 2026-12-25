// What is behind an address? Asked before the browser is told to download it.
//
// Whatever chrome.downloads is given ends up in the browser's list: a refused
// address as a red entry, a sign-in page as "video.htm", an empty file as
// "done". So the first 64 KB are read here. They nearly always hold a video's
// table of contents, which also gives its length and says whether it has
// sound; for a file that keeps it at the end, that end is read too. The price
// is one round trip before the download starts.

const FIRST = 64 * 1024;
const MORE = 4; // extra reads for a table of contents that lies further in

/** Ends a look: `reason` is one of the words in save.js, `status` the server's answer. */
export class LookError extends Error {
  constructor(reason, status = null) {
    super(status ? `${reason} (HTTP ${status})` : reason);
    this.reason = reason;
    this.status = status;
  }
}

export function reasonFor(status) {
  if (status === 404 || status === 410) return "gone";
  if (status === 408 || status === 425 || status === 429 || status >= 500) return "network";
  return "refused";
}

/**
 * `get(headers)` makes the request. Gives { kind, ext, size, duration, sound,
 * protected }: `kind` is "file", or "stream" for an HLS or DASH manifest;
 * `sound` and `duration` are null when they could not be told cheaply.
 */
export async function look(get, url) {
  let res = await get({ Range: `bytes=0-${FIRST - 1}` });
  if (res.status === 416) {
    if (/\/0$/.test(res.headers.get("content-range") ?? "")) throw new LookError("empty");
    res = await get({}); // does not know ranges, and says so rudely
  }
  if (!res.ok) {
    res.body?.cancel().catch(() => {});
    throw new LookError(reasonFor(res.status), res.status);
  }
  const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  const partial = res.status === 206;
  const whole = partial
    ? Number(res.headers.get("content-range")?.match(/\/(\d+)$/)?.[1])
    : res.headers.get("content-encoding")
      ? NaN
      : Number(res.headers.get("content-length") ?? NaN);
  const size = Number.isFinite(whole) ? whole : null;
  const start = await head(res, FIRST);
  if (!start.length || size === 0) throw new LookError("empty");

  const found = sniff(start, type);
  if (!found) throw new LookError("notVideo", res.status);
  if (found.kind === "stream") return { kind: "stream" };
  const file = new Pieces(start, size, partial && ((from, to) => get({ Range: `bytes=${from}-${to}` })));
  const known = { duration: null, sound: null, protected: false };
  try {
    if (found.container === "mp4") Object.assign(known, await readMp4(file));
    if (found.container === "webm") Object.assign(known, readWebm(start));
  } catch (e) {
    if (e.name === "AbortError" || e.name === "TimeoutError") throw e;
    // An odd file: let it pass, the browser plays it after all.
  }
  return { kind: "file", ext: found.ext ?? extensionOf(type, res.url || url), size, ...known };
}

// The first `n` bytes of a reply; the rest is not waited for.
async function head(res, n) {
  if (!res.body) return new Uint8Array(await res.arrayBuffer()).subarray(0, n);
  const reader = res.body.getReader();
  const out = new Uint8Array(n);
  let at = 0;
  while (at < n) {
    const { done, value } = await reader.read();
    if (done) break;
    const piece = value.subarray(0, n - at);
    out.set(piece, at);
    at += piece.length;
  }
  reader.cancel().catch(() => {});
  return out.subarray(0, at);
}

// --- What kind of file? ------------------------------------------------------------

const text = (bytes, from, to) => String.fromCharCode(...bytes.subarray(from, to));
const starts = (bytes, ...values) => values.every((v, i) => bytes[i] === v);
const MP4_BOXES = new Set(["ftyp", "moov", "mdat", "moof", "styp", "sidx", "free", "skip", "wide", "pnot"]);
const PICTURE_BRANDS = /^(avif|avis|heic|heix|hevc|mif1|msf1|crx )$/;

/** By its first bytes, and only then by what the server calls it. Null: not a video. */
export function sniff(bytes, type = "") {
  const file = (container, ext) => ({ kind: "file", container, ext });
  if (MP4_BOXES.has(text(bytes, 4, 8))) {
    const brand = text(bytes, 4, 8) === "ftyp" ? text(bytes, 8, 12) : "";
    if (PICTURE_BRANDS.test(brand)) return null;
    // Everything else in this family plays as .mp4, whatever the page calls it.
    return file("mp4", brand === "qt  " ? ".mov" : /^M4[AB] $/.test(brand) ? ".m4a" : ".mp4");
  }
  if (starts(bytes, 0x1a, 0x45, 0xdf, 0xa3)) return file("webm", text(bytes, 0, 80).includes("matroska") ? ".mkv" : ".webm");
  if (text(bytes, 0, 4) === "OggS") return file("ogg", type.startsWith("audio/") ? ".ogg" : ".ogv");
  if (text(bytes, 0, 4) === "RIFF") return { "AVI ": file("avi", ".avi"), WAVE: file("wav", ".wav") }[text(bytes, 8, 12)] ?? null;
  if (text(bytes, 0, 3) === "FLV") return file("flv", ".flv");
  if (starts(bytes, 0x30, 0x26, 0xb2, 0x75)) return file("asf", ".wmv");
  if (starts(bytes, 0, 0, 1, 0xba)) return file("mpeg", ".mpg");
  if (bytes[0] === 0x47 && bytes[188] === 0x47 && bytes[376] === 0x47) return file("ts", ".ts");
  if (starts(bytes, 0xff, 0xd8, 0xff) || starts(bytes, 0x89, 0x50, 0x4e, 0x47) || text(bytes, 0, 4) === "GIF8") return null;

  const words = text(bytes, 0, 2048).replace(/^[\xef\xbb\xbf\s]+/, "");
  if (/^#EXTM3U/.test(words) || /^<(\?xml|!--|MPD)[\s\S]*<MPD[\s>]|^<MPD[\s>]/.test(words)) return { kind: "stream" };
  if (/^(<[!?a-z]|[{[]|WEBVTT)/i.test(words)) return null;

  if (text(bytes, 0, 3) === "ID3" || type === "audio/mpeg") return file("mp3", ".mp3");
  // Bytes nobody knows: only on the word of the server (a PDF comes as octet-stream too).
  return /^(video|audio)\//.test(type) ? file(null, null) : null;
}

const BY_TYPE = { "video/webm": ".webm", "video/quicktime": ".mov", "video/x-matroska": ".mkv", "video/ogg": ".ogv", "video/3gpp": ".3gp", "video/mp2t": ".ts", "audio/mp4": ".m4a", "audio/aac": ".aac", "audio/webm": ".webm", "audio/ogg": ".ogg" };
const BY_PATH = /\.(mp4|webm|mov|mkv|ogv|3gp|avi|wmv|flv|ts|mpg|m4a|mp3|ogg)$/i;

/** Only ever an extension from these lists, never one that Windows would run. */
export function extensionOf(type, url) {
  let path = "";
  try {
    path = new URL(url).pathname;
  } catch {}
  return BY_TYPE[type] ?? path.match(BY_PATH)?.[0].toLowerCase() ?? ".mp4";
}

// --- MP4 -----------------------------------------------------------------------------

// Bytes of the file by position, fetched when they are not there yet.
class Pieces {
  constructor(start, size, more) {
    this.parts = [{ at: 0, bytes: start }];
    this.size = size ?? (more ? Infinity : start.length);
    this.more = more;
    this.left = MORE;
  }

  /** A DataView on `length` bytes from `at`, or null when they are out of reach. */
  async view(at, length) {
    if (at + length > this.size) return null;
    let part = this.parts.find((p) => at >= p.at && at + length <= p.at + p.bytes.length);
    if (!part) {
      if (!this.more || !this.left--) return null;
      const res = await this.more(at, Math.min(at + Math.max(length, 16 * 1024), this.size) - 1);
      if (res.status !== 206) {
        res.body?.cancel().catch(() => {});
        return null;
      }
      part = { at, bytes: await head(res, 64 * 1024) };
      if (part.bytes.length < length) return null;
      this.parts.push(part);
    }
    return new DataView(part.bytes.buffer, part.bytes.byteOffset + at - part.at, length);
  }
}

const name = (view, at) => String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));

// The boxes from `at` to `end`: { type, at: start of the content, end }.
async function* boxes(file, at, end, limit = 40) {
  while (at + 8 <= end && limit--) {
    const view = await file.view(at, 8);
    if (!view) return;
    let length = view.getUint32(0);
    let header = 8;
    if (length === 1) {
      const large = await file.view(at + 8, 8);
      if (!large) return;
      length = Number(large.getBigUint64(0));
      header = 16;
    }
    if (length === 0) length = end - at;
    if (length < header) return;
    yield { type: name(view, 4), at: at + header, end: Math.min(at + length, end) };
    at += length;
  }
}

const find = async (file, box, type) => {
  for await (const b of boxes(file, box.at, box.end)) if (b.type === type) return b;
  return null;
};

async function readMp4(file) {
  let length = 0; // of the parts in a fragmented file, by its index
  let moov = null;
  for await (const box of boxes(file, 0, file.size)) {
    if (box.type === "moov") moov = box;
    if (box.type === "sidx") length = await indexLength(file, box);
    if (moov && (length || box.type === "mdat" || box.type === "moof")) break;
  }
  if (!moov) return {};
  let duration = null;
  let ticks = 0;
  let whole = false; // every track was seen
  const tracks = [];
  const end = moov.end;
  for await (const box of boxes(file, moov.at, end)) {
    if (box.type === "mvhd") {
      const long = (await file.view(box.at, 1))?.getUint8(0) === 1;
      const view = await file.view(box.at + (long ? 20 : 12), long ? 12 : 8);
      if (view) {
        ticks = view.getUint32(0);
        const n = long ? Number(view.getBigUint64(4)) : view.getUint32(4);
        if (ticks && n && n < (long ? 2 ** 63 : 0xffffffff)) duration = n / ticks;
      }
    }
    if (box.type === "trak") tracks.push(await readTrack(file, box));
    if (box.type === "mvex" && !duration) {
      const mehd = await find(file, box, "mehd");
      const view = mehd && (await file.view(mehd.at, mehd.end - mehd.at));
      if (view && ticks) duration = (view.getUint8(0) === 1 ? Number(view.getBigUint64(4)) : view.getUint32(4)) / ticks || null;
    }
    whole = box.end === end;
  }
  const kinds = tracks.map((t) => t?.kind);
  return {
    duration: duration ?? (length || null),
    sound: kinds.includes("soun") ? true : whole && kinds.length && kinds.every(Boolean) ? false : null,
    protected: tracks.some((t) => t?.protected),
  };
}

// A track's kind ("vide", "soun") and whether it is encrypted.
async function readTrack(file, trak) {
  const mdia = await find(file, trak, "mdia");
  const hdlr = mdia && (await find(file, mdia, "hdlr"));
  const view = hdlr && (await file.view(hdlr.at + 8, 4));
  if (!view) return null;
  let box = mdia;
  for (const type of ["minf", "stbl", "stsd"]) box = box && (await find(file, box, type));
  const entry = box && (await file.view(box.at + 12, 4));
  return { kind: name(view, 0), protected: !!entry && /^enc[va]$/.test(name(entry, 0)) };
}

async function indexLength(file, box) {
  const view = await file.view(box.at, Math.min(box.end - box.at, 16 * 1024));
  if (!view) return 0;
  const long = view.getUint8(0) === 1;
  const ticks = view.getUint32(8);
  let at = 12 + (long ? 16 : 8) + 2;
  const count = view.getUint16(at);
  at += 2;
  if (!ticks || at + count * 12 > view.byteLength) return 0;
  let sum = 0;
  for (let i = 0; i < count; i++) sum += view.getUint32(at + i * 12 + 4);
  return sum / ticks;
}

// --- WebM ----------------------------------------------------------------------------

function readWebm(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  // A number whose own first bits say how long it is; ids keep those bits.
  const number = (at, keep) => {
    const first = view.getUint8(at);
    const length = Math.clz32(first) - 23;
    if (length > 8) throw new Error("not a number");
    let value = keep ? first : first & (0xff >> length);
    let unknown = !keep && value === 0xff >> length;
    for (let i = 1; i < length; i++) {
      value = value * 256 + view.getUint8(at + i);
      unknown &&= view.getUint8(at + i) === 0xff;
    }
    return { value: unknown ? Infinity : value, next: at + length };
  };
  const uint = ({ at, end }) => {
    let n = 0;
    for (let i = at; i < end; i++) n = n * 256 + view.getUint8(i);
    return n;
  };
  function* elements(at, end) {
    while (at < end) {
      let id, size;
      try {
        id = number(at, true);
        size = number(id.next);
      } catch {
        return; // past what was read
      }
      yield { id: id.value, at: size.next, end: Math.min(size.next + size.value, end) };
      at = size.next + size.value;
    }
  }
  const out = { duration: null, sound: null };
  for (const segment of elements(0, bytes.length)) {
    if (segment.id !== 0x18538067) continue;
    for (const part of elements(segment.at, segment.end)) {
      if (part.id === 0x1549a966) {
        let scale = 1_000_000;
        let length = null;
        for (const e of elements(part.at, part.end)) {
          if (e.id === 0x2ad7b1) scale = uint(e);
          if (e.id === 0x4489) length = e.end - e.at === 8 ? view.getFloat64(e.at) : view.getFloat32(e.at);
        }
        if (length > 0) out.duration = (length * scale) / 1e9;
      }
      if (part.id === 0x1654ae6b) {
        const kinds = [];
        for (const track of elements(part.at, part.end)) if (track.id === 0xae) for (const e of elements(track.at, track.end)) if (e.id === 0x83) kinds.push(uint(e));
        out.sound = kinds.includes(2) ? true : kinds.length ? false : null;
        return out;
      }
    }
  }
  return out;
}
