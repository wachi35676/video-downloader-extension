// Which of a video's formats to save.
//
// The files are for sending to people, and some chat apps play nothing but
// H.264 with AAC sound, so that is what a click on the video saves, at the
// best resolution YouTube has it in (1080p as a rule). Above that YouTube has
// only VP9 and AV1; those are for when the popup was asked for that very
// resolution. `f` is youtubei.js's Format.

/** A video's lines as YouTube counts them: "1080p" also for a 1080x1920 Short and for a wide film of 1920x804. */
export const linesOf = (f) => parseInt(f.quality_label, 10) || Math.min(f.width ?? 0, f.height ?? 0);
export const isH264 = (f) => /^video\/mp4.*\bavc[13]\./.test(f.mime_type);
const isAac = (f) => /\bmp4a\./.test(f.mime_type);
// Surround sound has the higher bitrate, but YouTube's own page plays stereo,
// and phones and chat apps often can't make anything of six channels.
const isStereo = (f) => !(f.audio_channels > 2);
const isHdr = (f) => /2084|B67/.test(f.color_info?.transfer_characteristics ?? "");
// Most formats are only for YouTube's own player now, and come without one.
const hasAddress = (f) => !!(f.url || f.signature_cipher || f.cipher);

// Sorts by the first of `keys` that tells two formats apart, higher first.
const by = (...keys) => (a, b) => {
  for (const key of keys) {
    const d = Number(key(b)) - Number(key(a));
    if (d) return d;
  }
  return 0;
};

// Automatic dubbing gives a video many sound tracks, and the "default" one can
// be a dub in the viewer's language. The original always wins, then tracks
// that say nothing about themselves.
function originality(f) {
  if (f.is_descriptive || f.is_secondary) return -2;
  if (f.is_dubbed || f.is_auto_dubbed) return -1;
  if (/\boriginal\b/i.test(f.audio_track?.display_name ?? "")) return 3;
  if (!f.audio_track) return 1;
  return f.audio_track.audio_is_default ? 2 : 0;
}

/**
 * The formats to download: `{ video, audio }`. `audio` is null when `video`
 * has sound in it already or there is none; `video` is null for sound only
 * (`audio` may then have a picture that is to be left out). null when nothing
 * fits. `maxLines` comes from the popup's quality menu. `canHave(f)`: is there
 * a way to get at this one?
 */
export function chooseFormats(all, { maxLines, audioOnly = false } = {}, seconds = 0, canHave = hasAddress) {
  // Not usable as one file: protected ones, ones only served in pieces (OTF,
  // live), and now and then an encode that broke off early.
  const usable = all.filter(
    (f) =>
      canHave(f) &&
      !f.drm_families?.length &&
      !f.is_type_otf &&
      !f.target_duration_sec &&
      !(seconds && f.approx_duration_ms && f.approx_duration_ms / 1000 < seconds / 2)
  );
  const audio = usable
    .filter((f) => f.has_audio && !f.has_video)
    // "Stable volume" and "voice boost" are altered sound.
    .sort(by(originality, (f) => !f.is_drc && !f.is_vb, isAac, isStereo, (f) => f.bitrate ?? 0))[0] ?? null;
  if (audioOnly) {
    const sound = audio ?? usable.filter((f) => f.has_audio).sort(by((f) => -(f.bitrate ?? 0)))[0];
    return sound ? { video: null, audio: sound } : null;
  }

  // Pictures made larger by software are no better than the original.
  const real = usable.filter((f) => f.has_video && !f.is_sr);
  const videos = real.length ? real : usable.filter((f) => f.has_video);
  if (!videos.length) return null;
  const best = by(isH264, (f) => !isHdr(f), (f) => f.fps ?? 0, (f) => !f.has_audio, (f) => f.bitrate ?? 0);
  let video;
  if (maxLines) {
    const fits = videos.filter((f) => linesOf(f) <= maxLines);
    const lines = fits.length ? Math.max(...fits.map(linesOf)) : Math.min(...videos.map(linesOf));
    video = videos.filter((f) => linesOf(f) === lines).sort(best)[0];
  } else {
    video = videos.sort(by(isH264, linesOf, (f) => !isHdr(f), (f) => f.fps ?? 0, (f) => !f.has_audio, (f) => f.bitrate ?? 0))[0];
  }
  return { video, audio: video.has_audio ? null : audio };
}

/** The lines of `chosen`, if YouTube has more for that `quality` but gives no address for it. Otherwise undefined. */
export function lesser(all, chosen, quality, seconds) {
  const wanted = chooseFormats(all, quality, seconds, () => true);
  if (chosen.video && linesOf(wanted.video) > linesOf(chosen.video)) return linesOf(chosen.video);
}

/** Why there is nothing to choose from: every format is protected. */
export const allProtected = (all) => all.length > 0 && all.every((f) => f.drm_families?.length);
