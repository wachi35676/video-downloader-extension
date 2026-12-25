// Which post is in this player? The page around it is built here the way
// TikTok's was in December 2026: the names of the elements, and which
// component above the player holds what.
import assert from "node:assert/strict";
import fs from "node:fs";
import { afterEach, beforeEach, test } from "node:test";
import { findPost } from "../../src/page/tiktok/find.js";
import { toSource } from "../../src/page/tiktok/source.js";
import { embedded } from "../fixtures/tiktok/embedded.mjs";

const posts = JSON.parse(fs.readFileSync(new URL("../fixtures/tiktok/posts.json", import.meta.url), "utf8"));
const { feed, twoH264: other, h264Last: explore, single, photo } = posts;
const NOW = 1798185600_000; // the fixtures' addresses still work
const LATER = NOW + 7 * 86400_000;

// --- A small stand-in for the page ---

const matches = (el, selector) =>
  selector.split(", ").some((one) => {
    const [, name, value] = one.match(/^\[([\w-]+)(?:\^="(.*)")?\]$/);
    if (name === "id") return el.id.startsWith(value);
    return name.replace(/^data-/, "").replace(/-(\w)/g, (_, c) => c.toUpperCase()) in el.dataset;
  });

class El {
  constructor(parentElement, { id = "", ...dataset } = {}) {
    Object.assign(this, { id, dataset, parentElement, parentNode: parentElement });
  }
  closest(selector) {
    for (let el = this; el; el = el.parentElement) if (matches(el, selector)) return el;
    return null;
  }
}

/** Elements inside one another, drawn by components with these props, outermost first. The <video> is TikTok's own. */
function player(elements, components, duration) {
  const root = {};
  let el = null;
  let up = (root.current = { stateNode: root, memoizedProps: null, return: null });
  for (const memoizedProps of components) up = up.child = { memoizedProps, stateNode: null, return: up };
  for (const names of elements) {
    el = new El(el, names);
    up = up.child = { memoizedProps: names, stateNode: el, return: up };
    el.__reactFiber$x = up;
  }
  return Object.assign(new El(new El(el)), { duration });
}

const box = (n, id) => ({ id: `xgwrapper-${n}-${id}` });
const playerParts = ({ id, desc, video }) => {
  const { PlayAddrStruct: play, bitrateInfo, duration, codecType, bitrate } = video;
  const videoSource = { id, duration, width: play?.Width, height: play?.Height, url: play?.UrlList, urlKey: play?.UrlKey, codecType, bitrate, format: "MP4" };
  return [{ bitrateInfo, id, desc, playUrl: play?.UrlList[0], duration, videoInfo: video }, { videoSource, bitrateInfo, id, urlList: play?.UrlList, duration }, { bitrateInfo, id, containerId: `xgwrapper-0-${id}` }];
};
const inFeed = (post, duration) =>
  player([{ playerItemId: post.id }, box(0, post.id)], [{ currentItemId: other.id, items: [other, post] }, { item: post }, ...playerParts(post)], duration);

let page;
beforeEach((t) => {
  page = { json: null, links: [], requests: [], replies: {} };
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  globalThis.document = {
    getElementById: (id) => (id === "__UNIVERSAL_DATA_FOR_REHYDRATION__" && page.json ? { textContent: JSON.stringify(page.json) } : null),
    querySelector: (selector) => page.links.find(({ href }) => href.includes(selector.match(/\*="(.*)"/)[1])) ?? null,
    querySelectorAll: () => [],
  };
  globalThis.location = new URL("https://www.tiktok.com/foryou");
  globalThis.fetch = async (url) => {
    page.requests.push(url);
    if (!page.replies[url]) throw new TypeError("Failed to fetch");
    return { text: async () => `<!doctype html><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify(page.replies[url])}</script>` };
  };
});
afterEach(() => {
  assert.ok(page.requests.length <= 1, "one request at most");
  for (const name of ["document", "location", "fetch"]) delete globalThis[name];
});
const pageOf = (post) => ({ __DEFAULT_SCOPE__: { "webapp.video-detail": { itemInfo: { itemStruct: post } } } });

// --- Tests ---

test("a feed: the post of this very player, without a request", async () => {
  assert.equal(await findPost(inFeed(feed, 13.27)), feed);
  assert.equal(await findPost(inFeed(other)), other); // still loading: no length yet
  assert.deepEqual(page.requests, []);
});

test("the full-window viewer names the post differently, and knows which one is current", async () => {
  const neighbour = player([{ cinemaModeSnapRow: feed.id }, box(10, feed.id)], [{ currentItemId: other.id, currentItem: other }, { itemSnapshot: feed }, ...playerParts(feed)], 13.27);
  assert.equal(await findPost(neighbour), feed);
});

