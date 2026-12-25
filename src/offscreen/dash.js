// DASH manifests (MPD), read with mpd-parser. A finished one becomes a plan of
// segments (see plan.js); for a live one see dash-live.js.

import { inheritAttributes, toPlaylists } from "mpd-parser";
import parseSidx from "mux.js/lib/tools/parse-sidx.js";
import { codecsOf, sortSounds, sortVersions } from "./choose.js";
import { UserError, damaged } from "./errors.js";
import { boxes } from "./mp4.js";

export const isMpd = (text) => /<MPD[\s>]/.test(text.slice(0, 4096));

export const children = (node, name) => Array.from(node.childNodes).filter((n) => n.tagName === name);

const MOST_TEXT = 2 ** 24;
const MOST_ELEMENTS = 1_000_000;
const MOST_VERSIONS = 20_000; // of all periods together
const MOST_ATTRIBUTES = 200; // of one element; each version gets a copy of its parents'

// By the browser's own parser: a few kilobytes of the wrong kind keep the one in
// mpd-parser busy for minutes. This one is strict, but the usual mistake, an
// address with a bare "&" in it, is easily put right.
function parse(text) {
  const isBroken = (doc) => doc.getElementsByTagName("parsererror").length > 0;
  let doc = new DOMParser().parseFromString(text, "application/xml");
  if (isBroken(doc)) doc = new DOMParser().parseFromString(text.replace(/&(?!#?\w+;)/g, "&amp;"), "application/xml");
  const mpd = doc.documentElement;
  if (mpd?.tagName !== "MPD" || isBroken(doc)) throw new UserError("errDamaged");
  return mpd;
}

function count(text, letter) {
  let n = 0;
  for (let at = text.indexOf(letter); at >= 0; at = text.indexOf(letter, at + 1)) n++;
  return n;
}

/**
 * The manifest's root element. Every BaseURL stands for one server more, and
 * mpd-parser combines those of all levels: a thousand on each would be more
 * than any memory holds.
 */
export function read(text) {
  if (text.length > MOST_TEXT || count(text, "<") > MOST_ELEMENTS || text.includes("<!ENTITY")) throw new UserError("errDamaged");
  const mpd = parse(text.trim());
  if (mpd.getElementsByTagName("Representation").length > MOST_VERSIONS) throw new UserError("errDamaged");
  for (const node of [mpd, ...["Period", "AdaptationSet", "Representation"].flatMap((name) => Array.from(mpd.getElementsByTagName(name)))]) {
    if (node.attributes.length > MOST_ATTRIBUTES) throw new UserError("errDamaged");
    for (const address of children(node, "BaseURL").slice(3)) node.removeChild(address);
  }
  return mpd;
}

// mpd-parser hands on every attribute it finds, but not all of the elements
// that matter here. So those are written into attributes first.
function annotate(mpd) {
  children(mpd, "Period").forEach((period, index) => {
    children(period, "AdaptationSet").forEach((set, order) => {
      const properties = [...children(set, "EssentialProperty"), ...children(set, "SupplementalProperty")].map((n) => [
        n.getAttribute("schemeIdUri") ?? "",
        n.getAttribute("value") ?? "",
      ]);
      const roles = children(set, "Role").map((n) => n.getAttribute("value"));
      const locks = children(set, "ContentProtection").length;
      const described = roles.some((r) => /description|commentary/.test(r)) || children(set, "Accessibility").some((n) => /^(1|description)$/.test(n.getAttribute("value") ?? ""));
      const has = (scheme, values) => properties.some(([s, v]) => scheme.test(s) && (!values || values.includes(v)));
      for (const version of children(set, "Representation")) {
        const mark = (name, value) => value && version.setAttribute(name, String(value));
        version.setAttribute("vdl-period", String(index));
        version.setAttribute("vdl-order", String(order));
        mark("vdl-locked", locks + children(version, "ContentProtection").length);
        mark("vdl-trick", has(/trickmode/i) ? 1 : 0); // pictures for seeking
        mark("vdl-hdr", has(/TransferCharacteristics/, ["16", "18"]) ? 1 : 0);
        mark("vdl-main", roles.includes("main") ? 1 : 0);
        // Commentary, or a voice that describes the picture.
        mark("vdl-described", described ? 1 : 0);
      }
    });
  });
}

function versionOf(info) {
  const { attributes: a } = info;
  const type = (a.contentType ?? a.mimeType ?? "").split("/")[0];
  const { video, audio } = codecsOf(a.codecs);
  return {
    info,
    id: a.id,
    kind: type === "video" || type === "audio" ? type : type === "text" ? "text" : video ? "video" : audio ? "audio" : "text",
    both: !!video && !!audio, // picture and sound in one
    period: Number(a["vdl-period"]),
    locked: !!a["vdl-locked"],
    trick: !!a["vdl-trick"],
    codecs: a.codecs ?? null,
    bandwidth: a.bandwidth ?? 0,
    width: a.width || null,
    height: a.height || null,
    hdr: !!a["vdl-hdr"],
    language: a.lang ?? null,
    name: a.label ?? "",
    standard: !!a["vdl-main"],
    described: !!a["vdl-described"],
  };
}

/**
 * The versions in each period (an advert, then the film), best guess first:
 * [[version…]…]. `clock`, of a live stream: { NOW, clientOffset }.
 */
export function periodsOf(mpd, url, clock = {}) {
  annotate(mpd);
  const infos = inheritAttributes(mpd, { manifestUri: url, ...clock }).representationInfo;
  // A period lasts until the next one starts, if it does not say how long.
  const starts = [...new Set(infos.map(({ attributes: a }) => a.periodStart ?? 0))].sort((a, b) => b - a);
  const ends = new Map(starts.map((start, i) => [start, starts[i - 1]]));
  for (const { attributes: a } of infos) {
    const start = a.periodStart ?? 0;
    const end = ends.get(start) ?? a.sourceDuration;
    if (a.periodDuration == null && end > start) a.periodDuration = end - start;
  }
  return [...Map.groupBy(infos.map(versionOf), (v) => v.period).values()];
}

/**
 * What to take of each period: [{ picture, sound }]. The `main` one decides, and
 * the others, adverts mostly, get whatever is most like it. `like`: what was
 * taken of the main one in an earlier answer.
 */
export function choose(periods, quality, main, like = null) {
  const pick = (all) => {
    const versions = all.filter((v) => !v.trick);
    const pictures = sortVersions(versions.filter((v) => v.kind === "video"), quality);
    const sounds = sortSounds(versions.filter((v) => v.kind === "audio"), like?.sound?.language);
    const picture = quality.audioOnly ? null : take(pictures, like?.picture, (a, b) => a.width === b.width && a.height === b.height && codecsOf(a.codecs).video === codecsOf(b.codecs).video);
    const sound = take(sounds, like?.sound, (a, b) => a.id === b.id && a.codecs === b.codecs && a.language === b.language && a.described === b.described);
    return { picture: picture ?? (sound ? null : take(pictures)), sound };
  };
  const decided = pick(periods[main]);
  like ??= decided;
  return periods.map((all, i) => (i === main ? decided : pick(all)));
}

// The first of `sorted` that is not locked; if there are any that are `alike`,
// the first of those, or better still the same one.
function take(sorted, like, alike) {
  if (!sorted.length) return null;
  const close = like ? sorted.filter((v) => alike(v, like)) : [];
  const same = close.filter((v) => v.id === like.id);
  const open = [...same, ...close, ...sorted].find((v) => !v.locked);
  if (!open) throw new UserError("errDrm");
  return open;
}

/** See plan.js. */
export async function planDash(net, manifest, quality) {
  const { url, text } = manifest;
  net.manifest(url);
  const mpd = read(text);
  if (mpd.getAttribute("type") === "dynamic") return { live: { mpd: manifest } };
  const periods = periodsOf(mpd, url);
  if (!periods.length) throw new UserError("errMpdNoTracks");
  const lengths = periods.map(([{ info }]) => info.attributes.periodDuration ?? 0);
  const chosen = choose(periods, quality, lengths.indexOf(lengths.reduce((a, b) => Math.max(a, b)))).filter((c) => c.picture || c.sound);
  if (!chosen.length) throw new UserError("errMpdNoTracks");

  const promised = chosen.some((c) => c.sound || c.picture?.both) ? true : chosen[0].picture?.codecs ? false : null;
  const whole = (v) => !v || isWholeFile(v.info);
  if (chosen.length === 1 && whole(chosen[0].picture) && whole(chosen[0].sound)) {
    const address = (v) => v?.info.attributes.baseUrl ?? null;
    return { files: { picture: address(chosen[0].picture), sound: address(chosen[0].sound) }, promised };
  }
  const count = new Count();
  const lists = { picture: [], sound: [] };
  for (const c of chosen) {
    const [picture, sound] = await Promise.all([segmentsOf(net, c.picture, count), segmentsOf(net, c.sound, count)]);
    for (const s of picture) lists.picture.push(s);
    for (const s of sound) lists.sound.push(s);
  }
  for (const list of Object.values(lists)) {
    let start = 0;
    for (const s of list) {
      s.start = start;
      start += s.duration;
    }
  }
  const { picture, sound } = lists;
  return {
    picture: picture.length ? picture : null,
    sound: sound.length ? sound : null,
    together: !sound.length,
    skipped: new Set(),
    promised,
  };
}

// Nothing but an address: one file from start to end. (WebM files have an
// index of their own kind, which mpd-parser does not read.)
const isWholeFile = ({ attributes, segmentInfo: { template, list, base } }) => !template && !list && (!base?.indexRange || /webm/.test(attributes.mimeType));

const MOST_INDEXES = 200; // of one file

// The pieces of a file that its index (a sidx box in bytes [from, to]) lists.
async function indexed(net, url, from, to) {
  const pieces = [];
  let indexes = 0;
  const follow = async (from, to) => {
    if (++indexes > MOST_INDEXES) throw new UserError("errDamaged");
    const { bytes } = await net.bytes(url, { from, to });
    const box = [...boxes(bytes)].find((b) => b.type === "sidx");
    if (!box) throw new UserError("errMpdNoTracks");
    const { timescale, firstOffset, references } = parseSidx(bytes.subarray(box.body, box.end));
    let offset = from + box.end + Number(firstOffset);
    for (const { referenceType, referencedSize, subsegmentDuration } of references) {
      // Long files have an index of indexes.
      if (referenceType === 1) await follow(offset, offset + referencedSize - 1);
      else pieces.push({ resolvedUri: url, byterange: { offset, length: referencedSize }, duration: subsegmentDuration / timescale });
      if (pieces.length > MOST_SEGMENTS) throw new UserError("errDamaged");
      offset += referencedSize;
    }
  };
  await follow(from, to).catch((e) => {
    throw damaged(e);
  });
  return pieces;
}

// A few characters can stand for any number of segments, as in <S d="1" r="999999999"/>,
// or for an address of any length, as in $Number%0999999999d$. More than a day in
// pieces of one second is not taken seriously.
const MOST_SEGMENTS = 100_000;
const MOST_ADDRESSES = 2 ** 27; // characters, of all segments together
const LONGEST_ADDRESS = 16 * 1024; // see address.js

// How long an address gets that is made from `template`, or a little less.
function lengthOf(template = "", id = "") {
  let length = template.length;
  for (const [, name, width] of template.matchAll(/\$([A-z]*)(?:%0(\d+)d)?\$/g)) length += name === "RepresentationID" ? id.length : Number(width) || 0;
  return length;
}

/** Counts the segments of all versions that are taken, before they are written out. */
export class Count {
  segments = 0;
  letters = 0;

  /** The segments of the last `seconds`, `before` that the stream has been running for a while. */
  add(timeline, seconds, { id, baseUrl = "", media, initialization, segmentUrls = [], startNumber = 1, endNumber, duration, timescale = 1 }, before = 0) {
    const inOne = (seconds) => (duration > 0 ? (seconds * timescale) / duration : 1);
    const counted = timeline ? timeline.reduce((sum, { r }) => sum + r + 1, 0) : inOne(seconds);
    const segments = Math.max(counted, Number(endNumber) || 0, segmentUrls.length);
    const letters = baseUrl.length + Math.max(lengthOf(media, id), lengthOf(initialization?.sourceURL, id));
    this.segments += segments;
    this.letters += segments * letters;
    const fits = segments <= MOST_SEGMENTS && this.segments <= 2 * MOST_SEGMENTS && letters <= LONGEST_ADDRESS && this.letters <= MOST_ADDRESSES;
    // Beyond 2 ** 53 the next number is the same one again, for ever.
    if (!fits || !(startNumber < 2 ** 52) || !(timeline || inOne(before) < 2 ** 52)) throw new UserError("errDamaged");
  }
}

// The timeline with every run's length written out. mpd-parser takes a run up to
// the end (r="-1") as if the media's clock started at zero. Of a `live` stream,
// only what is there in full by `end` counts.
function runsOf(timeline, end, live = false) {
  let time = null;
  const runs = timeline.map(({ t, d, r = 0 }, i) => {
    time = t ?? time ?? 0;
    const next = timeline[i + 1]?.t;
    if (r < 0) {
      const room = ((next ?? end) - time) / d;
      r = live && next == null ? Math.floor(room) - 1 : Math.max(0, Math.ceil(room - 0.01) - 1);
    }
    const run = { t: time, d, r };
    time += d * (r + 1);
    return run;
  });
  return runs.filter(({ r }) => r >= 0);
}

// What to fetch for a segment of mpd-parser's.
const pieceOf = (s) => ({ url: s.resolvedUri, offset: Number(s.byterange?.offset ?? 0), length: s.byterange ? Number(s.byterange.length) : null });

const clockOf = ({ attributes, segmentInfo: { template, list, base } }) => ({ ...attributes, ...template, ...list, ...base });

const LONGEST_WINDOW = 4 * 3600; // how far back a live stream is listed

/**
 * The segments of a version, as in plan.js. Each also has its `time` within the
 * whole presentation. `now` (seconds), of a live stream: only what is there by then.
 */
export async function segmentsOf(net, version, count, now = null) {
  if (!version) return [];
  const { period } = version;
  let { info } = version;
  const { attributes: a } = info;
  const live = now != null;
  const periodStart = a.periodStart ?? 0;
  const whole = a.periodDuration ?? (live ? Infinity : (a.sourceDuration ?? 0));
  a.availabilityStartTime ??= 0;
  a.timeShiftBufferDepth = Math.min(a.timeShiftBufferDepth ?? Infinity, LONGEST_WINDOW);
  const age = live ? now - a.availabilityStartTime - periodStart : Infinity;
  const seconds = Math.min(age, whole);
  // The media's own clock need not start with the period.
  const clock = clockOf(info);
  const { presentationTimeOffset = 0, timescale = 1 } = clock;
  let { segmentTimeline } = info.segmentInfo;
  if (segmentTimeline) {
    segmentTimeline = runsOf(segmentTimeline, presentationTimeOffset + seconds * timescale, age < whole);
    info = { ...info, segmentInfo: { ...info.segmentInfo, segmentTimeline } };
  }
  // mpd-parser counts a live one's segments up to now, also in a period that is over.
  count.add(segmentTimeline, live ? Math.min(age, a.timeShiftBufferDepth) : seconds, clock, live ? age : 0);

  const [playlist] = toPlaylists([info]);
  if (playlist.sidx && !isWholeFile(info)) {
    const { resolvedUri, byterange, map } = playlist.sidx;
    const pieces = await indexed(net, resolvedUri, byterange.offset, byterange.offset + byterange.length - 1);
    playlist.segments = pieces.map((piece) => ({ ...piece, map }));
  }
  const segments = playlist.segments ?? [{ resolvedUri: a.baseUrl, duration: seconds }];
  // Counted from the length: the last one may turn out not to be there.
  const counted = !!info.segmentInfo.template && !segmentTimeline;
  let next = periodStart;
  return segments
    .map((s, i) => {
      const time = s.presentationTime ?? next;
      const duration = s.duration || 0;
      next = time + duration;
      return {
        ...pieceOf(s),
        time,
        duration,
        start: 0,
        part: period,
        sequence: i,
        map: s.map && (s.map.resolvedUri !== s.resolvedUri || s.map.byterange) ? { ...pieceOf(s.map), key: null } : null,
        key: null,
        shift: -presentationTimeOffset / timescale,
        optional: counted && i === segments.length - 1,
      };
    })
    .filter((s) => !live || s.time < periodStart + whole - 0.01);
}
