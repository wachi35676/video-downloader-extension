// DASH manifests (MPD), read with mpd-parser.
//
// A finished one becomes a plan of segments (see plan.js). A live one goes to
// Mediabunny, which reads HLS but not DASH: the MPD is turned into HLS-style
// playlists, served as virtual .m3u8 files through a CustomPathedSource with
// the real segment addresses, and parsed again whenever a playlist is
// refreshed.

import { CustomPathedSource, BufferSource, UrlSource } from "mediabunny";
import { addSidxSegmentsToPlaylist, inheritAttributes, toM3u8, toPlaylists } from "mpd-parser";
import parseSidx from "mux.js/lib/tools/parse-sidx.js";
import { codecsOf, sortSounds, sortVersions } from "./choose.js";
import { UserError, damaged } from "./errors.js";
import { dateLine, startOf } from "./live-clock.js";
import { boxes } from "./mp4.js";

const VIRTUAL = "https://bvdl.invalid/";

class DrmError extends UserError {
  constructor() {
    super("errDrm");
  }
}

export const isMpd = (text) => /<MPD[\s>]/.test(text.slice(0, 4096));

// --- Finished streams ----------------------------------------------------

const children = (node, name) => Array.from(node.childNodes).filter((n) => n.tagName === name);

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

// The manifest's root element. Every BaseURL stands for one server more, and
// mpd-parser combines those of all levels: a thousand on each would be more
// than any memory holds.
function read(text) {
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

function take(sorted) {
  if (!sorted.length) return null;
  const open = sorted.find((v) => !v.locked);
  if (!open) throw new DrmError();
  return open;
}

/** See plan.js. */
export async function planDash(net, url, text, quality) {
  net.manifest(url);
  const mpd = read(text);
  if (mpd.getAttribute("type") === "dynamic") return { live: { mpd: { url, text } } };
  annotate(mpd);
  const all = inheritAttributes(mpd, { manifestUri: url }).representationInfo.map(versionOf);
  const periods = [...Map.groupBy(all, (v) => v.period).values()];

  // Each period (an advert, then the film) has its own versions. After the
  // first, whatever is most like what was taken there.
  let like = null;
  const chosen = periods.map((all) => {
    const versions = all.filter((v) => !v.trick);
    const pictures = sortVersions(versions.filter((v) => v.kind === "video"), quality);
    const close = like && pictures.filter((v) => v.width === like.width && v.height === like.height && codecsOf(v.codecs).video === codecsOf(like.codecs).video);
    const picture = quality.audioOnly ? null : take(close?.length ? close : pictures);
    const sounds = versions.filter((v) => v.kind === "audio");
    const sound = sounds.length ? take(sortSounds(sounds, like?.spoken)) : null;
    like ??= picture && { ...picture, spoken: sound?.language };
    return { picture: picture ?? (sound ? null : take(pictures)), sound };
  }).filter((c) => c.picture || c.sound);
  if (!chosen.length) throw new UserError("errMpdNoTracks");

  const promised = chosen.some((c) => c.sound || c.picture?.both) ? true : chosen[0].picture?.codecs ? false : null;
  const whole = (v) => !v || isWholeFile(v.info);
  if (chosen.length === 1 && whole(chosen[0].picture) && whole(chosen[0].sound)) {
    const address = (v) => v?.info.attributes.baseUrl ?? null;
    return { files: { picture: address(chosen[0].picture), sound: address(chosen[0].sound) }, promised };
  }
  const lists = { picture: [], sound: [] };
  for (const c of chosen) {
    const [picture, sound] = await Promise.all([segmentsOf(net, c.picture), segmentsOf(net, c.sound)]);
    lists.picture.push(...picture);
    lists.sound.push(...sound);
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

/** Counts the segments of one version after the other, before they are written out. */
class Count {
  segments = 0;
  letters = 0;

  /** `most`: how many segments all versions may have together. */
  constructor(most = MOST_SEGMENTS) {
    this.most = most;
  }

  /** The segments of the last `seconds`, `before` that the stream has been running for a while. */
  add(timeline, seconds, { id, baseUrl = "", media, initialization, segmentUrls = [], startNumber = 1, endNumber, duration, timescale = 1 }, before = 0) {
    const inOne = (seconds) => (duration > 0 ? (seconds * timescale) / duration : 1);
    const counted = timeline ? timeline.reduce((sum, { r }) => sum + r + 1, 0) : inOne(seconds);
    const segments = Math.max(counted, Number(endNumber) || 0, segmentUrls.length);
    const letters = baseUrl.length + Math.max(lengthOf(media, id), lengthOf(initialization?.sourceURL, id));
    this.segments += segments;
    this.letters += segments * letters;
    const fits = segments <= MOST_SEGMENTS && this.segments <= this.most && letters <= LONGEST_ADDRESS && this.letters <= MOST_ADDRESSES;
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

async function segmentsOf(net, version) {
  if (!version) return [];
  const { period } = version;
  let { info } = version;
  // The media's own clock need not start with the period.
  const clock = clockOf(info);
  const { presentationTimeOffset = 0, timescale = 1 } = clock;
  const seconds = info.attributes.periodDuration ?? info.attributes.sourceDuration ?? 0;
  let { segmentTimeline } = info.segmentInfo;
  if (segmentTimeline) {
    segmentTimeline = runsOf(segmentTimeline, presentationTimeOffset + seconds * timescale);
    info = { ...info, segmentInfo: { ...info.segmentInfo, segmentTimeline } };
  }
  new Count().add(segmentTimeline, seconds, clock);

  const [playlist] = toPlaylists([info]);
  if (playlist.sidx && !isWholeFile(info)) {
    const { resolvedUri, byterange, map } = playlist.sidx;
    const pieces = await indexed(net, resolvedUri, byterange.offset, byterange.offset + byterange.length - 1);
    playlist.segments = pieces.map((piece) => ({ ...piece, map }));
  }
  const segments = playlist.segments ?? [{ resolvedUri: info.attributes.baseUrl, duration: seconds }];
  // Counted from the length: the last one may turn out not to be there.
  const counted = !!info.segmentInfo.template && !segmentTimeline;
  return segments.map((s, i) => ({
    ...pieceOf(s),
    duration: s.duration || 0,
    start: 0,
    part: period,
    sequence: i,
    map: s.map && (s.map.resolvedUri !== s.resolvedUri || s.map.byterange) ? { ...pieceOf(s.map), key: null } : null,
    key: null,
    shift: -presentationTimeOffset / timescale,
    optional: counted && i === segments.length - 1,
  }));
}

// --- Live streams --------------------------------------------------------

// The best video of at most `maxLines` (else the smallest) and the best
// audio; `audioOnly` keeps just the audio when there is a separate one.
// Lines are the shorter side ("1080p" also for a 1080x1920 portrait video).
function pickVariants(manifest, { maxLines = Infinity, audioOnly = false } = {}) {
  const lines = (p) => Math.min(p.attributes.RESOLUTION?.width ?? 0, p.attributes.RESOLUTION?.height ?? 0);
  const byBandwidth = [...manifest.playlists].sort((a, b) => (b.attributes.BANDWIDTH ?? 0) - (a.attributes.BANDWIDTH ?? 0));
  let video = byBandwidth.find((p) => lines(p) <= maxLines) ?? byBandwidth.sort((a, b) => lines(a) - lines(b))[0];
  const audioPlaylists = Object.values(manifest.mediaGroups?.AUDIO ?? {})
    .flatMap((group) => Object.values(group))
    .sort((a, b) => Number(b.default) - Number(a.default))
    .flatMap((rendition) => rendition.playlists ?? []);
  const audio = audioPlaylists.sort((a, b) => (b.attributes.BANDWIDTH ?? 0) - (a.attributes.BANDWIDTH ?? 0))[0];
  if (audioOnly && audio) video = undefined;
  for (const p of [video, audio]) {
    if (p?.contentProtection && Object.keys(p.contentProtection).length) throw new DrmError();
  }
  return { video, audio };
}

// SegmentBase representations list their segments in a sidx box.
async function resolveSidx(net, playlist) {
  if (!playlist?.sidx || playlist.segments?.length) return;
  const { resolvedUri, byterange } = playlist.sidx;
  const { bytes } = await net.bytes(resolvedUri, { from: byterange.offset, to: byterange.offset + byterange.length - 1 });
  addSidxSegmentsToPlaylist(playlist, parseSidx(bytes.subarray(8)), resolvedUri);
}

const attr = (value) => `"${String(value).replace(/"/g, "")}"`;
const range = (r) => `${r.length}@${r.offset ?? 0}`;

function masterPlaylist({ video, audio }) {
  const lines = ["#EXTM3U", "#EXT-X-INDEPENDENT-SEGMENTS"];
  if (audio && video) {
    lines.push(`#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="audio",DEFAULT=YES,AUTOSELECT=YES,URI="audio.m3u8"`);
  }
  const main = video ?? audio;
  const a = main.attributes;
  const inf = [`BANDWIDTH=${a.BANDWIDTH ?? 1}`];
  const codecs = [a.CODECS, video && audio?.attributes.CODECS].filter(Boolean).join(",");
  if (codecs) inf.push(`CODECS=${attr(codecs)}`);
  if (a.RESOLUTION) inf.push(`RESOLUTION=${a.RESOLUTION.width}x${a.RESOLUTION.height}`);
  if (audio && video) inf.push(`AUDIO="audio"`);
  lines.push(`#EXT-X-STREAM-INF:${inf.join(",")}`, video ? "video.m3u8" : "audio.m3u8");
  return lines.join("\n") + "\n";
}

// mpd-parser numbers live segments from 0 within the current window, so the
// window slides without its numbers changing and an HLS reader would never see
// new segments. Each segment URL instead keeps the number it got when first seen.
// `dates` (segment -> seconds): see live-clock.js.
function mediaPlaylist(playlist, sequences, dates) {
  const segments = playlist.segments ?? [];
  for (const s of segments) {
    if (!sequences.has(s.resolvedUri)) sequences.set(s.resolvedUri, sequences.size);
  }
  const target = Math.ceil(Math.max(1, ...segments.map((s) => s.duration)));
  const lines = [
    "#EXTM3U",
    "#EXT-X-VERSION:7",
    `#EXT-X-TARGETDURATION:${target}`,
    `#EXT-X-MEDIA-SEQUENCE:${segments.length ? sequences.get(segments[0].resolvedUri) : 0}`,
  ];
  let map = null;
  for (const s of segments) {
    if (s.discontinuity) lines.push("#EXT-X-DISCONTINUITY");
    const mapKey = s.map && `${s.map.resolvedUri}|${s.map.byterange ? range(s.map.byterange) : ""}`;
    if (mapKey && mapKey !== map) {
      map = mapKey;
      lines.push(`#EXT-X-MAP:URI=${attr(s.map.resolvedUri)}${s.map.byterange ? `,BYTERANGE=${attr(range(s.map.byterange))}` : ""}`);
    }
    if (dates?.has(s)) lines.push(dateLine(dates.get(s)));
    lines.push(`#EXTINF:${s.duration.toFixed(6)},`);
    if (s.byterange) lines.push(`#EXT-X-BYTERANGE:${range(s.byterange)}`);
    lines.push(s.resolvedUri);
  }
  if (playlist.endList) lines.push("#EXT-X-ENDLIST");
  return lines.join("\n") + "\n";
}

const LONGEST_WINDOW = 4 * 3600; // how far back a live stream is listed
const FILES_READ = 4; // for their times, of those that a window starts with

/** `net` fetches the manifest, `sourceOptions` are for Mediabunny's own requests. */
export function dashSource(net, { url: mpdUrl, text: firstText }, { sourceOptions, quality }) {
  let text = firstText;
  let fetchedAt = Date.now();
  let serverOffset = 0;
  const sequences = { video: new Map(), audio: new Map() };
  const ends = { video: null, audio: null }; // of the last segment listed, by the manifest

  async function load() {
    if (Date.now() - fetchedAt > 1000) {
      const answer = await net.text(mpdUrl);
      text = answer.text;
      fetchedAt = Date.now();
      if (answer.date) serverOffset = answer.date - fetchedAt;
    }
    const { representationInfo: infos } = inheritAttributes(read(text), { manifestUri: mpdUrl, NOW: Date.now(), clientOffset: serverOffset });
    const all = new Count(10 * MOST_SEGMENTS); // mpd-parser writes out every version
    for (const info of infos) {
      const { attributes: a, segmentInfo } = info;
      const clock = clockOf(info);
      const sinceStart = (Date.now() + serverOffset) / 1000 - (a.availabilityStartTime ?? 0) - (a.periodStart ?? 0);
      a.timeShiftBufferDepth = Math.min(a.timeShiftBufferDepth ?? Infinity, LONGEST_WINDOW);
      if (segmentInfo.segmentTimeline) {
        segmentInfo.segmentTimeline = runsOf(segmentInfo.segmentTimeline, (clock.presentationTimeOffset ?? 0) + sinceStart * (clock.timescale ?? 1), true);
      }
      all.add(segmentInfo.segmentTimeline, Math.min(sinceStart, a.timeShiftBufferDepth), clock, sinceStart);
    }
    const variants = pickVariants(toM3u8({ dashPlaylists: toPlaylists(infos) }), quality);
    if (!variants.video && !variants.audio) throw new UserError("errMpdNoTracks");
    await Promise.all([resolveSidx(net, variants.video), resolveSidx(net, variants.audio)]);
    return { ...variants, infos };
  }

  // A date for each segment that does not simply follow the one before it. What
  // its file says is exact; the manifest may be off by a few frames.
  async function datesOf(kind, playlist, infos) {
    const jumps = [];
    for (const s of playlist.segments ?? []) {
      if (sequences[kind].has(s.resolvedUri)) continue;
      const end = ends[kind];
      if (end == null || s.discontinuity || s.presentationTime - end > s.duration / 2) jumps.push(s);
      ends[kind] = s.presentationTime + s.duration;
    }
    const read = [jumps[0], ...jumps.slice(1).slice(-FILES_READ)];
    const times = jumps.map(async (s) => {
      if (!read.includes(s)) return s.presentationTime;
      const info = infos.find(({ attributes: a }) => a.id === playlist.attributes.NAME && a.periodStart === s.timeline);
      const { presentationTimeOffset = 0, timescale = 1 } = info ? clockOf(info) : {};
      const start = await startOf(net, { ...pieceOf(s), map: s.map ? { ...pieceOf(s.map), key: null } : null, shift: s.timeline - presentationTimeOffset / timescale }).catch(() => null);
      return start && Math.abs(start.time - s.presentationTime) < 10 ? start.time : s.presentationTime;
    });
    return new Map((await Promise.all(times)).map((time, i) => [jumps[i], time]));
  }

  const playlistBytes = (s) => new BufferSource(new TextEncoder().encode(s));
  const media = async (kind, playlist, { video, audio, infos }) =>
    playlistBytes(mediaPlaylist(playlist, sequences[kind], video && audio ? await datesOf(kind, playlist, infos) : null));

  return new CustomPathedSource(`${VIRTUAL}master.m3u8`, async ({ path }) => {
    if (!path.startsWith(VIRTUAL)) return new UrlSource(path, sourceOptions);
    const variants = await load();
    const { video, audio } = variants;
    switch (path.slice(VIRTUAL.length)) {
      case "master.m3u8":
        return playlistBytes(masterPlaylist(variants));
      case "video.m3u8":
        return media("video", video ?? audio, variants);
      case "audio.m3u8":
        return media("audio", audio, variants);
      default:
        throw new Error(`unknown virtual path ${path}`);
    }
  });
}
