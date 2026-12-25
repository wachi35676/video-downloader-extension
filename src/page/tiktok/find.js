// Whose post is in this player?
//
// TikTok has two or three <video> elements and moves them from post to post,
// with the neighbours loaded ahead, so neither the order nor the latest reply
// says anything. What is around the element does: its box is named after the
// post (<div id="xgwrapper-0-7719831645431582004">), and the React components
// that drew the box hold the post itself. Both must agree.

import { fromReact } from "../react.js";
import { findAll } from "../replies.js";

const PAGE_DATA = "__UNIVERSAL_DATA_FOR_REHYDRATION__";

/** @returns {Promise<object|null>} the post in the shape of TikTok's JSON, or null */
export async function findPost(video) {
  if (video.duration === Infinity) return null; // a live room
  const named = idOf(video);
  const id = named ?? idInProps(video);
  if (!id) return null;

  let post = inProps(video, id) ?? piecesInProps(video, id) ?? inJson(document.getElementById(PAGE_DATA)?.textContent, id);
  // TikTok rounds lengths down to whole seconds. NaN: not known yet.
  const apart = () => Math.abs((video.duration || NaN) - (post?.video.duration || NaN));
  if (!named && !(apart() < 1.1)) return null;
  // Nothing usable here: the post's own page has the same JSON.
  if (!post || isStale(post)) post = (await fromItsPage(id)) ?? post;
  if (!post) return null;
  if (apart() > 2) throw new Error(`the player shows ${video.duration} s, post ${id} has ${post.video.duration} s`);
  return post;
}

/** The post's id, as written on the elements around the player. */
function idOf(video) {
  const box = video.closest('[id^="xgwrapper-"], [data-player-item-id], [data-cinema-mode-snap-row]');
  if (box) return box.id.match(/^xgwrapper-\d+-(\d+)$/)?.[1] ?? box.dataset.playerItemId ?? box.dataset.cinemaModeSnapRow;
  // An embedded player has its frame to itself, and the post in its address.
  return location.pathname.match(/^\/(?:embed(?:\/v\d+)?|player\/v\d+)\/(\d+)/)?.[1];
}

/**
 * Should those names change one day: the closest component that holds a post,
 * or a post's files, if it is only one. The length then has to fit as well.
 */
function idInProps(video) {
  const ids = fromReact(video, (props) => {
    const found = new Set(Object.values(props).filter((value) => isPost(value)).map(({ id }) => id));
    if (props.id && props.bitrateInfo) found.add(props.id);
    return found.size ? [...found] : null;
  });
  return ids?.length === 1 ? ids[0] : null;
}

/** Is this a post in TikTok's JSON, and the one with this id, if one is given? */
const isPost = (value, id) => {
  try {
    return !!value?.id && (id ?? value.id) === value.id && typeof value.video === "object" && value.video !== null;
  } catch {
    return false; // another site's window, for one, throws at any touch
  }
};

/** Feeds, single videos and the full-window viewer hand the whole post down, under different names. */
const inProps = (video, id) => fromReact(video, (props) => Object.values(props).find((value) => isPost(value, id)));

/** Small cards (Explore, profiles, search) hand their player only the files and the caption. */
function piecesInProps(video, id) {
  const found = {};
  fromReact(video, (props) => {
    if (props.id === id) for (const key of ["bitrateInfo", "videoSource", "desc"]) found[key] ??= props[key];
  });
  const { bitrateInfo, videoSource: play, desc } = found;
  if (!bitrateInfo && !play) return null;
  return {
    id,
    desc,
    author: userOf(id),
    video: {
      duration: play?.duration,
      bitrateInfo,
      PlayAddrStruct: play && { UrlList: [play.url].flat(), UrlKey: play.urlKey, Width: play.width, Height: play.height },
      codecType: play?.codecType,
      bitrate: play?.bitrate,
      format: play?.format?.toLowerCase(),
    },
  };
}

function inJson(text, id) {
  try {
    return findAll(JSON.parse(text), (value) => isPost(value, id), 1)[0] ?? null;
  } catch {
    return null;
  }
}

/** The one request of its own: the page a person would open for this post. */
async function fromItsPage(id) {
  try {
    const page = await (await fetch(`https://www.tiktok.com/@${userOf(id) ?? ""}/video/${id}`)).text();
    return inJson(page.match(new RegExp(`<script[^>]+id="${PAGE_DATA}"[^>]*>([^]*?)</script>`))?.[1], id);
  } catch {
    return null;
  }
}

/** The post's author, as any link to the post spells it. */
function userOf(id) {
  const address = document.querySelector(`a[href*="/video/${id}"]`)?.href ?? location.href;
  return address.match(new RegExp(`/@([\\w.-]+)/video/${id}`))?.[1];
}

/** Addresses work for two days; a tab can be older than that. */
function isStale({ video }) {
  const url = String([video.PlayAddrStruct?.UrlList ?? video.playAddr].flat()[0] ?? "");
  const until = Number(url.match(/[?&]expire=(\d+)/)?.[1] ?? `0x${url.match(/^https:\/\/[^/]+\/[0-9a-f]{32}\/([0-9a-f]{8})\//)?.[1]}`);
  return until * 1000 < Date.now();
}
