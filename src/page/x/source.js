// Which video is in this element, and how can it be saved?

import { keyOf, optionsFrom, pictureOf } from "./addresses.js";
import { belongsTo, playerOf, postAround, shownIn } from "./player.js";
import { fromStore, storeAround } from "./store.js";
import { titleFrom } from "./title.js";

/** The Source (docs/on-video-button.md) of a <video>, or null when it is not certain. */
export function sourceFor(video, library) {
  const player = [playerOf(video)].find((p) => p && belongsTo(p, video));
  const key = player?.key ?? shownIn(video) ?? library.videoWithPicture(pictureOf(video.poster))?.key;
  if (!key) return null;

  if (!library.video(key) || (player?.post && !library.post(player.post))) {
    const store = storeAround(video);
    if (store) library.add(fromStore(store, key, player?.post));
  }
  const known = library.video(key);

  // An address that names another video is never offered, whoever gave it.
  const addresses = [...(known?.addresses ?? []), ...(player?.addresses ?? [])].filter(({ url }) => [null, key].includes(keyOf(url)));
  const options = optionsFrom(addresses);
  if (!options.length) return null;

  // The video may be in several posts: the one on screen gives the name.
  const posts = known?.posts ?? new Set();
  const around = postAround(video);
  const post = [player?.post, posts.has(around) ? around : null, ...posts].map(library.post).find(Boolean);
  return {
    id: `x:${known?.id ?? key}`,
    title: titleFrom({ name: post?.name ?? player?.name, text: post?.text ?? player?.text, id: post?.id ?? player?.post ?? known?.id ?? key }),
    duration: known?.seconds ?? player?.seconds,
    options,
    ...((key.startsWith("gif/") || player?.gif) && { silent: true }),
  };
}
