// DASH manifests (MPD), read with mpd-parser.
//
// A finished one becomes a plan of segments (see plan.js). A live one goes to
// Mediabunny, which reads HLS but not DASH: the MPD is turned into HLS-style
// playlists, served as virtual .m3u8 files through a CustomPathedSource with
// the real segment addresses, and parsed again whenever a playlist is
// refreshed.

import { CustomPathedSource, BufferSource, UrlSource } from "mediabunny";
import { parse, addSidxSegmentsToPlaylist, inheritAttributes, stringToMpdXml, toPlaylists } from "mpd-parser";
import parseSidx from "mux.js/lib/tools/parse-sidx.js";
import { codecsOf, sortSounds, sortVersions } from "./choose.js";
import { UserError } from "./errors.js";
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
      const has = (scheme, values) => properties.some(([s, v]) => scheme.test(s) && (!values || values.includes(v)));
      for (const version of children(set, "Representation")) {
        const mark = (name, value) => value && version.setAttribute(name, String(value));
        version.setAttribute("vdl-period", String(index));
        version.setAttribute("vdl-order", String(order));
        mark("vdl-locked", children(set, "ContentProtection").length + children(version, "ContentProtection").length);
        mark("vdl-trick", has(/trickmode/i) ? 1 : 0); // pictures for seeking
        mark("vdl-hdr", has(/TransferCharacteristics/, ["16", "18"]) ? 1 : 0);
        mark("vdl-main", roles.includes("main") ? 1 : 0);
        // Commentary, or a voice that describes the picture.
        mark("vdl-described", roles.some((r) => /description|commentary/.test(r)) || children(set, "Accessibility").some((n) => /^(1|description)$/.test(n.getAttribute("value") ?? "")) ? 1 : 0);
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
  const mpd = stringToMpdXml(text);
  if (mpd.getAttribute("type") === "dynamic") return { live: { mpd: { url, text } } };
  annotate(mpd);
  const all = inheritAttributes(mpd, { manifestUri: url }).representationInfo.map(versionOf);
  const periods = [...new Set(all.map((v) => v.period))];

  // Each period (an advert, then the film) has its own versions. After the
  // first, whatever is most like what was taken there.
  let like = null;
  const chosen = periods.map((period) => {
    const versions = all.filter((v) => v.period === period && !v.trick);
    const pictures = sortVersions(versions.filter((v) => v.kind === "video"), quality);
    const close = like && pictures.filter((v) => v.width === like.width && v.height === like.height && codecsOf(v.codecs).video === codecsOf(like.codecs).video);
    const picture = quality.audioOnly ? null : take(close?.length ? close : pictures);
    const sounds = versions.filter((v) => v.kind === "audio");
    const sound = sounds.length ? take(sortSounds(sounds, like?.spoken)) : null;
    like ??= picture && { ...picture, spoken: sound?.language };
    return { period, picture: picture ?? (sound ? null : take(pictures)), sound };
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

// The pieces of a file that its index (a sidx box in bytes [from, to]) lists.
async function indexed(net, url, from, to) {
  const { bytes } = await net.bytes(url, { from, to });
  const box = [...boxes(bytes)].find((b) => b.type === "sidx");
  if (!box) throw new UserError("errMpdNoTracks");
  const { timescale, firstOffset, references } = parseSidx(bytes.subarray(box.body, box.end));
  let offset = from + box.end + firstOffset;
  const pieces = [];
  for (const { referenceType, referencedSize, subsegmentDuration } of references) {
    // Long files have an index of indexes.
    if (referenceType === 1) pieces.push(...(await indexed(net, url, offset, offset + referencedSize - 1)));
    else pieces.push({ resolvedUri: url, byterange: { offset, length: referencedSize }, duration: subsegmentDuration / timescale });
    offset += referencedSize;
  }
  return pieces;
}

async function segmentsOf(net, version) {
  if (!version) return [];
  const { info, period } = version;
  const [playlist] = toPlaylists([info]);
  if (playlist.sidx && !isWholeFile(info)) {
    const { resolvedUri, byterange, map } = playlist.sidx;
    const pieces = await indexed(net, resolvedUri, byterange.offset, byterange.offset + byterange.length - 1);
    playlist.segments = pieces.map((piece) => ({ ...piece, map }));
  }
  // The media's own clock need not start with the period.
  const { presentationTimeOffset = 0, timescale = 1 } = { ...info.attributes, ...info.segmentInfo.template, ...info.segmentInfo.list, ...info.segmentInfo.base };
  const seconds = info.attributes.periodDuration ?? info.attributes.sourceDuration ?? 0;
  const place = (s) => ({ url: s.resolvedUri, offset: Number(s.byterange?.offset ?? 0), length: s.byterange ? Number(s.byterange.length) : null });
  const segments = playlist.segments ?? [{ resolvedUri: info.attributes.baseUrl, duration: seconds }];
  // Counted from the length: the last one may turn out not to be there.
  const counted = !!info.segmentInfo.template && !info.segmentInfo.segmentTimeline;
  return segments.map((s, i) => ({
    ...place(s),
    duration: s.duration || 0,
    start: 0,
    part: period,
    sequence: i,
    map: s.map && s.map.resolvedUri !== s.resolvedUri ? { ...place(s.map), key: null } : s.map?.byterange ? { ...place(s.map), key: null } : null,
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
function mediaPlaylist(playlist, sequences) {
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
    lines.push(`#EXTINF:${s.duration.toFixed(6)},`);
    if (s.byterange) lines.push(`#EXT-X-BYTERANGE:${range(s.byterange)}`);
    lines.push(s.resolvedUri);
  }
  if (playlist.endList) lines.push("#EXT-X-ENDLIST");
  return lines.join("\n") + "\n";
}

/** `net` fetches the manifest, `sourceOptions` are for Mediabunny's own requests. */
export function dashSource(net, mpdUrl, firstText, sourceOptions, quality) {
  let text = firstText;
  let fetchedAt = Date.now();
  let serverOffset = 0;
  const sequences = { video: new Map(), audio: new Map() };

  async function load() {
    if (Date.now() - fetchedAt > 1000) {
      const answer = await net.text(mpdUrl);
      text = answer.text;
      fetchedAt = Date.now();
      if (answer.date) serverOffset = answer.date - fetchedAt;
    }
    const manifest = parse(text, { manifestUri: mpdUrl, NOW: Date.now(), clientOffset: serverOffset });
    const variants = pickVariants(manifest, quality);
    if (!variants.video && !variants.audio) throw new UserError("errMpdNoTracks");
    await Promise.all([resolveSidx(net, variants.video), resolveSidx(net, variants.audio)]);
    return variants;
  }

  const playlistBytes = (s) => new BufferSource(new TextEncoder().encode(s));

  return new CustomPathedSource(`${VIRTUAL}master.m3u8`, async ({ path }) => {
    if (!path.startsWith(VIRTUAL)) return new UrlSource(path, sourceOptions);
    const variants = await load();
    switch (path.slice(VIRTUAL.length)) {
      case "master.m3u8":
        return playlistBytes(masterPlaylist(variants));
      case "video.m3u8":
        return playlistBytes(mediaPlaylist(variants.video ?? variants.audio, sequences.video));
      case "audio.m3u8":
        return playlistBytes(mediaPlaylist(variants.audio, sequences.audio));
      default:
        throw new Error(`unknown virtual path ${path}`);
    }
  });
}
