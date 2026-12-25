// Collects the videos and posts in whatever data X's pages have. It goes by the
// shape of an object, never by where it is, so one reader does for the home
// timeline, a profile, a post, search, messages and embedded posts, for X's
// app of today and the one before it, and for names not seen yet:
//
//   a video   anything with a list of `variants`, whose addresses name it
//   a post    anything with a number, a text and an author

import { keyOf, pictureOf } from "./addresses.js";

const MOST = 5000; // videos and posts remembered; one more than that ago is off the page

/** Could there be a video in this JSON? A quick look, for the many that have none. */
export const mayHaveVideo = (json) => json.includes("variants");

const text = (value) => (typeof value === "string" ? value : null);
const isRepost = (part) => !!(part?.retweeted_status_results ?? part?.retweeted_status_result ?? part?.retweeted_status);

function postIn(o) {
  const id = text(o.rest_id) ?? text(o.id_str);
  // details: today's app. legacy: the app before. The object itself: embedded posts and the old API.
  const said = [o.details, o.legacy, o].find((part) => typeof part?.full_text === "string") ?? (o.user && typeof o.text === "string" ? o : null);
  if (!id || !said) return null;
  // A repost only repeats the start of the post inside it, and that is the one on screen.
  if (isRepost(o) || isRepost(o.legacy)) return null;
  const user = o.core?.user_results?.result ?? o.user;
  // The range leaves out the names a reply starts with and the link to its own video.
  const [from, to] = Array.isArray(said.display_text_range) ? said.display_text_range : [];
  return {
    id,
    name: text(user?.core?.name) ?? text(user?.legacy?.name) ?? text(user?.name),
    text: Array.from(said.full_text ?? said.text).slice(from ?? 0, to).join(""),
  };
}

function videoIn(o) {
  const info = [o.video_info, o.media_info, o].find((part) => Array.isArray(part?.variants));
  if (!info) return null;
  const all = info.variants.map((v) => ({ url: v?.url ?? v?.src, bitrate: Number(v?.bitrate ?? v?.bit_rate) || 0 }));
  // Should X's paths change one day, the number of the entry itself is the same.
  const key = all.map((v) => keyOf(v.url)).find(Boolean) ?? text(o.id_str) ?? text(o.media_id);
  if (!key) return null;
  return {
    key,
    id: text(o.id_str) ?? text(o.media_id),
    seconds: (info.duration_millis ?? info.durationMs) / 1000 || undefined,
    picture: pictureOf(o.media_url_https ?? o.poster),
    addresses: all.filter((v) => /^https:/.test(v.url) && [null, key].includes(keyOf(v.url))),
  };
}

function parsed(json) {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

/**
 * A card (an ad, a link with a video) is JSON inside a string. No other string
 * is read: the rest is what people wrote, and that can look like JSON, too.
 */
function cardIn(o) {
  // [{ key: "unified_card", value: { string_value } }, …] or { unified_card: { string_value }, … }
  const json = text((o.key === "unified_card" ? o.value : o.unified_card)?.string_value);
  return json && mayHaveVideo(json) ? parsed(json) : null;
}

export function createLibrary() {
  const videos = new Map(); // key -> video, with the numbers of the posts it was seen in
  const posts = new Map(); // number -> post

  // The same video or post comes in several replies, some with less in them.
  function addPost(post) {
    const known = posts.get(post.id);
    if (!known?.name) posts.set(post.id, { ...known, ...post });
    if (posts.size > MOST) posts.delete(posts.keys().next().value);
  }
  function addVideo(video, post) {
    const known = videos.get(video.key);
    const merged = { ...known, ...Object.fromEntries(Object.entries(video).filter(([, value]) => value != null)) };
    if (known?.addresses.length > video.addresses.length) merged.addresses = known.addresses;
    merged.posts = new Set(known?.posts);
    if (post) merged.posts.add(post);
    videos.delete(video.key); // to the end: the newest are kept
    videos.set(video.key, merged);
    if (videos.size > MOST) videos.delete(videos.keys().next().value);
  }

  return {
    /** Takes in everything inside `json` (a reply's text, or what was in one), however deep. */
    add(json) {
      const stack = [[typeof json === "string" ? parsed(json) : json, null]];
      while (stack.length) {
        let [value, post] = stack.pop();
        if (!value || typeof value !== "object") continue;
        if (!Array.isArray(value)) {
          const itsPost = postIn(value);
          if (itsPost) addPost(itsPost);
          post = itsPost?.id ?? post;
          const video = videoIn(value);
          if (video) addVideo(video, post);
          stack.push([cardIn(value), post]);
        }
        for (const child of Object.values(value)) if (child && typeof child === "object") stack.push([child, post]);
      }
    },
    video: (key) => videos.get(key) ?? null,
    post: (id) => posts.get(id) ?? null,
    /** The video with this still picture, unless several have it. */
    videoWithPicture(picture) {
      const found = picture ? [...videos.values()].filter((v) => v.picture === picture) : [];
      return found.length === 1 ? found[0] : null;
    },
  };
}
