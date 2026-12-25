// The PO token of YouTube's own player, read out of the requests it makes.
//
// The token is made for one video: with another video's, the download breaks
// off after a megabyte or two. The feed loads the next Shorts ahead, so the
// newest request is often a neighbour's. But each request also names the exact
// files its player wants, by itag and time of encoding, and those two together
// belong to one video only.

import { VideoPlaybackAbrRequest } from "googlevideo/protos";

// Until its real token is ready the player sends a short stand-in, which is
// served for the first megabyte or two. A real one has over a hundred bytes.
const REAL = 60;

const fileKey = (itag, lastModified) => `${itag}:${lastModified}`;

/** One request body (base64) -> { token, real, files } or null. */
export function readBody(base64) {
  try {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const m = VideoPlaybackAbrRequest.decode(bytes);
    const token = m.streamerContext?.poToken;
    if (!token?.length) return null;
    const ids = [...m.selectedFormatIds, ...m.preferredVideoFormatIds, ...m.preferredAudioFormatIds, ...m.bufferedRanges.map((r) => r.formatId)];
    return {
      token: btoa(String.fromCharCode(...token)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
      real: token.length >= REAL,
      files: new Set(ids.filter((f) => f?.itag && f.lastModified).map((f) => fileKey(f.itag, f.lastModified))),
    };
  } catch {
    return null; // not a request of the kind we know
  }
}

/**
 * The token for the video that has these `formats` (youtubei.js Formats), from
 * the player's request bodies, oldest first: { token, real } or null. A real
 * token beats a stand-in, a newer one an older one.
 */
export function tokenFor(bodies = [], formats = []) {
  const files = new Set(formats.map((f) => fileKey(f.itag, f.last_modified_ms)));
  let best = null;
  for (const body of bodies) {
    const read = readBody(body);
    if (!read || ![...read.files].some((f) => files.has(f))) continue;
    if (!best || read.real >= best.real) best = { token: read.token, real: read.real };
  }
  return best;
}
