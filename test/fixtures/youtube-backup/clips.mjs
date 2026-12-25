// The videos the stand-in media server plays: what YouTube would have on disk
// for them, and what its page would say about them.
//
//   const short = clip("short");      // { name, videoId, title, seconds, config, formats: [...] }
//   segmentsOf(short.formats[2]);     // { init: { start, end }, segments: [{ number, start, end, startMs, durationMs }] }
//
// ffmpeg makes each clip once, into .test/media/youtube-backup: one track per
// file, in fragments, with an index in front, like YouTube's own.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { field } from "./wire.mjs";

export const MEDIA = path.resolve(import.meta.dirname, "../../../.test/media/youtube-backup");

// --- What there is -------------------------------------------------------------

const TALL = { width: 360, height: 640, itag: 134, lines: 360 };
const WIDE = { width: 640, height: 360, itag: 134, lines: 360 };
const TINY = { width: 256, height: 144, itag: 160, lines: 144 };

/**
 * `every`: seconds of picture per segment; `sound`: its length, seconds per
 * segment, pitch and kbit/s. A pitch of its own tells every sound track apart.
 * `more`: the same picture with more lines, as VP9 in WebM.
 */
const RECIPES = {
  short: { videoId: "sabrShort01", title: "A short one", seconds: 12.5, ...TALL, every: 2, sound: { every: 5, hz: 440 } },
  // The sound ends before the picture does, as it often does on YouTube.
  long: { videoId: "sabrLong_02", title: "A minute and a half", seconds: 90, ...WIDE, crf: 44, every: 16 / 3, sound: { seconds: 87.3, every: 10, hz: 330 } },
  hour: { videoId: "sabrHour-03", title: "A long talk", seconds: 640, ...TINY, fps: 5, pattern: "testsrc", every: 5, sound: { every: 10, hz: 220, bitrate: 24, coder: "fast" } },
  dubbed: { videoId: "sabrDubbed4", title: "A dubbed video", seconds: 12, ...WIDE, every: 2, sound: { every: 5 }, dubs: true },
  // Noise cannot be compressed, so this one weighs what a real 1080p video does.
  heavy: { videoId: "sabrHeavy_5", title: "A heavy one", seconds: 60, ...WIDE, every: 5, sound: { every: 10, hz: 550 }, noise: 4800 },
  // YouTube has H.264 only up to 1080 lines.
  sharp: { videoId: "sabrSharp_6", title: "A sharp one", seconds: 6, ...TALL, every: 2, sound: { every: 5, hz: 620 }, more: { width: 1440, height: 2560, itag: 271, lines: 1440, fps: 10 } },
};
export const CLIPS = Object.keys(RECIPES);

// The same file number and time stamp on all of them, as on YouTube: only xtags differs.
const TRACKS = [
  { hz: 300, xtags: { acont: "original", lang: "en" }, audioTrack: { displayName: "English original", id: "en.4", audioIsDefault: false } },
  { hz: 500, xtags: { acont: "dubbed-auto", lang: "ur" }, audioTrack: { displayName: "Urdu", id: "ur.10", audioIsDefault: true } },
  { hz: 700, xtags: { acont: "descriptive", lang: "en" }, audioTrack: { displayName: "English descriptive", id: "en.2", audioIsDefault: false } },
  { hz: 900, xtags: { acont: "original", drc: "1", lang: "en" }, audioTrack: { displayName: "English original", id: "en.4", audioIsDefault: false }, isDrc: true },
];
const tracksOf = (recipe) => (recipe.dubs ? TRACKS : [{ hz: recipe.sound.hz }]);
/**
 * An ordinary video's sound has twins with the same itag: compressed, and with
 * the voices boosted. Nobody should take one for the real thing: whoever asked
 * for the boosted one got part 46 and no media (googlevideo issue 42).
 */
const TWINS = [
  { xtags: { drc: "1" }, isDrc: true },
  { xtags: { vb: "1" }, isVb: true },
];

// --- Making them ----------------------------------------------------------------

