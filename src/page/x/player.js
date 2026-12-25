// Which video is in this element? The element's still picture says it: its
// address has the video's number in it, unless the author chose the picture.
// X's own player says it too: it draws every video with one component, in feeds,
// posts and quotes, the full-size viewer, cards and broadcasts alike, and that
// component's props name the video and the post.

import { fromReact } from "../react.js";
import { keyOf, pictureOf } from "./addresses.js";

const text = (value) => (typeof value === "string" && value ? value : undefined);

/** What the player around this element was told, or null. */
export function playerOf(video) {
  return fromReact(video, ({ content, poster, progressiveSrc, src }) => {
    if (!content || typeof content !== "object" || !(text(content.contentId) ?? text(content.mediaAssetUrl))) return null;
    const addresses = [progressiveSrc, src, content.mediaAssetUrl].filter(text).map((url) => ({ url }));
    return {
      key: addresses.map((a) => keyOf(a.url)).find(Boolean) ?? text(content.contentId),
      gif: content.contentType === "gif",
      post: text(content.tweetId),
      seconds: content.durationMs / 1000 || undefined,
      name: text(content.displayMetadata?.artist),
      text: text(content.displayMetadata?.title),
      poster: text(poster),
      addresses,
    };
  });
}

/** The number in the link of the post around this element; null when there is none, or more than one. */
export function postAround(video) {
  const article = video.closest("article");
  if (!article) return /\/status\/(\d+)/.exec(location.pathname)?.[1] ?? null; // the viewer
  const links = [...article.querySelectorAll('a[href*="/status/"]')].filter((a) => a.closest("article") === article);
  const numbers = new Set(links.map((a) => /\/status\/(\d+)/.exec(a.getAttribute("href"))?.[1]).filter(Boolean));
  return numbers.size === 1 ? [...numbers][0] : null;
}

const playing = (video) => keyOf(video.currentSrc || video.src);

// React's data alone is not enough: what the element itself shows has to say
// the same.
function agree(player, video) {
  const shown = keyOf(video.poster);
  if (shown) return player.key === shown || keyOf(player.poster) === shown;
  if (video.poster) return !!player.poster && (player.poster === video.poster || (pictureOf(player.poster) ?? 0) === pictureOf(video.poster));
  return player.key === playing(video) || (!!player.post && player.post === postAround(video));
}

/**
 * The video in this element, `{ key, player }`, or null when it is not certain.
 * The file being played proves little: an ad before the video plays in the same
 * element. It counts when there is no still picture and no player.
 */
export function identify(video, library) {
  const player = playerOf(video);
  if (player && agree(player, video)) return { key: player.key, player };
  let key = keyOf(video.poster);
  if (!key && video.poster) key = library.videoWithPicture(pictureOf(video.poster))?.key;
  if (!key && !video.poster && !player) key = playing(video);
  return key ? { key, player: null } : null;
}
