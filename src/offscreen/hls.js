// HLS playlists as plain objects.
//
// Mediabunny can read HLS by itself, but it fetches one segment after the
// other and starts every playlist at zero on its own, which puts separate
// sound out of step with the picture. So finished streams are read here:
// segments.js fetches ahead, join.js puts everything on one clock. Live
// streams still go through Mediabunny (live.js).

// A playlist may be a trap: a few bytes that stand for a lot of work or memory.
// More than a day in pieces of one second is not taken seriously.
const MOST_SEGMENTS = 100_000;
const MOST_VERSIONS = 10_000;
const MOST_ADDRESSES = 2 ** 26; // characters, of all together

export const isHls = (text) => /^\uFEFF?\s*#EXTM3U/.test(text);

// Without the first part, a long line that has no "=" takes the square of its length.
const ATTRIBUTE = /(?<![A-Z0-9-])([A-Z0-9-]+)\s*=\s*("[^"]*"|[^",]*)/g;

function attributes(text, substitute) {
  const out = {};
  for (const [, name, value] of text.matchAll(ATTRIBUTE)) out[name] = substitute(value.startsWith('"') ? value.slice(1, -1) : value.trim());
  return out;
}

const number = (value) => (value != null && Number.isFinite(Number(value)) ? Number(value) : null);

// "length@offset"; without an offset it goes on where the last one ended.
function byteRange(text, next) {
  const [, length, offset] = text.match(/^\s*(\d+)(?:@(\d+))?/) ?? [];
  if (length == null) throw new Error(`bad byte range ${text}`);
  return { offset: offset != null ? Number(offset) : next, length: Number(length) };
}

function bytesOfHex(text) {
  const hex = text.replace(/^0x/i, "").padStart(32, "0").slice(-32);
  return Uint8Array.from({ length: 16 }, (_, i) => parseInt(hex.slice(2 * i, 2 * i + 2), 16));
}

// Without an IV, a segment's sequence number is its IV.
export function sequenceIv(sequence) {
  const iv = new Uint8Array(16);
  new DataView(iv.buffer).setBigUint64(8, BigInt(sequence));
  return iv;
}

// The only encryption that is read: whole segments, with a key the server
// hands to anyone who may watch. The rest is DRM, or as good as.
const readable = (key) => key.method === "AES-128" && (key.format ?? "identity") === "identity";

/**
 * A master playlist: { variants, sounds: Map(group -> renditions) }
 * A media playlist: { segments, live, skipped: Set(parts that are adverts),
 * all: segments with the adverts and gaps, each { …, spliced: a cut before it } }
 *
 * segment: { url, offset, length, duration, start, part, sequence, map, key }
 *   part   counts discontinuities: timestamps only compare within one part
 *   start  seconds from the playlist's start by its own durations
 *   length null: the whole file
 */
