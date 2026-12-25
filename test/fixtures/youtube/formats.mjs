// Format lists in the shape of InnerTube's player replies, written by hand
// from the public itag table: no addresses, no signatures, nobody's data.
//
// xtags is how a reply says what a sound track is: a protobuf list of
// key/value pairs, in base64.

import { Misc } from "youtubei.js/web";

const xtags = (pairs) =>
  Buffer.concat(
    Object.entries(pairs).map(([key, value]) => {
      const field = (n, text) => Buffer.concat([Buffer.from([(n << 3) | 2, text.length]), Buffer.from(text)]);
      const pair = Buffer.concat([field(1, key), field(2, value)]);
      return Buffer.concat([Buffer.from([10, pair.length]), pair]);
    })
  ).toString("base64url");

const H264 = 'video/mp4; codecs="avc1.640028"';
const VP9 = 'video/webm; codecs="vp9"';
const AV1 = 'video/mp4; codecs="av01.0.12M.08"';
const AAC = 'audio/mp4; codecs="mp4a.40.2"';
const OPUS = 'audio/webm; codecs="opus"';

/** `seconds` and `stamp` make the list one particular video's. */
export function formatsOf({ seconds = 37, stamp = "1700000000000000", tall = true, top = 2160, dubs = false, h264 = true, dash = true, sr = false, hdr = false, drm = false, otf = false, muxed = true, surround = false } = {}) {
  const raw = [];
  const common = { lastModified: stamp, approxDurationMs: String(seconds * 1000), signatureCipher: "s=x&sp=sig&url=https%3A%2F%2Frr1.googlevideo.com%2Fvideoplayback%3Fc%3DMWEB", ...(drm && { drmFamilies: ["WIDEVINE"] }) };
  const video = (itag, mimeType, lines, bitrate, more = {}) => {
    const long = Math.round((lines * 16) / 9 / 2) * 2;
    raw.push({ ...common, itag, mimeType, width: tall ? lines : long, height: tall ? long : lines, qualityLabel: `${lines}p`, fps: 30, bitrate, contentLength: String(Math.round((bitrate / 8) * seconds)), ...more });
  };
  const audio = (itag, mimeType, bitrate, more = {}) => raw.push({ ...common, itag, mimeType, bitrate, audioQuality: "AUDIO_QUALITY_MEDIUM", audioSampleRate: "44100", contentLength: String(Math.round((bitrate / 8) * seconds)), ...more });

  if (muxed) video(18, 'video/mp4; codecs="avc1.42001E, mp4a.40.2"', 360, 500_000, { audioQuality: "AUDIO_QUALITY_LOW", audioSampleRate: "44100" });
  if (dash) {
    for (const [lines, vp9, av1, bitrate] of [[2160, 313, 401, 18_000_000], [1440, 271, 400, 9_000_000]]) {
      if (lines > top) continue;
      video(vp9, VP9, lines, bitrate);
      video(av1, AV1, lines, bitrate * 0.7);
      if (hdr) video(337, 'video/webm; codecs="vp9.2"', lines, bitrate * 1.3, { fps: 60, colorInfo: { transferCharacteristics: "COLOR_TRANSFER_CHARACTERISTICS_SMPTEST2084" } });
    }
    for (const [lines, avc, vp9, bitrate] of [[1080, 137, 248, 3_900_000], [720, 136, 247, 1_300_000], [480, 135, 244, 1_000_000], [360, 134, 243, 630_000]]) {
      if (lines > top) continue;
      if (h264) video(avc, H264, lines, bitrate, otf ? { type: "FORMAT_STREAM_TYPE_OTF" } : {});
      video(vp9, VP9, lines, bitrate * 1.2);
    }
    if (sr) video(1137, H264, 1080, 4_000_000, { xtags: xtags({ sr: "1" }) });
    const tracks = dubs
      ? [["dubbed-auto", "ur", "Urdu", true], ["original", "en", "English original", false], ["dubbed-auto", "es", "Spanish", false], ["descriptive", "en", "English descriptive", false]]
      : [null];
    for (const track of tracks) {
      const more = track ? { xtags: xtags({ acont: track[0], lang: track[1] }), audioTrack: { id: `${track[1]}.4`, displayName: track[2], audioIsDefault: track[3] } } : {};
      audio(140, AAC, 130_000, more);
      audio(251, OPUS, 160_000, more);
      if (surround) audio(258, AAC, 388_000, { ...more, audioChannels: 6 });
      if (!track) audio(140, AAC, 131_000, { isDrc: true, xtags: xtags({ drc: "1" }) });
    }
  }
  return raw;
}

/** The same list the way the engine gets it, from youtubei.js. */
export const parsed = (options) => formatsOf(options).map((f) => new Misc.Format(f));
