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
  let post = inEmbed(video);
  const sure = post?.id ?? idOf(video);
  const id = sure ?? idInProps(video) ?? idInAddress();
  if (!id) return null;

  post ??= inProps(video, id) ?? piecesInProps(video, id) ?? inJson(document.getElementById(PAGE_DATA)?.textContent, id);
  // Nothing usable here: the post's own page has the same JSON.
  if (!post || isStale(post)) post = (await fromItsPage(id)) ?? post;
  if (!post) return null;

  // TikTok rounds lengths down to whole seconds. NaN: one of them is not known.
  const apart = Math.abs((video.duration || NaN) - (post.video.duration || NaN));
  if (!sure && !(apart < 1.1)) return null;
  if (apart > 2) throw new Error(`the player shows ${video.duration} s, post ${id} has ${post.video.duration} s`);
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
      PlayAddrStruct: play && { UrlList: [play.url].flat(), Width: play.width, Height: play.height },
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
