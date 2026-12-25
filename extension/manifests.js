// What HLS and DASH manifests say about their film: how long it is, which
// sizes it comes in, whether it is live or protected, and which seconds are
// behind which address. Only for telling films apart (match.js) and for the
// popup's list; the offscreen document reads the manifest itself to save it.
//
// Read by hand, because the service worker has no DOMParser.

export const isStreamUrl = (url) => /\.(m3u8|mpd)(\?|#|$)/i.test(url);
export const isStreamType = (contentType) => /mpegurl|dash\+xml|vnd\.mpeg\.dash/i.test(contentType ?? "");
export const isManifest = (text) => /^\s*#EXTM3U/.test(text) || /<([\w-]+:)?MPD[\s>]/.test(text.slice(0, 4096));

/** An address without its query. */
export const bare = (url) => url.replace(/[?#].*/s, "");

// Parameters that change with every request: tokens, times, live positions.
const VOLATILE =
  /^(_|_t|ts|timestamp|cb|cachebuster|nonce|rnd|rand|random|exp|expires?|expiry|expiration|hmac|md5|sig|sign|signature|token|tok|jwt|auth|authorization|access_?token|policy|key-pair-id|hdnts|hdnea|hdntl|hdcore|sessionid|session_id|playsessionid|play_session_id|play_token|btime|etime|_hls_msn|_hls_part|_hls_skip|x-amz-.+|x-goog-.+|verify|ip|ttl)$/i;
// These name the film as often ("?s=1&e=4", "?hash=ab12"). They count as such
// only when they look it: a time, or a long signature next to one.
const PERHAPS = /^(t|time|r|e|ex|st|s|h|hash|sid|session|p)$/i;
const isTime = (value) => /^1\d{9}(\d{3})?$/.test(value);

/** The same query, but for parameters that change with every request? */
export function sameQuery(a, b) {
  const [p, q] = [a, b].map((url) => new URLSearchParams(url.replace(/#.*/s, "").split(/\?(.*)/s)[1]));
  const timed = [p, q].every((query) => [...query.values()].some(isTime));
  const changes = (name) => VOLATILE.test(name) || (PERHAPS.test(name) && [p, q].every((query) => isTime(query.get(name)) || (timed && query.get(name)?.length >= 16)));
  return [...new Set([...p.keys(), ...q.keys()])].every((name) => p.get(name) === q.get(name) || changes(name));
}

/** The same address, but for such parameters? */
export const sameStream = (a, b) => a === b || (bare(a) === bare(b) && sameQuery(a, b));

/**
 * Does `master` name the playlist at `url`? Players of signed streams (Loom)
 * add the signature to what the master only has bare.
 */
export const names = (master, url) => master.children.some((c) => sameStream(c.url, url) || c.url === bare(url));

const resolve = (uri, base) => {
  try {
    return new URL(uri, base).href;
  } catch {
    return null;
  }
};

// Chat apps play H.264 and often nothing else. The picture's format from a list
// of codecs ("avc1.64001f,mp4a.40.2"), null when it does not say.
const FORMATS = [[/\b(avc[1-4]|h\.?264)/i, "avc"], [/\b(hvc1|hev1|dvh1|dvhe)/i, "hevc"], [/\bvp0?[89]/i, "vp9"], [/\bav01/i, "av1"]];
export const formatOf = (codecs) => FORMATS.find(([p]) => p.test(codecs ?? ""))?.[1] ?? null;

/** Distinct heights ("lines": the shorter side), best first. */
export const linesOf = (sizes) => [...new Set(sizes.map((s) => Math.min(s.width, s.height)).filter((n) => n > 0))].sort((a, b) => b - a);

/**
 * What a manifest says. `text` null: nobody could read it (`unknown`).
 * @returns {Stream} { url, type: "HLS"|"DASH", unknown, master, children, sizes, formats, levels, lines, duration, live, drm, aes, aside, sound, slop, step, opening, pieces, files }
 *   children  [{ url, video }], the playlists a master names
 *   sizes     [{ width, height, format }] of its pictures
 *   formats   of its pictures ("avc", "hevc", "vp9", "av1"), as far as it says
 *   levels    the lines it comes in, best first; `lines`: what is saved unless somebody asks for another
 *   duration  seconds; of a live HLS playlist only those it lists now
 *   aside     no film at all: subtitles, or pictures for the seek bar
 *   sound     a film's sound without its picture
 *   slop      seconds its length may be off, because the lengths in it are rounded
 *   step      seconds of its longest piece
 *   pieces    [{ url, from, to } | { match, at }]: which address holds which seconds
 *   opening   the first piece's address with its query (those in `pieces` have none)
 *   files     addresses of whole files that are read in ranges
 */
export function parseManifest(url, text) {
  const isMpd = text ? !/^\s*#EXTM3U/.test(text) && isManifest(text) : /\.mpd(\?|#|$)/i.test(url);
  const stream = {
    url,
    type: isMpd ? "DASH" : "HLS",
    unknown: !text,
    master: false,
    children: [],
    sizes: [],
    duration: null,
    live: false,
    drm: false,
    aes: false,
    aside: false,
    sound: false,
    slop: 0,
    step: 0,
    opening: "",
    pieces: [],
    files: [],
    ...(text && (isMpd ? readMpd(url, text) : readHls(url, text))),
  };
  const formats = stream.formats ?? [...new Set(stream.sizes.map((s) => s.format).filter(Boolean))];
  const levels = linesOf(stream.sizes);
  // The offscreen document takes the biggest H.264 picture, if there is one.
  const [lines = levels[0] ?? 0] = linesOf(stream.sizes.filter((s) => !s.format || s.format === "avc"));
  return { ...stream, formats, levels, lines };
}

/** Is this a playlist's sound, by its name? ".../audio/en/playlist.m3u8", but not ".../audio-video/720p.m3u8". */
export function namedSound(url) {
  const end = bare(url).split("/").slice(-3).join("/");
  return /(^|[/_.-])audio(?=[/_.-]|\d|$)/i.test(end) && !/video|avc|h\.?26\d|\d{3,4}p/i.test(end);
}

// --- HLS -----------------------------------------------------------------------

const attributes = (line) => Object.fromEntries([...line.slice(line.indexOf(":") + 1).matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)].map(([, k, v]) => [k, v.replace(/^"|"$/g, "")]));

function readHls(url, text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  // Protected, unless there is also a key that anybody can fetch.
  const keys = lines.filter((l) => /^#EXT-X-(SESSION-)?KEY:/.test(l)).map(attributes).filter((k) => k.METHOD && k.METHOD !== "NONE");
  const open = (k) => k.METHOD === "AES-128" && /^(identity)?$/i.test(k.KEYFORMAT ?? "");
  const locks = { drm: keys.length > 0 && !keys.some(open), aes: keys.some(open) };

  if (lines.some((l) => l.startsWith("#EXT-X-STREAM-INF"))) {
    const children = [];
    const sizes = [];
    lines.forEach((line, i) => {
      if (line.startsWith("#EXT-X-STREAM-INF:")) {
        const { RESOLUTION, CODECS } = attributes(line);
        const [, width, height] = RESOLUTION?.match(/^(\d+)x(\d+)/i) ?? [];
        if (width) sizes.push({ width: +width, height: +height, format: formatOf(CODECS) });
        const uri = lines.slice(i + 1).find((l) => l && !l.startsWith("#"));
        if (uri) children.push({ url: resolve(uri, url), video: true });
      } else if (line.startsWith("#EXT-X-MEDIA:")) {
        const { URI, TYPE } = attributes(line);
        if (URI) children.push({ url: resolve(URI, url), video: TYPE === "VIDEO" });
      }
    });
    return { master: true, sizes, children: children.filter((c) => c.url), ...locks };
  }

  const pieces = [];
  let at = 0;
  let length = null;
  let step = 0;
  let rounded = 0;
  let ranged = false;
  let opening = "";
  for (const line of lines) {
    if (line.startsWith("#EXTINF:")) {
      length = parseFloat(line.slice(8)) || 0;
      if (/^#EXTINF:\s*\d+\s*(,|$)/.test(line)) rounded++; // "10", where "10.000" is meant as it is written
    } else if (line.startsWith("#EXT-X-BYTERANGE")) ranged = true;
    else if (line && !line.startsWith("#") && length != null) {
      const address = resolve(line, url) ?? line;
      opening ||= address;
      step = Math.max(step, length);
      pieces.push({ url: bare(address), from: at, to: (at += length) });
      length = null;
    }
  }
  const every = (ending) => pieces.length > 0 && pieces.every((p) => ending.test(p.url));
  return {
    duration: at || null,
    // Newer formats are never put into .ts files.
    formats: every(/\.ts$/i) ? ["avc"] : [],
    aside: every(/\.(vtt|webvtt|srt|ttml|jpe?g|png|webp)$/i) || lines.includes("#EXT-X-I-FRAMES-ONLY"),
    sound: every(/\.(aac|m4a|mp3|ac3|ec3)$/i),
    slop: rounded === pieces.length ? rounded * 0.5 : 0,
    step,
    opening,
    // Ranges of one file: the address does not tell which part was read.
    pieces: ranged ? [] : pieces,
    files: ranged ? [...new Set(pieces.map((p) => p.url))] : [],
    live: !text.includes("#EXT-X-ENDLIST") && !text.includes("#EXT-X-PLAYLIST-TYPE:VOD"),
    ...locks,
  };
}

// --- DASH ----------------------------------------------------------------------

const seconds = (value) => {
  const m = value?.match(/^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?)?$/);
  return m ? (+m[1] || 0) * 31536000 + (+m[2] || 0) * 2592000 + (+m[3] || 0) * 86400 + (+m[4] || 0) * 3600 + (+m[5] || 0) * 60 + (+m[6] || 0) : null;
};

const plain = (text) => text.replace(/&(amp|lt|gt|quot|apos);/g, (_, n) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" })[n]);

// Elements as { name, a: attributes, text, inside: [] }.
function readXml(text) {
  const root = { name: "", a: {}, inside: [], text: "" };
  const open = [root];
  const tag = /<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  for (const [, close, name, attrs, empty, words] of text.replace(/<!--[\s\S]*?-->/g, "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").matchAll(tag)) {
    if (words) open.at(-1).text += words.trim();
    else if (close) open.length > 1 && open.pop();
    else {
      const a = Object.fromEntries([...attrs.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(([, k, v, w]) => [k, plain(v ?? w)]));
      const node = { name: name.replace(/^.*:/, ""), a, inside: [], text: "" };
      open.at(-1).inside.push(node);
      if (!empty) open.push(node);
    }
  }
  return root;
}

const all = (node, name) => node.inside.filter((n) => n.name === name);
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function readMpd(url, text) {
  const mpd = all(readXml(text), "MPD")[0];
  if (!mpd) return { unknown: true };
  const base = (node, from) => resolve(plain(all(node, "BaseURL")[0]?.text ?? ""), from) ?? from;
  const periods = all(mpd, "Period");
  const total = seconds(mpd.a.mediaPresentationDuration);
  const sets = [];
  const pieces = [];
  const files = [];
  let clock = 0;
  periods.forEach((period, n) => {
    const start = seconds(period.a.start) ?? clock;
    const next = seconds(periods[n + 1]?.a.start);
    const length = seconds(period.a.duration) ?? (next != null ? next - start : total != null ? total - start : 0);
    clock = start + length;
    const periodBase = base(period, base(mpd, url));
    for (const set of all(period, "AdaptationSet")) {
      const reps = all(set, "Representation");
      const kind = set.a.contentType ?? (set.a.mimeType ?? reps[0]?.a.mimeType ?? "").split("/")[0];
      const video = kind === "video" || (!kind && reps.some((r) => r.a.width));
      sets.push({ video, locked: [set, ...reps].some((n) => all(n, "ContentProtection").length), sizes: reps.map((r) => ({ width: +(r.a.width ?? set.a.width) || 0, height: +(r.a.height ?? set.a.height) || 0, format: formatOf(r.a.codecs ?? set.a.codecs) })) });
      if (!video) continue;
      for (const rep of reps) {
        const at = base(rep, base(set, periodBase));
        const piece = byTemplate(rep, set, period, at, start, length);
        if (piece) pieces.push(piece);
        else if (!at.endsWith("/")) files.push(bare(at));
      }
    }
  });
  const films = sets.some((s) => s.video) ? sets.filter((s) => s.video) : sets;
  // A finished broadcast may still say "dynamic", with its full length.
  const live = mpd.a.type === "dynamic" && total == null;
  return {
    duration: live ? null : (total ?? (clock || null)),
    live,
    sound: sets.length > 0 && !sets.some((s) => s.video),
    drm: films.length > 0 && films.every((s) => s.locked),
    sizes: sets.filter((s) => s.video).flatMap((s) => s.sizes),
    pieces,
    files,
  };
}

// Representations that name their segments by a template: the number or the
// time in an address gives its seconds.
function byTemplate(rep, set, period, base, start, length) {
  const levels = [rep, set, period].flatMap((n) => all(n, "SegmentTemplate"));
  const pick = (name) => levels.find((t) => t.a[name] != null)?.a[name];
  const media = pick("media");
  if (!media) return null;
  const named = media.replace(/\$RepresentationID\$/g, rep.a.id ?? "").replace(/\$Bandwidth(%0\d+d)?\$/g, rep.a.bandwidth ?? "").replace(/\$(Number|Time)(%0\d+d)?\$/g, "__$1__");
  const address = resolve(named, base);
  if (!address) return null;
  const match = new RegExp(`^${literal(bare(address)).replace("__Number__", "(?<number>\\d+)").replace("__Time__", "(?<time>\\d+)").replace(/__(Number|Time)__/g, "\\d+")}$`);
  const scale = +(pick("timescale") ?? 1) || 1;
  const first = +(pick("startNumber") ?? 1);
  const step = +(pick("duration") ?? 0) / scale;
  const offset = +(pick("presentationTimeOffset") ?? 0) / scale;
  const timeline = levels.flatMap((t) => all(t, "SegmentTimeline"))[0];
  const list = timeline && [];
  let t = 0;
  for (const s of timeline ? all(timeline, "S") : []) {
    if (s.a.t != null) t = +s.a.t;
    const d = +s.a.d || 0;
    let times = (+s.a.r || 0) + 1;
    if (times <= 0) times = d ? Math.ceil((length * scale - t) / d) : 0; // r="-1": until the end
    for (let i = 0; i < times && list.length < 20_000; i++, t += d) list.push({ time: t, from: start + t / scale - offset, to: start + (t + d) / scale - offset });
  }
  return {
    match,
    at({ time, number }) {
      if (list) return time != null ? list.find((s) => s.time === +time) : list[+number - first];
      if (!step || number == null) return null;
      const from = start + (+number - first) * step;
      return { from, to: Math.min(from + step, start + length) };
    },
  };
}
