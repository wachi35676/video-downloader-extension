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
  const { duration } = video; // now: while a post is looked up, the element may go on to the next one
  if (duration === Infinity) return null; // a live room
  let post = inEmbed(video);
  const sure = post?.id ?? idOf(video);
  const id = sure ?? idInProps(video) ?? idInAddress();
  if (!/^\d+$/.test(id ?? "")) return null; // "live_…" is a room

  post ??= inProps(video, id) ?? ofPlayer(video, id) ?? inJson(document.getElementById(PAGE_DATA)?.textContent, id);
  // Nothing usable here: the post's own page has the same JSON. A video reply
  // among the comments is a short copy: every file in it is called H.264.
  const isShort = post && !post.video.PlayAddrStruct && !post.imagePost;
  if (!post || isShort || isStale(post)) post = (await fromItsPage(id)) ?? post;
  if (!post) return null;

  // TikTok rounds lengths down to whole seconds, but those of adverts and video
  // replies are in milliseconds. NaN: one of them is not known.
  const stated = post.video.duration;
  const off = (unit) => Math.abs((duration || NaN) - (stated || NaN) / unit);
  const apart = stated < 1000 ? off(1) : Math.min(off(1), off(1000));
  if (!sure && !(apart < 1.1)) return null;
  if (apart > 2) throw new Error(`the player shows ${duration} s, post ${id} has ${stated}`);
  return post;
}

/** The post's id, as written on the elements around the player. */
function idOf(video) {
  const box = video.closest('[id^="xgwrapper-"], [data-player-item-id], [data-cinema-mode-snap-row]');
  return box && (box.id.match(/^xgwrapper-\d+-(\d+)$/)?.[1] ?? box.dataset.playerItemId ?? box.dataset.cinemaModeSnapRow);
}

/** An embedded player has its frame to itself, and the post in its address: the first one, if it is a playlist. */
const idInAddress = () => location.pathname.match(/^\/(?:embed(?:\/v\d+)?|player\/v\d+)\/(\d+)/)?.[1];

/**
 * Small previews can have a plain <video> without such a box, and the names may
 * change one day: the closest component that holds a post, or is TikTok's
 * player, if it is only one post. The length then has to fit as well.
 */
function idInProps(video) {
  const ids = fromReact(video, (props) => {
    const found = new Set(Object.values(props).filter((value) => isPost(value)).map(({ id }) => id));
    if (props.id && props.videoInfo) found.add(props.id);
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

/** The player that other sites embed is an app of its own, with the same post in another shape. With photos, the file is their music. */
function inEmbed(video) {
  const item = fromReact(video, ({ itemInfo: i }) => (i?.id_str && i.video_info && !i.image_post_info ? i : null));
  if (!item) return null;
  const { url_list: UrlList, profiles, meta } = item.video_info;
  return {
    id: item.id_str,
    desc: item.desc,
    author: item.author_info?.unique_id,
    video: {
      duration: meta?.duration,
      bitrateInfo: profiles?.map(({ play_addr: a, ...p }) => ({
        PlayAddr: { UrlList: a?.url_list, Width: a?.width, Height: a?.height },
        CodecType: p.codec_type,
        Bitrate: p.bitrate,
        // Picture only: `video_extra` then says where in the file its index is.
        Format: p.format?.toLowerCase() || (/base_range_info|"dash"/i.test(p.video_extra) ? "dash" : "mp4"),
      })),
      // What the player takes when it can't play HEVC.
      PlayAddrStruct: { UrlList },
      codecType: "h264",
    },
  };
}

/** Small cards (Explore, profiles, search) keep the post to themselves, but TikTok's player gets the files and the caption. */
const ofPlayer = (video, id) => fromReact(video, (props) => (props.id === id && props.videoInfo ? { id, desc: props.desc, author: userOf(id), video: props.videoInfo } : null));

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
  const until = Number(url.match(/[?&]expire=(\d+)/)?.[1] ?? `0x${url.match(/^https?:\/\/[^/]+\/[0-9a-f]{32}\/([0-9a-f]{8})\//)?.[1]}`);
  return until * 1000 < Date.now();
}