export function parseHls(text, url, inherited = new Map()) {
  const variables = new Map();
  const substitute = (s) => s.replace(/\{\$([\w-]+)\}/g, (whole, name) => variables.get(name) ?? whole);
  let written = 0;
  const resolve = (uri) => {
    const address = new URL(substitute(uri), url).href;
    if ((written += address.length) > MOST_ADDRESSES) throw new Error("the playlist is too long");
    return address;
  };

  const variants = [];
  const sounds = new Map();
  let versions = 0;
  const countVersion = () => {
    if (++versions > MOST_VERSIONS) throw new Error("too many versions");
  };
  const segments = [];
  let pending = null; // attributes of the EXT-X-STREAM-INF above an address
  let duration = null;
  let range = null;
  let rangeEnd = { url: null, at: 0 };
  let map = null;
  let keys = [];
  let keysUsed = false;
  let sequence = 0;
  let part = 0;
  let spliced = false; // a discontinuity since the last segment
  let gap = false;
  let ended = false;
  let advert = false; // a server says so outright
  let cue = 0; // number of the advert break we are in, 0: none
  let cues = 0;

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;

    if (!line.startsWith("#")) {
      if (pending) {
        countVersion();
        variants.push({ ...pending, url: resolve(line) });
        pending = null;
        continue;
      }
      if (segments.length >= MOST_SEGMENTS) throw new Error("too many segments");
      const address = resolve(line);
      const bytes = range && byteRange(range, rangeEnd.url === address ? rangeEnd.at : 0);
      if (bytes) rangeEnd = { url: address, at: bytes.offset + bytes.length };
      const key = keys.find(readable) ?? keys[0] ?? null;
      segments.push({
        url: address,
        offset: bytes?.offset ?? 0,
        length: bytes?.length ?? null,
        duration: duration ?? 0,
        part,
        sequence,
        map,
        key: key && { ...key, iv: key.iv ?? sequenceIv(sequence) },
        gap,
        advert,
        cue,
        spliced,
      });
      sequence++;
      duration = null;
      range = null;
      gap = spliced = false;
      keysUsed = true;
      continue;
    }

    const colon = line.indexOf(":");
    const tag = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? "" : line.slice(colon + 1);
    switch (tag) {
      case "#EXTINF":
        duration = Math.max(0, parseFloat(substitute(value)) || 0);
        break;
      case "#EXT-X-BYTERANGE":
        range = substitute(value);
        break;
      case "#EXT-X-MEDIA-SEQUENCE":
        sequence = number(value) ?? 0;
        break;
      case "#EXT-X-DISCONTINUITY-SEQUENCE":
        part = number(value) ?? 0;
        break;
      case "#EXT-X-DISCONTINUITY":
        part++;
        spliced = true;
        break;
      case "#EXT-X-GAP":
        gap = true;
        break;
      case "#EXT-X-ENDLIST":
        ended = true;
        break;
      case "#EXT-X-PLAYLIST-TYPE":
        if (value.trim() === "VOD") ended = true;
        break;
      case "#EXT-X-MAP": {
        const a = attributes(value, substitute);
        if (!a.URI) break;
        const bytes = a.BYTERANGE ? byteRange(a.BYTERANGE, 0) : null;
        const key = keys.find(readable) ?? null;
        map = { url: resolve(a.URI), offset: bytes?.offset ?? 0, length: bytes?.length ?? null, key: key?.iv ? key : null };
        break;
      }
      case "#EXT-X-KEY": {
        // Several in a row are the same key for different systems.
        if (keysUsed) keys = [];
        keysUsed = false;
        const a = attributes(value, substitute);
        if (a.METHOD === "NONE") keys = [];
        else if (keys.length < 20) keys.push({ method: a.METHOD, url: a.URI ? resolve(a.URI) : null, iv: a.IV ? bytesOfHex(a.IV) : null, format: a.KEYFORMAT });
        break;
      }
      case "#EXT-X-DEFINE": {
        const a = attributes(value, (s) => s);
        if (a.NAME != null) variables.set(a.NAME, a.VALUE ?? "");
        else if (a.IMPORT != null) variables.set(a.IMPORT, inherited.get(a.IMPORT) ?? "");
        else if (a.QUERYPARAM != null) variables.set(a.QUERYPARAM, new URL(url).searchParams.get(a.QUERYPARAM) ?? "");
        break;
      }
      case "#EXT-X-STREAM-INF": {
        const a = attributes(value, substitute);
        const [width, height] = (a.RESOLUTION ?? "").split("x").map(Number);
        pending = {
          bandwidth: number(a["AVERAGE-BANDWIDTH"]) ?? number(a.BANDWIDTH) ?? 0,
          width: width || null,
          height: height || null,
          fps: number(a["FRAME-RATE"]),
          codecs: a.CODECS ?? null,
          hdr: /^(PQ|HLG)$/.test(a["VIDEO-RANGE"] ?? ""),
          sound: a.AUDIO ?? null,
        };
        break;
      }
      case "#EXT-X-MEDIA": {
        const a = attributes(value, substitute);
        if (a.TYPE !== "AUDIO") break; // subtitles and captions are not saved
        countVersion();
        if (!sounds.has(a["GROUP-ID"])) sounds.set(a["GROUP-ID"], []);
        sounds.get(a["GROUP-ID"]).push({
          name: a.NAME ?? "",
          language: a.LANGUAGE ?? null,
          url: a.URI ? resolve(a.URI) : null, // null: inside the variant itself
          standard: a.DEFAULT === "YES",
          auto: a.AUTOSELECT === "YES",
          described: /describes-video/.test(a.CHARACTERISTICS ?? ""),
        });
        break;
      }
      // Adverts. These say it outright (Uplynk, Anvato) …
      case "#UPLYNK-SEGMENT":
        advert = /,ad$/.test(line);
        break;
      case "#ANVATO-SEGMENT-INFO":
        if (/type=ad/.test(line)) advert = true;
        else if (/type=master/.test(line)) advert = false;
        break;
      // … these only mark a break; see `isAdvert`.
      case "#EXT-X-CUE-OUT":
      case "#EXT-X-CUE-OUT-CONT":
        cue ||= ++cues;
        break;
      case "#EXT-X-CUE-IN":
        cue = 0;
        break;
    }
  }

  if (variants.length || sounds.size) return { variants, sounds, variables };

  // A break marker alone may be a leftover from the broadcast, with the
  // programme running on. Cut in on both sides, it is something else.
  const breaks = new Map();
  segments.forEach((s, i) => {
    if (!s.cue) return;
    if (!breaks.has(s.cue)) breaks.set(s.cue, { cutIn: s.spliced || i === 0, cutOut: true });
    const next = segments[i + 1];
    if (next && next.cue !== s.cue) breaks.get(s.cue).cutOut = next.spliced;
  });
  const isAdvert = (s) => s.advert || (s.cue > 0 && breaks.get(s.cue).cutIn && breaks.get(s.cue).cutOut);

  const kept = segments.filter((s) => !isAdvert(s) && !s.gap);
  const used = new Set(kept.map((s) => s.part));
  const skipped = new Set(segments.map((s) => s.part).filter((p) => !used.has(p)));
  let start = 0;
  return {
    live: !ended,
    skipped,
    all: segments,
    segments: kept.map(({ url, offset, length, duration, part, sequence, map, key }) => {
      const segment = { url, offset, length, duration, start, part, sequence, map, key };
      start += duration;
      return segment;
    }),
  };
}

/** The key's method when a segment is locked in a way that is not read here. */
export function lockedWith(segments) {
  const locked = segments.find((s) => s.key && !readable(s.key));
  return locked ? locked.key : null;
}