test("a small card: put together from what its player got, the user from its link", async () => {
  page.links = [{ href: `https://www.tiktok.com/@someone.else/video/${other.id}` }, { href: `https://www.tiktok.com/@explore_user_1/video/${explore.id}?q=1` }];
  const post = await findPost(player([{}, box(1, explore.id)], [{ items: [other] }, ...playerParts(explore)], explore.video.duration + 0.4));
  assert.deepEqual([post.id, post.author, post.desc], [explore.id, "explore_user_1", explore.desc]);
  assert.deepEqual(post.video.bitrateInfo, explore.video.bitrateInfo);
  assert.deepEqual(post.video.PlayAddrStruct.UrlList, explore.video.PlayAddrStruct.UrlList);
  assert.deepEqual(page.requests, []);
});

test("a plain <video> without a box: only the components around it know the post", async () => {
  page.links = [{ href: `https://www.tiktok.com/@explore_user_1/video/${explore.id}` }];
  const length = explore.video.duration + 0.4;
  // A small card while TikTok's little window is open: the player leaves out its inner parts.
  const card = await findPost(player([{}], [{ items: [other] }, playerParts(explore)[0]], length));
  assert.deepEqual([card.id, card.author, card.desc, card.video], [explore.id, "explore_user_1", explore.desc, explore.video]);
  // One of the creator's other videos, next to the open one.
  const videoProps = { src: explore.video.playAddr, bitrate: explore.video.bitrate, horizontal: false };
  assert.equal(await findPost(player([{}], [{ itemList: [other, explore], currentItemId: other.id }, { item: explore, index: 1, playing: false }, videoProps], length)), explore);
  assert.deepEqual(page.requests, []);
});

test("a box that has moved on is asked for its new post only", async () => {
  // The box already says `feed`, the components around it still hold `other`.
  const between = player([box(0, feed.id)], [{ item: other }, ...playerParts(other)], 5);
  assert.equal(await findPost(between), null);
  assert.deepEqual(page.requests, [`https://www.tiktok.com/@/video/${feed.id}`]);
});

test("should all names go, the closest component that holds one post, if the length agrees", async () => {
  const unnamed = (components, duration) => findPost(player([{}, {}], components, duration));
  assert.equal(await unnamed([{ items: [other, feed] }, { item: feed }, ...playerParts(feed)], 13.27), feed);
  assert.equal((await unnamed([{ items: [other] }, ...playerParts(explore)], 17.4)).id, explore.id); // a small card
  assert.equal(await unnamed([{ item: feed }], 13.27), feed);
  // Not sure, so nobody's: two posts, another length, a length not known yet, no component at all.
  page.json = pageOf(single);
  assert.equal(await unnamed([{ item: feed }, { item: feed, next: other }], 13.27), null);
  assert.equal(await unnamed([{ item: feed }, ...playerParts(feed)], 14.2), null);
  assert.equal(await unnamed([{ item: feed }, ...playerParts(feed)]), null);
  assert.equal(await unnamed([], 10.61), null);
  assert.deepEqual(page.requests, []);
});

test("what TikTok's own pages call itemInfo is no embedded player's", async () => {
  assert.equal(await findPost(player([box(0, feed.id)], [{ item: feed }, { itemInfo: { itemStruct: other } }, { itemInfo: null }], 13.27)), feed);
});

test("another site's window among the props does no harm", async () => {
  const foreign = new Proxy({}, { get: () => { throw new DOMException("Blocked a frame", "SecurityError"); } });
  assert.equal(await findPost(player([{}], [{ item: feed }, { frame: foreign, ...playerParts(feed)[0] }], 13.27)), feed);
});

test("should the box lose its name, the elements around it have others", async () => {
  page.json = pageOf(single);
  assert.deepEqual(await findPost(player([{ playerItemId: single.id }, { id: "renamed" }], [], 10.61)), single);
  assert.deepEqual(await findPost(player([{ cinemaModeSnapRow: single.id }, {}], [], 10.61)), single);
});

test("without React's data, the page's own JSON", async () => {
  page.json = pageOf(single);
  assert.deepEqual(await findPost(player([box(0, single.id)], [], 10.61)), single);
  assert.deepEqual(page.requests, []);
});

test("without either, the post's own page, once", async () => {
  const url = `https://www.tiktok.com/@feed_user_1/video/${feed.id}`;
  page.links = [{ href: url }];
  page.replies[url] = pageOf(feed);
  assert.deepEqual(await findPost(player([box(0, feed.id)], [], 13.27)), feed);
  assert.deepEqual(page.requests, [url]);
});

test("a tab older than its addresses gets new ones", async (t) => {
  t.mock.timers.setTime(LATER);
  const fresh = structuredClone(single);
  fresh.video.PlayAddrStruct.UrlList = ["https://v19-webapp-prime.tiktok.com/new"];
  page.replies[`https://www.tiktok.com/@/video/${single.id}`] = pageOf(fresh);
  assert.deepEqual(await findPost(inFeed(single, 10.61)), fresh);
  page.requests = [];
  page.replies = {};
  assert.equal(await findPost(inFeed(explore)), explore); // no luck: the old ones are still worth a try
  assert.equal(page.requests.length, 1);
});

const urlsOf = (post) => toSource(post, 1).options.map(({ url }) => url);

