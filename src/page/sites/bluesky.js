// Bluesky: bsky.app, and its posts shown on other sites (embed.bsky.app)
//
// A player's poster is the address of its own video but for the last part:
//   https://video.bsky.app/watch/<who>/<video>/thumbnail.jpg
//   https://video.bsky.app/watch/<who>/<video>/playlist.m3u8
// The element has it before anything is loaded. That tells the videos of a feed
// apart (the ones above were loaded too), and it is all there is in a post on
// another site until somebody presses play.

import { fromReact } from "../react.js";
import { findAll, watchReplies } from "../replies.js";
import { site } from "../site.js";

const VIDEO = /^(https:\/\/[\w.-]+\.bsky\.app\/(?:[^/?#]+\/)*([^/?#]+))\/(?:thumbnail\.jpg|playlist\.m3u8)(?:[?#]|$)/;

/** Who posted it, then what they wrote. `value`: a quoted post in Bluesky's own replies. */
export function nameOf(post) {
  const who = post?.author?.displayName?.trim() || post?.author?.handle;
  const what = (post?.record ?? post?.value)?.text?.trim();
  return [who, what].filter(Boolean).join(" - ");
}

/** What a post itself shows of this video, not a post that it quotes. */
const shownIn = (post, video) => [post?.embed, ...(post?.embeds ?? [])].flatMap((embed) => [embed, embed?.media]).find((embed) => embed?.cid === video);

/** The post in a reply of Bluesky's that shows this very video, not one that quotes it. */
export const postWith = (video, json) => findAll(json, (o) => o.author?.handle && shownIn(o, video))[0] ?? null;

let embedded = null; // the post that embed.bsky.app shows

site({
  name: "bluesky",
  start() {
    if (location.hostname !== "embed.bsky.app") return; // that page is not made with React
    watchReplies(
      (url) => url.includes("/xrpc/app.bsky.feed.getPost"),
      (text) => (embedded = JSON.parse(text))
    );
  },
  resolve(video) {
    const drawn = fromReact(video, ({ embed, post }) => (embed?.playlist && post?.author ? { embed, post } : null));
    const [, folder, id] = (video.poster || drawn?.embed.playlist || "").match(VIDEO) ?? [];
    if (!id) return null; // a GIF from elsewhere: a plain file
    const post = drawn?.post ?? postWith(id, embedded);
    const { presentation } = drawn?.embed ?? shownIn(post, id) ?? {};
    return {
      id: `bluesky:${id}`,
      title: nameOf(post),
      duration: Number.isFinite(video.duration) ? video.duration : undefined,
      options: [{ kind: "stream", url: `${folder}/playlist.m3u8`, silent: presentation === "gif" }],
    };
  },
});
