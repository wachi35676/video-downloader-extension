// Which files to ask for, out of the list that the page's player has. The
// choice is the same as the first way's: this only puts the player's own words
// into those of youtube-formats.js, which are youtubei.js's.

import { fields } from "../../../extension/youtube-token.js";
import { allProtected, chooseFormats, isH264 } from "../youtube-formats.js";
import { NotThisWay, Unplayable } from "../youtube-status.js";
import { read } from "./wire.js";

/** What `xtags` says about a file, such as { acont: "original", lang: "en" } or { drc: "1" }. */
export function tagsOf(xtags = "") {
  const base64 = decodeURIComponent(xtags).replace(/-/g, "+").replace(/_/g, "/");
  const message = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const text = (bytes) => new TextDecoder().decode(bytes);
  const pairs = Array.from(fields(message), ([, pair]) => read(pair));
  return Object.fromEntries(pairs.map((pair) => [text(pair[1]), text(pair[2])]));
}

function asFormat(f) {
  const tags = tagsOf(f.xtags);
  const is = (kind) => !!f.mimeType?.startsWith(`${kind}/`);
  return {
    page: f,
    url: "none is needed: a file is asked for by its id",
    mime_type: f.mimeType ?? "",
    has_video: is("video"),
    has_audio: is("audio"),
    width: f.width,
    height: f.height,
    quality_label: f.qualityLabel,
    fps: f.fps,
    audio_channels: f.audioChannels,
    bitrate: f.bitrate,
    content_length: Number(f.contentLength) || 0,
    approx_duration_ms: Number(f.approxDurationMs) || 0,
    target_duration_sec: f.targetDurationSec,
    drm_families: f.drmFamilies,
    is_type_otf: f.type === "FORMAT_STREAM_TYPE_OTF",
    color_info: { transfer_characteristics: f.colorInfo?.transferCharacteristics },
    // The names of sound tracks are in the person's language here, so
    // "original" has to come from the tags.
    audio_track: f.audioTrack && { display_name: tags.acont === "original" ? "original" : f.audioTrack.displayName, audio_is_default: f.audioTrack.audioIsDefault },
    is_drc: !!f.isDrc || tags.drc === "1",
    is_vb: !!f.isVb || tags.vb === "1",
    is_sr: tags.sr === "1",
    is_dubbed: tags.acont === "dubbed",
    is_auto_dubbed: tags.acont === "dubbed-auto",
    is_descriptive: tags.acont === "descriptive",
    is_secondary: tags.acont === "secondary",
  };
}

/** The files to save, picture first: [{ id, kind, trackId, size, bitrate }], as Track (session.js) wants them. `list` is the player's `adaptiveFormats`. */
export function choose(list, quality, seconds) {
  const all = list.map(asFormat);
  const chosen = chooseFormats(all, quality, seconds);
  if (!chosen) throw allProtected(all) ? new Unplayable("errDrm") : new NotThisWay("nothing of what the player has will do");
  // A click on the video wants a file that plays everywhere. The other way has one.
  if (!quality.maxLines && chosen.video && !isH264(chosen.video)) throw new NotThisWay("no H.264 on offer");
  return [chosen.video, chosen.audio].filter(Boolean).map(({ page, content_length, bitrate, has_video }) => ({
    id: { itag: page.itag, lastModified: String(page.lastModified), xtags: page.xtags ?? "" },
    kind: has_video ? "video" : "audio",
    trackId: page.audioTrack?.id,
    size: content_length,
    bitrate,
  }));
}
