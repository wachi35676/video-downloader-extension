// The answer to a click: where the files are, best first, and what to call them.

import { bestPair, linesOf } from "./manifest.js";
import { titleOf } from "./post.js";

// The browser downloads a whole file by itself, at once; a picture and a sound
// have to be fetched and joined, which takes about a second. A picture with at
// least this many times the lines is worth that: 1080 instead of 720, but not
// 720 instead of 640.
const MUCH_SHARPER = 1.3;

/** Lines of a whole file. Where the data does not say, its address does: efg holds "….C3.720.dash_baseline_1_v1". */
function linesOfFile(file) {
  if (linesOf(file)) return linesOf(file);
  try {
    const { vencode_tag } = JSON.parse(atob(new URL(file.url).searchParams.get("efg").replaceAll(" ", "+")));
    return Number(vencode_tag.match(/\.(\d{3,4})\./)?.[1]) || 0;
  } catch {
    return 0;
  }
}

export function toSource({ site, id, files, manifest, live, post, video }) {
  const duration = manifest?.duration ?? post.duration ?? (Number.isFinite(video.duration) ? video.duration : undefined);
  const silent = post.hasSound !== true && (post.hasSound === false || !!manifest) && !manifest?.audio.length;

  const options = [...new Map(files.map((file) => [file.url, file])).values()]
    .toSorted((a, b) => linesOfFile(b) - linesOfFile(a))
    .map(({ url, width, height }) => ({ kind: "file", url, width, height }));
  const { video: picture, audio: sound, everywhere } = manifest ? bestPair(manifest) : {};
  if (picture && (sound || silent)) {
    const joined = {
      kind: "media",
      url: picture.url, // the worker tells jobs apart by it
      candidates: sound ? [picture.url, sound.url] : [picture.url],
      duration,
      width: picture.width,
      height: picture.height,
      bitrate: picture.bitrate + (sound?.bitrate ?? 0),
      codec: [picture.codec, sound?.codec].filter(Boolean).join(", "),
    };
    const known = options.length ? linesOfFile(options[0]) : 0;
    options.splice(known && everywhere && linesOf(picture) >= known * MUCH_SHARPER ? 0 : options.length, 0, joined);
  }
  if (live) options.push({ kind: "stream", url: live });
  if (!options.length) return null;
  return { id: `${site}:${id ?? new URL(options[0].url).pathname.split("/").pop()}`, title: titleOf({ ...post, id }), duration, ...(silent && { silent }), options };
}
