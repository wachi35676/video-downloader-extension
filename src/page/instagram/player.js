// What stands around one <video> on Instagram and Threads.
//
// Both sites draw their videos with Meta's own player. The components above the
// element hold what that player was given: the video's id, the address of the
// whole file and the DASH manifest. Further up are the stores the page's posts
// are in. Nothing is matched by the components' names or by how far up they
// are: those differ from surface to surface.

import { fromReact } from "../react.js";
import { readManifest } from "./manifest.js";
import { isPost } from "./post.js";

/** Every text in a player's data, which looks different for each kind of player. */
const texts = (value, depth = 3) => {
  if (typeof value === "string") return [value];
  return value && typeof value === "object" && depth ? Object.values(value).flatMap((v) => texts(v, depth - 1)) : [];
};

/**
 * @returns {{
 *   id: string | null,         the video's own id
 *   files: { url: string }[],  whole files, best first
 *   manifest: object | null,   see manifest.js
 *   live: string | null,       the address of a manifest: a live video
 *   posts: object[],           posts among the props, as an embed has them
 *   relay: Set<object>, redux: Set<object>
 * }}
 */
export function lookAround(video) {
  let id = null;
  let given = null;
  const posts = [];
  const relay = new Set();
  const redux = new Set();
  fromReact(
    video,
    (props) => {
      id ??= (props.coreVideoPlayerMetaData ?? props).videoFBID ?? null;
      if (Array.isArray(props.implementations)) given ??= texts(props.implementations.map((player) => player?.data));
      for (const value of Object.values(props)) if (value && typeof value === "object" && isPost(value)) posts.push(value);
      const environment = props.environment ?? props.value?.environment;
      if (typeof environment?.getStore === "function") relay.add(environment);
      const store = props.store ?? props.value?.store;
      if (typeof store?.getState === "function") redux.add(store);
      return null; // on to the top: the stores are there
    },
    Infinity
  );
  given ??= [];
  return {
    id: id && String(id),
    files: [...new Set(given.filter((text) => /^https:\/\/[^?#]+\.mp4(\?|$)/.test(text)))].map((url) => ({ url })),
    manifest: readManifest(given.find((text) => /<MPD\b/.test(text))),
    live: given.find((text) => /^https:\/\/[^?#]+\.mpd(\?|$)/.test(text)) ?? null,
    posts,
    relay,
    redux,
  };
}
