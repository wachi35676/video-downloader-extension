// The DASH manifests in Instagram's post data: one whole file per quality,
// picture and sound apart. Read as text, because the site may forbid turning
// strings into documents (Trusted Types) and would hear of the attempt.

const attributes = (tag) => Object.fromEntries([...tag.matchAll(/([\w:]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));

function seconds(duration) {
  const m = duration?.match(/^P(?:(\d+)D)?T(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/);
  return m ? Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0) : null;
}

/**
 * @typedef {{ url: string, codec: string, width: number, height: number, bitrate: number, dub: boolean }} Track
 * @returns {{ duration: number | null, video: Track[], audio: Track[] } | null}
 *   null when there is nothing to use: no manifest, a protected one, or one without whole files.
 */
export function readManifest(xml) {
  if (typeof xml !== "string" || !/<MPD\b/.test(xml) || /<ContentProtection\b/.test(xml)) return null;
  const tracks = { video: [], audio: [] };
  for (const [, set, inSet] of xml.matchAll(/<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/g)) {
    const dub = /<Role\b[^>]*value="dub"/.test(inSet);
    for (const [, tag, inside] of inSet.matchAll(/<Representation\b([^>]*)>([\s\S]*?)<\/Representation>/g)) {
      const url = inside.match(/<BaseURL[^>]*>\s*(https:[^<\s]+)/)?.[1].replaceAll("&amp;", "&");
      const a = { ...attributes(set), ...attributes(tag) };
      const kind = (a.mimeType ?? a.contentType)?.match(/^(video|audio)/)?.[1];
      if (url && kind) tracks[kind].push({ url, codec: a.codecs ?? "", width: Number(a.width) || 0, height: Number(a.height) || 0, bitrate: Number(a.bandwidth) || 0, dub });
    }
  }
  return tracks.video.length ? { duration: seconds(xml.match(/\bmediaPresentationDuration="([^"]+)"/)?.[1]), ...tracks } : null;
}

/** Lines of the picture, the way people say it: 720 for 720x1280 and for 1280x720. */
export const linesOf = ({ width, height }) => Math.min(width || 0, height || 0);

const best = (tracks, everywhere) =>
  tracks.toSorted(
    (a, b) => everywhere.test(b.codec) - everywhere.test(a.codec) || a.dub - b.dub || linesOf(b) - linesOf(a) || b.bitrate - a.bitrate
  )[0] ?? null;

// Some chat apps play nothing else.
const H264 = /^avc/i;
const AAC = /^mp4a/i;

/** The best picture and sound. H.264 and AAC win; `everywhere` says whether it is that. */
export function bestPair(manifest) {
  const [video, audio] = [best(manifest.video, H264), best(manifest.audio, AAC)];
  return { video, audio, everywhere: H264.test(video?.codec) && (!audio || AAC.test(audio.codec)) };
}