function ffmpegArguments({ seconds, width, height, fps = 30, every, pattern = "testsrc2", crf = 36, noise, sound, more, ...recipe }) {
  const picture = noise ? `color=c=gray:size=${width}x${height}:rate=${fps}:duration=${seconds},format=yuv420p,noise=alls=60:allf=t` : `${pattern}=size=${width}x${height}:rate=${fps}:duration=${seconds}`;
  const tracks = tracksOf({ sound, ...recipe });
  // Without skip_trailer ffmpeg adds a box after the last segment, which YouTube's files don't have.
  const pieces = "empty_moov+default_base_moof+global_sidx+skip_trailer";
  const gop = String(Math.round(every * fps));
  const quality = noise ? ["-b:v", `${noise}k`, "-maxrate", `${noise}k`, "-bufsize", `${noise}k`] : ["-crf", String(crf)];
  return [
    ...["-v", "error", "-nostdin", "-y", "-filter_threads", "4"],
    ...["-f", "lavfi", "-i", picture],
    ...tracks.flatMap(({ hz }) => ["-f", "lavfi", "-i", `sine=frequency=${hz}:duration=${sound.seconds ?? seconds}:sample_rate=44100`]),
    // No B-frames: the first picture is then shown at 0, and a segment's times are its frames' times.
    ...["-map", "0:v", "-c:v", "libx264", "-preset", "ultrafast", "-threads", "4", "-pix_fmt", "yuv420p", "-bf", "0", "-g", gop, "-keyint_min", gop, "-sc_threshold", "0", ...quality],
    ...["-movflags", `frag_keyframe+${pieces}`, "video.mp4"],
    ...(more ? ["-map", "0:v", "-vf", `scale=${more.width}:${more.height}`, "-r", String(more.fps), "-frames:v", String(seconds * more.fps), "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8", "-row-mt", "1", "-threads", "4", "-pix_fmt", "yuv420p", "-g", String(every * more.fps), "-crf", "45", "-b:v", "0", "-dash", "1", "-cues_to_front", "1", "more.webm"] : []),
    ...tracks.flatMap((_, i) => ["-map", `${i + 1}:a`, "-c:a", "aac", "-b:a", `${sound.bitrate ?? 128}k`, ...(sound.coder ? ["-aac_coder", sound.coder] : []), "-threads", "4", "-movflags", pieces, "-frag_duration", String(sound.every * 1e6), `audio-${i}.mp4`]),
  ];
}

/** The clip's folder. Its name carries the recipe, so a changed one is made anew. */
function made(name) {
  const args = ffmpegArguments(RECIPES[name]);
  const dir = path.join(MEDIA, `${name}-${sha(args.join(" ")).toString("hex").slice(0, 8)}`);
  if (fs.existsSync(dir)) return dir;
  // Several tests may want it at once: each makes its own, the first one stays.
  const mine = `${dir}.${process.pid}`;
  fs.mkdirSync(mine, { recursive: true });
  try {
    execFileSync("ffmpeg", args, { cwd: mine, stdio: ["ignore", "ignore", "inherit"] });
    fs.renameSync(mine, dir);
  } catch (error) {
    fs.rmSync(mine, { recursive: true, force: true });
    if (!fs.existsSync(dir)) throw error;
  }
  return dir;
}

// --- Describing them ---------------------------------------------------------------

const sha = (text) => createHash("sha256").update(text).digest();
const stamp = (text) => String(1_700_000_000_000_000 + (sha(text).readUIntBE(0, 6) % 1_000_000_000_000));

/** How the page names a sound track: key/value pairs in protobuf, in base64. */
function xtags(pairs) {
  return Buffer.concat(Object.entries(pairs).map(([key, value]) => field(1, Buffer.concat([field(1, key), field(2, value)])))).toString("base64url");
}

/**
 * The ustreamer config: about 2 KB for nobody but the server, others for every
 * video. One client that works (eiler2005's) looks the formats' ids up in it,
 * at 1.6, because the page may have older ones. So here they are; the rest is noise.
 */
function config(videoId, formats) {
  const ids = formats.map(({ itag, lastModified, xtags: tags }) => field(6, Buffer.concat([field(1, itag), field(2, BigInt(lastModified)), ...(tags ? [field(3, tags)] : [])])));
  const known = field(1, Buffer.concat(ids));
  const noise = Buffer.concat(Array.from({ length: 65 }, (_, i) => sha(`config ${videoId} ${i}`)));
  return new Uint8Array(Buffer.concat([known, field(3, noise.subarray(0, 2048 - known.length))]));
}

/** What the page says about a track that is on disk. */
function fromDisk(file) {
  const { init, index, segments } = segmentsOf({ file });
  const size = segments.at(-1).end;
  const ms = segments.at(-1).startMs + segments.at(-1).durationMs;
  const bitrate = Math.round((size * 8000) / ms);
  // The page counts both ends in, unlike segmentsOf().
  const range = ({ start, end }) => ({ start: String(start), end: String(end - 1) });
  return { bitrate: Math.round(bitrate * 1.2), averageBitrate: bitrate, contentLength: String(size), approxDurationMs: String(ms), initRange: range({ start: 0, end: index.start }), indexRange: range({ start: index.start, end: init.end }), file };
}

