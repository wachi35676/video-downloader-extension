// How can the video in this element be saved?

import { keyOf, optionsFrom } from "./addresses.js";
import { identify, postAround } from "./player.js";
import { fromStore, postsFromState, storeAround } from "./store.js";
import { titleFrom } from "./title.js";

/** The Source (docs/on-video-button.md) of a <video>, or null when it is not certain. */
export function sourceFor(video, library) {
  let found = identify(video, library);
  if (!found || !library.video(found.key)) {
    // Also for a still picture of the author's own: only the post says whose it is.
    library.add(postsFromState(video));
    found = identify(video, library);
  }
  if (!found) return null;
  const { key, player } = found;

  if (!library.video(key) || (player?.post && !library.post(player.post))) {
    const store = storeAround(video);
    if (store) library.add(fromStore(store, key, player?.post));
  }
  const known = library.video(key);

  // An address that names another video is never offered, whoever gave it.
  const addresses = [...(player?.addresses ?? []), ...(known?.addresses ?? [])].filter(({ url }) => [null, key].includes(keyOf(url)));
  const options = optionsFrom(addresses);
  if (!options.length) return null;

  // The name comes from the post on screen, not from another one with the same video.
  const post = library.post(player?.post) ?? (player?.name ? player : postOf(video, known?.posts, library));
  return {
    id: `x:${known?.id ?? key}`,
    title: titleFrom({ name: post?.name ?? player?.name, text: post?.text ?? player?.text, id: post?.id ?? player?.post ?? known?.id ?? key }),
    duration: known?.seconds ?? player?.seconds,
    options,
    ...((key.startsWith("gif/") || player?.gif) && { silent: true }),
  };
}

/** The post the video was in; if it was in several, the one around the element. */
function postOf(video, posts = new Set(), library) {
  const around = postAround(video);
  return [posts.has(around) ? around : null, ...posts].map(library.post).find(Boolean);
}
