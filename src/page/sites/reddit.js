// Reddit: the site itself, old.reddit.com, and posts shown on other sites
//
// The player is an element of Reddit's own, <shreddit-player>, with the <video>
// in its shadow root. What it plays is written on it:
//   packaged-media-json  whole MP4 files with sound, in several sizes. It comes
//                        some time after the player, and not for every video. The
//                        addresses are signed and die after about four hours.
//   src                  the HLS playlist, or one MP4 when a GIF was posted.
// The post around it, <shreddit-post>, has its author and title as attributes.
// Old Reddit writes the playlists on the box around its <video> instead.

import { findAll } from "../replies.js";
import { site } from "../site.js";

const PLAYER = "shreddit-player, shreddit-player-2, [packaged-media-json], [data-hls-url]";

/** Like closest(), but goes on outside the shadow roots around `node`. */
function around(node, selector) {
  for (let at = node; at; at = at.getRootNode().host) {
    const found = at.closest(selector);
    if (found) return found;
  }
  return null;
}

/**
 * The files in a `packaged-media-json`, best for sending to people first: H.264
 * before VP9 (Reddit lists both, VP9 first), then the biggest. Only the name of
 * the attribute is taken for granted, not the shape of what is in it.
 */
export function filesIn(json, now = Date.now()) {
  let data;
  try {
    data = JSON.parse(json);
  } catch {
    return [];
  }
  const files = findAll(data, (o) => /^https:\/\/[^?#]+\.mp4(\?|$)/.test(o.url)).flatMap(({ url, dimensions, videoCodec }) => {
    const { pathname, searchParams } = new URL(url);
    if (searchParams.has("e") && searchParams.get("e") * 1000 < now + 60_000) return []; // too late
    const name = pathname.split("/").pop(); // m2-res_720p.mp4, m2-vp9-res_720p.mp4
    const height = dimensions?.height || Number(name.match(/(\d+)p?\.mp4$/)?.[1]) || 0;
    const width = dimensions?.width || height;
    return { kind: "file", url, width, height, codec: videoCodec?.toLowerCase() ?? name.match(/vp9|av1|hevc/)?.[0] ?? "h264" };
  });
  const other = (file) => file.codec !== "h264";
  return files.sort((a, b) => other(a) - other(b) || b.width * b.height - a.width * a.height);
}

/** What can be saved, from what is written on the player. */
export function optionsFrom({ packaged, addresses }, now) {
  const rest = filesIn(packaged, now);
  const best = rest[0]?.codec === "h264" ? rest.shift() : null; // the playlists have H.264 too
  const streams = new Set();
  const files = [];
  for (const address of addresses) {
    if (/\/HLSPlaylist\.m3u8|\/DASHPlaylist\.mpd/.test(address)) streams.add(address);
    else if (/^https:\/\/[^?#]+\.mp4(\?|$)|^https:\/\/[^#]+[?&]format=mp4(&|$)/.test(address)) files.push({ kind: "file", url: address });
  }
  // The playlists of a video are always there, also when the files are gone. Its
  // number is known to be in their address; that a file has the same one is not.
  const id = [...streams, best?.url, rest[0]?.url].find(Boolean)?.match(/^https:\/\/(?:v|packaged-media)\.redd\.it\/([\w-]+)\//)?.[1];
  if (id) for (const name of ["HLSPlaylist.m3u8", "DASHPlaylist.mpd"]) streams.add(`https://v.redd.it/${id}/${name}`);
  return { id, options: [best, ...files, ...[...streams].map((url) => ({ kind: "stream", url })), ...rest].filter(Boolean) };
}

/** Who posted it and what it is called, wherever this kind of page has that. */
function names(player) {
  const comment = around(player, "shreddit-comment");
  const posts = [...document.querySelectorAll("shreddit-post")]; // other elements have a post's id, too
  const byId = (id) => posts.find((one) => id && one.getAttribute("id") === id);
  const post = around(player, "shreddit-post") ?? byId(player.getAttribute("post-id")) ?? byId(comment?.getAttribute("postid")) ?? (comment && posts[0]);
  const own = player.getAttribute("post-title"); // all there is of an advert, or in the results of a search
  if (post) return [(comment ?? post).getAttribute("author"), post.getAttribute("post-title") ?? own];
  const thing = player.closest(".thing"); // old Reddit
  if (thing) return [thing.dataset.author, thing.querySelector("a.title")?.textContent];
  if (/^embed\.|redditmedia/.test(location.hostname)) {
    return [document.querySelector('a[href*="/user/"]')?.pathname?.split("/")[2], document.querySelector("h1")?.textContent];
  }
  return [own];
}

site({
  name: "reddit",
  resolve(video) {
    const player = around(video, PLAYER);
    if (!player) return null;
    const { hlsUrl, dashUrl } = player.dataset;
    const { id, options } = optionsFrom({
      packaged: player.getAttribute("packaged-media-json"),
      addresses: [player.getAttribute("src"), hlsUrl, dashUrl, player.querySelector("source")?.src].filter(Boolean),
    });
    const isGif = player.hasAttribute("gif") || player.getAttribute("has-audio") === "false";
    return {
      id: id && `reddit:${id}`,
      title: names(player)
        .map((text) => text?.trim())
        .filter((text) => text && text !== "[deleted]")
        .join(" - "),
      duration: Number.isFinite(video.duration) ? video.duration : undefined,
      // The player plays these very files. So where one has no sound, the video has none.
      options: options.map((option) => ({ ...option, silent: isGif || option.kind === "file" })),
    };
  },
});