/** The codec as the file itself names it, such as avc1.42c01e. */
function avc(file) {
  const data = fs.readFileSync(file);
  const at = data.indexOf("avcC") + 5;
  return `avc1.${data.subarray(at, at + 3).toString("hex")}`;
}

function describe(name) {
  const recipe = RECIPES[name];
  const { videoId, title, seconds, width, height, itag, lines, fps = 30, more } = recipe;
  const dir = made(name);
  const tall = height > width;
  const common = (n) => ({ lastModified: stamp(`${videoId} ${n}`), approxDurationMs: String(seconds * 1000), projectionType: "RECTANGULAR" });
  // On the page's list, but not on the server's disk: `file` is null.
  const missing = (bitrate) => ({ bitrate, averageBitrate: bitrate, contentLength: String(Math.round((bitrate / 8) * seconds)), file: null });

  const video = (n, mimeType, height_, rest) => {
    const long = Math.round((height_ * 16) / 9 / 2) * 2;
    return { itag: n, mimeType, width: tall ? height_ : long, height: tall ? long : height_, fps, quality: height_ > 720 ? "hd1080" : height_ > 360 ? "hd720" : height_ > 240 ? "medium" : "small", qualityLabel: `${height_}p`, ...common(n), ...rest };
  };
  const audio = (n, mimeType, track, rest) => {
    const { hz, xtags: pairs, ...named } = track;
    return { itag: n, mimeType, audioQuality: "AUDIO_QUALITY_MEDIUM", audioSampleRate: n === 140 ? "44100" : "48000", audioChannels: 2, ...common(n), ...named, ...(pairs && { xtags: xtags(pairs) }), ...rest, ...(rest.file && { hz }) };
  };

  const file = path.join(dir, "video.mp4");
  const formats = [
    ...(more ? [video(more.itag, 'video/webm; codecs="vp9"', more.lines, { width: more.width, height: more.height, fps: more.fps, ...fromDisk(path.join(dir, "more.webm")) })] : []),
    video(248, 'video/webm; codecs="vp9"', 1080, missing(2_500_000)),
    video(399, 'video/mp4; codecs="av01.0.08M.08"', 1080, missing(1_700_000)),
    video(itag, `video/mp4; codecs="${avc(file)}"`, lines, fromDisk(file)),
    video(243, 'video/webm; codecs="vp9"', 360, missing(400_000)),
    ...(itag === 160 ? [] : [video(133, 'video/mp4; codecs="avc1.4d4015"', 240, missing(240_000))]),
    ...tracksOf(recipe).map((track, i) => audio(140, 'audio/mp4; codecs="mp4a.40.2"', track, fromDisk(path.join(dir, `audio-${i}.mp4`)))),
    ...tracksOf(recipe).map((track) => audio(251, 'audio/webm; codecs="opus"', track, missing(130_000))),
    // The highest bitrate of all, so that whoever goes by that falls for them.
    ...(recipe.dubs ? [] : TWINS.map((twin) => audio(140, 'audio/mp4; codecs="mp4a.40.2"', twin, missing(160_000)))),
  ];
  return { name, videoId, title, seconds, config: config(videoId, formats), formats };
}

const described = new Map();
/** `name`: one of CLIPS. Makes the media if it is not there yet. */
export function clip(name) {
  if (!Object.hasOwn(RECIPES, name)) throw new Error(`No clip "${name}": there are ${CLIPS.join(", ")}`);
  if (!described.has(name)) described.set(name, describe(name));
  return described.get(name);
}

/** Every clip somebody in this process has asked for: those the server can play. */
export const knownClips = () => [...described.values()];

// --- Reading the files ----------------------------------------------------------------

/** The boxes of an MP4 file between two places, without looking into them. */
function* boxes(data, start = 0, end = data.length) {
  while (start < end) {
    const size = data.readUInt32BE(start);
    if (size < 8 || start + size > end) throw new Error(`No box at ${start}`);
    yield { type: data.toString("latin1", start + 4, start + 8), start, end: start + size };
    start += size;
  }
}

/** The first box along a path of names, such as "traf/tfdt", inside another. */
function inside(data, box, names) {
  for (const name of names.split("/")) {
    box = [...boxes(data, box.start + 8, box.end)].find((b) => b.type === name);
    if (!box) throw new Error(`No ${name} in there`);
  }
  return box;
}