test("an embedded player holds its post in another shape", async () => {
  globalThis.location = new URL(`/player/v1/${feed.id}`, "https://www.tiktok.com");
  for (const post of [feed, other, explore, single, posts.h264At720p]) {
    const found = await findPost(player([{}], [{ results: [], items: [embedded(post)] }, { itemInfo: embedded(post) }], post.video.duration + 0.4));
    // In a playlist the frame's address stays with the first video.
    assert.deepEqual([found.id, urlsOf(found), toSource(found).title], [post.id, urlsOf(post), toSource({ ...post, textExtra: undefined }).title]);
  }
  assert.deepEqual(page.requests, []);
});

test("a real post of an embedded player", async () => {
  const item = JSON.parse(fs.readFileSync(new URL("../fixtures/tiktok/embedded.json", import.meta.url), "utf8"));
  const { title, options } = toSource(await findPost(player([{}], [{ itemInfo: item }], 11.766667)), 11.766667);
  assert.equal(title.trim(), "embedded_user_1 - Do you see the glass as half full or half empty??");
  // Three files, H.264 all of them. The first is the one with the most bits.
  assert.deepEqual(options.map(({ url, bitrate }) => [new URL(url).hostname.split(".")[0], bitrate]).slice(0, 4), [["v19-webapp-prime", 1421731], ["v16-webapp-prime", 1421731], ["www", 1421731], ["v19-webapp-prime", 866268]]);
  assert.deepEqual([options.length, options[0].codec, options[0].width, options[0].height], [9, "h264", 576, 1090]);
  // The next one of a playlist, while the components still hold this one.
  await assert.rejects(findPost(player([{}], [{ itemInfo: item }], 21.4)), /the player shows 21.4 s/);
});

test("photos in an embedded player have no video, only music", async () => {
  const photos = { ...embedded(feed), aweme_type: 150, image_post_info: { images: [{ display_image: { url_list: ["https://p16-sign.tiktokcdn.com/1.jpeg"] } }] } };
  assert.equal(await findPost(player([{}], [{ itemInfo: photos }], 13.27)), null);
});

test("an embedded player that keeps its post to itself is named by its address, if the length agrees", async () => {
  page.json = pageOf(single);
  for (const path of [`/embed/v2/${single.id}`, `/embed/${single.id}?lang=en`, `/player/v1/${single.id}?autoplay=1`]) {
    globalThis.location = new URL(path, "https://www.tiktok.com");
    assert.deepEqual(await findPost(player([{}], [], 10.61)), single, path);
    assert.equal(await findPost(player([{}], [], 14.2)), null, path); // the next one of a playlist
  }
});

test("a length that cannot be right is an error, not a guess", async () => {
  await assert.rejects(findPost(inFeed(feed, 61.5)), /the player shows 61.5 s, post \d+ has 13$/);
});

test("adverts have their length in milliseconds", async () => {
  const lasting = (duration) => ({ ...feed, isAd: true, video: { ...feed.video, duration } });
  for (const [ms, seconds] of [[13270, 13.27], [3200, 3.2], [1000, 1]]) assert.equal((await findPost(inFeed(lasting(ms), seconds))).id, feed.id);
  assert.ok(await findPost(player([{}], [{ item: lasting(13270) }], 13.27)));
  assert.ok(await findPost(inFeed(lasting(3700), 3700.4))); // an hour is an hour
  await assert.rejects(findPost(inFeed(lasting(13270), 61.5)), /the player shows 61.5 s/);
  await assert.rejects(findPost(inFeed(lasting(61), 0.5)), /the player shows 0.5 s/);
});

test("a video reply among the comments is a short copy: its own page has the whole post", async () => {
  // As TikTok's own code makes it: every file is called H.264, the length is in milliseconds.
  const { id, desc, author, video } = single;
  const reply = { id, desc, author, video: { id, duration: 10_610, playAddr: video.playAddr, bitrateInfo: video.bitrateInfo.map(({ PlayAddr, ...b }) => ({ GearName: b.GearName, Bitrate: b.Bitrate, PlayAddr: { Uri: "", UrlList: [PlayAddr.UrlList[0]] }, CodecType: "adapt_h264" })) } };
  const url = `https://www.tiktok.com/@/video/${id}`;
  page.replies[url] = pageOf(single);
  assert.deepEqual(await findPost(inFeed(reply, 10.61)), single);
  assert.deepEqual(page.requests, [url]);
  page.requests = [];
  page.replies = {};
  assert.equal(await findPost(inFeed(reply, 10.61)), reply); // better than nothing
});

test("scrolled on while the post was looked up: still the one that was clicked", async () => {
  const video = player([box(0, feed.id)], [], 13.27);
  page.replies[`https://www.tiktok.com/@/video/${feed.id}`] = pageOf(feed);
  const answer = findPost(video);
  video.duration = 61.5; // the same element, the next post
  assert.deepEqual(await answer, feed);
});

test("photos keep their post, live rooms have none", async () => {
  assert.equal(await findPost(inFeed(photo)), photo);
  assert.equal(await findPost(inFeed(feed, Infinity)), null);
  assert.equal(await findPost(inFeed({ ...feed, id: `live_${feed.id}` }, 13.27)), null); // a moment of one, recorded
  assert.deepEqual(page.requests, []);
});
