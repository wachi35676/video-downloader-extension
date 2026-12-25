// Which of a stream's versions to save.
//
// The files are for sending to people, and many chat apps play H.264 picture
// with AAC sound and nothing else. So a version like that wins over one with
// more lines or more bits, unless the person asked for that many lines.

const VIDEO_CODECS = [
  [/^avc[1-4]/i, "avc"],
  [/^(hvc1|hev1)/i, "hevc"],
  [/^vp0?9/i, "vp9"],
  [/^av01/i, "av1"],
  [/^vp0?8/i, "vp8"],
  [/^(dvh1|dvhe|dvav|dva1|dav1)/i, "dolby"],
];
const AUDIO_CODECS = [
  [/^mp4a\.40\.42/i, "xhe-aac"], // few players have it, though it says AAC
  [/^(mp4a\.(6b|69|40\.34)|mp3)/i, "mp3"],
  [/^mp4a/i, "aac"],
  [/^ac-3/i, "ac3"],
  [/^ec-3/i, "eac3"],
  [/^opus/i, "opus"],
  [/^flac/i, "flac"],
  [/^vorbis/i, "vorbis"],
];

// Best first; a version that does not say comes right after the best.
const VIDEO_ORDER = ["avc", null, "hevc", "vp9", "av1", "vp8", "dolby"];
const AUDIO_ORDER = ["aac", null, "mp3", "xhe-aac", "ac3", "eac3", "opus", "flac", "vorbis"];

/** "avc1.640028,mp4a.40.2" -> { video: "avc", audio: "aac" }; null: not said. */
export function codecsOf(text) {
  const found = { video: null, audio: null };
  // Two or three are named. A list without end would cost seconds.
  for (const codec of (text ?? "").slice(0, 200).split(",").map((c) => c.trim())) {
    found.video ??= VIDEO_CODECS.find(([p]) => p.test(codec))?.[1] ?? null;
    found.audio ??= AUDIO_CODECS.find(([p]) => p.test(codec))?.[1] ?? null;
  }
  return found;
}

export const videoRank = (codec) => (VIDEO_ORDER.indexOf(codec) + VIDEO_ORDER.length + 1) % (VIDEO_ORDER.length + 1);
export const audioRank = (codec) => (AUDIO_ORDER.indexOf(codec) + AUDIO_ORDER.length + 1) % (AUDIO_ORDER.length + 1);

// A video's lines: its shorter side ("1080p" also for 1080x1920 portrait).
export const linesOf = ({ width, height }) => (width && height ? Math.min(width, height) : 0);

function byKeys(keys) {
  const known = new Map(); // item -> its keys, worked out once
  const keysOf = (item) => known.get(item) ?? known.set(item, keys(item)).get(item);
  return (a, b) => {
    const x = keysOf(a);
    const y = keysOf(b);
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i];
    return 0;
  };
}

/**
 * Versions of the picture, best first. Each has { width, height, bandwidth,
 * codecs, hdr }, whatever is known. `maxLines` is what the person asked for:
 * then more lines come before the codec.
 */
export function sortVersions(versions, { maxLines } = {}) {
  const asked = Number.isFinite(maxLines);
  // Encoders pad: "1080p" may be 1088 lines.
  const limit = asked ? maxLines * 1.05 : Infinity;
  return [...versions].sort(
    byKeys((v) => {
      const lines = linesOf(v);
      const { video, audio } = codecsOf(v.codecs);
      const over = lines > limit;
      return [
        over ? 1 : 0, // too big only when there is nothing smaller,
        over ? lines : 0, // and then the smallest
        asked ? -lines : 0,
        videoRank(video),
        audioRank(audio),
        v.hdr ? 1 : 0, // washed out wherever HDR is not understood
        -lines,
        -(v.bandwidth ?? 0),
      ];
    })
  );
}

/** A version without a picture. */
export function isSoundOnly(version) {
  const { video, audio } = codecsOf(version.codecs);
  return !version.width && !video && !!audio;
}

/**
 * Sound tracks, best first: the one the site plays by default, never the
 * described one for the blind unless there is no other. Each has { standard,
 * auto, described, name, language, codecs, bandwidth }, whatever is known, in
 * the manifest's order. `language` is what an earlier part was taken in.
 */
export function sortSounds(sounds, language = null) {
  const described = (s) => (s.described ? 1 : 0);
  const usual = (s) => [s.standard ? 0 : 1, /\boriginal\b/i.test(s.name ?? "") ? 0 : 1, s.auto ? 0 : 1];
  const [first] = [...sounds].sort(byKeys((s) => [described(s), language && s.language !== language ? 1 : 0, ...usual(s)]));
  // That one decides the language; within it, the codec and rate that suit best.
  return [...sounds].sort(
    byKeys((s) => [described(s), s.language === first.language ? 0 : 1, audioRank(codecsOf(s.codecs).audio), ...usual(s), -(s.bandwidth ?? 0)])
  );
}