/** What the index says: how large and how long each segment is. */
function readIndex(data, box) {
  const wide = data[box.start + 8] === 1; // version 1 has 64-bit times
  const timescale = data.readUInt32BE(box.start + 16);
  const earliest = wide ? Number(data.readBigUInt64BE(box.start + 20)) : data.readUInt32BE(box.start + 20);
  const first = wide ? Number(data.readBigUInt64BE(box.start + 28)) : data.readUInt32BE(box.start + 24);
  let at = box.start + (wide ? 36 : 28);
  const count = data.readUInt16BE(at + 2);
  at += 4;
  const entries = Array.from({ length: count }, (_, i) => ({ size: data.readUInt32BE(at + i * 12) & 0x7fffffff, ticks: data.readUInt32BE(at + i * 12 + 4) }));
  return { timescale, earliest, first: box.end + first, entries };
}

/** The parts of a WebM file between two places: { id, start, data, end }. */
function* elements(data, start, end) {
  // The first byte's leading zeros say how many bytes a number has. An id keeps that mark, a size doesn't.
  const number = (at, id) => {
    const length = Math.clz32(data[at]) - 23;
    const rest = data.subarray(at + 1, at + length);
    return { value: rest.reduce((sum, byte) => sum * 256 + byte, id ? data[at] : data[at] & (0xff >> length)), end: at + length };
  };
  while (start < end) {
    const id = number(start, true);
    const size = number(id.end);
    yield { id: id.value, start, data: size.end, end: size.end + size.value };
    start = size.end + size.value;
  }
}

/** The same as segmentsOf(), of a WebM file: every cluster is a segment, and all in front of the first one is the start. */
function clustersOf(file, data) {
  const [, segment] = elements(data, 0, data.length);
  const parts = [...elements(data, segment.data, segment.end)];
  const index = parts.find((p) => p.id === 0x1c53bb6b); // Cues
  const clusters = parts.filter((p) => p.id === 0x1f43b675);
  if (segment.end !== data.length || !index || parts.indexOf(index) > parts.indexOf(clusters[0]) || parts.at(-1) !== clusters.at(-1)) throw new Error(`${file}: not laid out like YouTube's`);
  const value = (part, id) => {
    const { data: from, end } = [...elements(data, part.data, part.end)].find((p) => p.id === id);
    return data.subarray(from, end);
  };
  const length = value(parts.find((p) => p.id === 0x1549a966), 0x4489); // Info, Duration: a float
  const total = length.length === 8 ? length.readDoubleBE() : length.readFloatBE();
  const starts = [...clusters.map((c) => value(c, 0xe7)).map((t) => t.readUIntBE(0, t.length)), Math.round(total)];
  const segments = clusters.map(({ start, end }, i) => ({ number: i + 1, start, end, startMs: starts[i], durationMs: starts[i + 1] - starts[i], startTicks: starts[i], durationTicks: starts[i + 1] - starts[i] }));
  return { init: { start: 0, end: clusters[0].start }, index: { start: index.start, end: index.end }, timescale: 1000, segments };
}

const read = new Map(); // file -> its segments
/**
 * Where everything lies in a format's file, and when it plays. `end` is the
 * byte after the last one, so data.subarray(start, end) is the segment. The
 * index is taken at its word only after every segment agreed with it.
 */
export function segmentsOf({ file }) {
  if (read.has(file)) return read.get(file);
  const data = fs.readFileSync(file);
  if (file.endsWith(".webm")) {
    read.set(file, clustersOf(file, data));
    return read.get(file);
  }
  const all = [...boxes(data)];
  const box = all.find((b) => b.type === "sidx");
  const { timescale, earliest, first, entries } = readIndex(data, box);
  const ms = (ticks) => Math.floor((ticks * 1000) / timescale);
  const segments = [];
  let start = first;
  let ticks = earliest;
  for (const { size, ticks: length } of entries) {
    const moof = all.find((b) => b.start === start);
    if (moof?.type !== "moof") throw new Error(`${file}: segment ${segments.length + 1} does not start at ${start}`);
    const tfdt = inside(data, moof, "traf/tfdt");
    const time = data[tfdt.start + 8] === 1 ? Number(data.readBigUInt64BE(tfdt.start + 12)) : data.readUInt32BE(tfdt.start + 12);
    if (time !== ticks) throw new Error(`${file}: segment ${segments.length + 1} is at ${time}, the index says ${ticks}`);
    // Up to where the next one starts: no sum of these ever drifts away from the start times.
    segments.push({ number: segments.length + 1, start, end: start + size, startMs: ms(ticks), durationMs: ms(ticks + length) - ms(ticks), startTicks: ticks, durationTicks: length });
    start += size;
    ticks += length;
  }
  if (earliest !== 0 || start !== data.length) throw new Error(`${file}: init and segments are not the whole file`);
  const result = { init: { start: 0, end: first }, index: { start: box.start, end: box.end }, timescale, segments };
  read.set(file, result);
  return result;
}
