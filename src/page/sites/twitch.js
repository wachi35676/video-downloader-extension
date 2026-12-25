// Twitch: clips, on twitch.tv and shown on other sites (clips.twitch.tv/embed)
//
// Live streams and whole broadcasts are ordinary HLS, which the worker finds by
// itself. A clip is one MP4 file, and the player is at its address, so that
// would do as well. But Twitch plays newer clips in AV1, which many phones and
// chat apps cannot show. The answer that brings the player its files also has a
// list for older players, with the same clip in H.264.

import { findAll, watchReplies } from "../replies.js";
import { site } from "../site.js";

const clips = new Map(); // what Twitch has said about each clip, by its number

/** Different answers know different things about a clip: its files, its name, … */
export function learn(text, known = clips) {
  if (!text.includes('"Clip"')) return; // nearly all of them: the chat's, statistics
  for (const clip of findAll(JSON.parse(text), (o) => o.__typename === "Clip" && o.id)) {
    const about = known.get(clip.id) ?? {};
    known.set(clip.id, about);
    about.slug ??= clip.slug;
    about.title ??= clip.title;
    about.who ??= clip.broadcaster?.displayName;
    about.duration ??= clip.durationSeconds;
    if (!clip.playbackAccessToken) continue;
    const { value, signature } = clip.playbackAccessToken;
    about.slug ??= JSON.parse(value).clip_slug;
    about.key = `sig=${signature}&token=${encodeURIComponent(value)}`; // good for about a day
    about.files = [clip, ...(clip.assets ?? [])].flatMap((list) => list.videoQualities ?? []); // the older players' list first
  }
}

// …/<the clip's own id>/landscape/av1/720/index.mp4. The same clip in the shape
// of a phone is another file, cut differently: not what is in the player.
const folderOf = (address) => address.match(/^https:\/\/[^?#]+?\/(?:landscape|portrait)\//)?.[0];

/** The files with the picture that is `playing`, H.264 first, then by size. */
export function filesOf({ files, key }, playing) {
  const folder = folderOf(playing || files[0].sourceURL);
  const found = new Map();
  for (const { sourceURL, quality, width, height, videoCodec = "AVC" } of files) {
    if (folderOf(sourceURL) !== folder || found.has(sourceURL)) continue;
    const codec = videoCodec === "AVC" ? "h264" : videoCodec.toLowerCase();
    found.set(sourceURL, { kind: "file", url: `${sourceURL}?${key}`, width, height: height ?? Number(quality), codec });
  }
  const other = (file) => file.codec !== "h264";
  return [...found.values()].sort((a, b) => other(a) - other(b) || b.height - a.height);
}

site({
  name: "twitch",
  start() {
    watchReplies(
      (url) => url.startsWith("https://gql.twitch.tv/gql"),
      (text) => learn(text)
    );
  },
  resolve(video) {
    const playing = video.currentSrc.split("?")[0];
    // An embedded player may have no file yet. Its page's address names the clip.
    const slug = new URLSearchParams(location.search).get("clip") ?? location.pathname.match(/\/clip\/([\w-]+)/)?.[1];
    const clip = [...clips.values()].find(({ files, ...one }) => files?.some((f) => (playing ? f.sourceURL === playing : one.slug === slug)));
    if (!clip) return null; // live, or a whole broadcast
    return {
      id: `twitch:${clip.slug}`,
      title: [clip.who, clip.title].filter(Boolean).join(" - "),
      duration: Number.isFinite(video.duration) ? video.duration : clip.duration,
      options: filesOf(clip, playing),
    };
  },
});
