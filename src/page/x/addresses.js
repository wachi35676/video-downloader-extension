// What X's addresses say by themselves. All addresses of one video carry its
// number, and so does its still picture. Those of a GIF share a name instead:
//
//   video.twimg.com/amplify_video/2136230299503939584/vid/avc1/864x1080/Yu5i.mp4
//   pbs.twimg.com/amplify_video_thumb/2136230299503939584/img/VdbW.jpg
//   video.twimg.com/tweet_video/FooBar.mp4   pbs.twimg.com/tweet_video_thumb/FooBar.jpg
//
// This is what ties a player to its files: an address with another number is
// another video.

const VIDEO = /^https:\/\/[\w-]+\.twimg\.com\/(?:\w*video|dm_gif)(?:_thumb|_preview)?\/(\d+)\//;
const GIF = /^https:\/\/[\w-]+\.twimg\.com\/tweet_video(?:_thumb)?\/([\w-]+)/;
const GOES_UP = /\/(?:\.|%2e)/i; // "…/video/1/../2/…" is video 2, and none of X's addresses

/** The video an address belongs to: its number, "gif/<name>" for a GIF, or null. */
export function keyOf(url) {
  if (GOES_UP.test(url)) return null;
  const gif = GIF.exec(url)?.[1];
  return VIDEO.exec(url)?.[1] ?? (gif ? `gif/${gif}` : null);
}

/** A still picture's name, the same for every size and format it comes in. */
export const pictureOf = (url) => /^https:\/\/pbs\.twimg\.com\/([\w/-]+)/.exec(url)?.[1] ?? null;

const isFile = (url) => /\.mp4(?:[?#]|$)/.test(url);
const isStream = (url) => /\.m3u8(?:[?#]|$)/.test(url);

// The codec stands in front of the size, except in files from before 2023:
// those are H.264 too. All of them have AAC sound (or none).
//
// `silent`: X's data does not say which videos have no sound, but its files are
// always the whole video. So one without sound is right as it is, and there is
// no use in trying the others for it.
function describe({ url, bitrate }) {
  const [, codec = "avc1", width, height] = /\/vid\/(?:(\w+)\/)?(\d+)x(\d+)\//.exec(url) ?? [];
  return { kind: "file", url, width: Number(width) || undefined, height: Number(height) || undefined, bitrate: bitrate || undefined, codec, silent: true };
}

/**
 * Ways to save a video, best first: whole MP4 files, H.264 before anything
 * else, the biggest picture first; then the stream the page itself plays.
 */
export function optionsFrom(addresses) {
  const h264 = (o) => Number(/^avc/.test(o.codec));
  const pixels = (o) => (o.width ?? 0) * (o.height ?? 0);
  const unique = [...new Map(addresses.map((a) => [a.url, a])).values()];
  const files = unique.filter((a) => isFile(a.url)).map(describe);
  files.sort((a, b) => h264(b) - h264(a) || pixels(b) - pixels(a) || (b.bitrate ?? 0) - (a.bitrate ?? 0));
  return [...files, ...unique.filter((a) => isStream(a.url)).map(({ url }) => ({ kind: "stream", url }))];
}
