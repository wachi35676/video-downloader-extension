// What X's own player was told: which video, for which post. It draws every
// video with one component, in feeds, posts and quotes, the full-size viewer,
// cards and broadcasts alike, and that component's props name both.

import { fromReact } from "../react.js";
import { keyOf, pictureOf } from "./addresses.js";

const text = (value) => (typeof value === "string" && value ? value : undefined);

/** The player around this element, or null. It may still be another video's: see belongsTo(). */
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

/**
 * Is this really the player of this element? React's data alone is not enough:
 * what the element itself shows has to say the same.
 */
export function belongsTo(player, video) {
  const shown = shownIn(video);
  if (shown) return player.key === shown || keyOf(player.poster) === shown;
  // A still picture chosen by the author, or a broadcast's: it has no video number, but is the same picture.
  if (video.poster) return !!player.poster && (player.poster === video.poster || (pictureOf(player.poster) ?? 0) === pictureOf(video.poster));
  return !!player.post && player.post === postAround(video);
}

/** The video the element names by itself, with its still picture or its own file. */
export const shownIn = (video) => keyOf(video.poster) ?? keyOf(video.currentSrc || video.src);
