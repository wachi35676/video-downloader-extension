// TikTok's web app as far as a <video> goes, drawn by real React. What it
// copies from the real one (December 2026, signed out):
//
// - Two or three players for the whole page. TikTok takes them out of one post
//   and puts them into another, by hand, not through React; for some 25 ms the
//   player then still has the file of the post before.
// - The box of a player is named after its post, and the components around it
//   hold the post, or in small cards only its files and caption.
// - The next post is loaded while this one plays.
// - Something transparent lies over the picture.
// - On a single video's page TikTok's upscaler paints the picture, in an
//   element of its own next to the <video>, which is made transparent.
//
// playing(video) tells the tests whose file is really in a player. With
// ?renamed, the elements lose the names that the site script goes by, as they
// may one day.

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

const h = React.createElement;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const isVideo = (post) => !!post?.video.playAddr;
const named = !location.search.includes("renamed");
const data = JSON.parse(document.querySelector("#__UNIVERSAL_DATA_FOR_REHYDRATION__").textContent).__DEFAULT_SCOPE__;
const single = data["webapp.video-detail"]?.itemInfo.itemStruct;

// --- Players -------------------------------------------------------------------

const inPlayer = new WeakMap(); // <video> -> id of the post whose file it has
window.playing = (video) => inPlayer.get(video) ?? null;

/** `size` players shared by many boxes: { id, box, current } is what each of them should show. */
function makePool(size) {
  const pool = [];
  return function show(wanted) {
    const free = pool.filter((p) => !wanted.some((w) => w.id === p.id));
    for (const { id, box, current, url } of wanted) {
      let p = pool.find((one) => one.id === id);
      if (!p) {
        p = free.shift();
        if (!p) {
          if (pool.length >= size) continue;
          const frame = document.createElement("div");
          p = { frame, video: frame.appendChild(document.createElement("video")) };
          p.video.muted = p.video.loop = true;
          pool.push(p);
        }
        p.id = id;
        load(p, id, url);
      }
      if (p.frame.parentElement !== box) box.prepend(p.frame);
      p.current = current;
      if (current) p.video.play().catch(() => {});
      else p.video.pause();
    }
    for (const p of free) {
      p.frame.remove(); // off the page until it is needed again
      p.video.pause();
    }
  };
}

async function load(p, id, url) {
  await wait(25);
  const file = await (await fetch(url, { credentials: "include" })).blob();
  if (p.id !== id) return; // moved on meanwhile
  URL.revokeObjectURL(p.video.src);
  p.video.src = URL.createObjectURL(file);
  inPlayer.set(p.video, id);
  if (single) upscale(p);
  if (p.current) p.video.play().catch(() => {});
}

function upscale({ frame, video }) {
  const wrap = frame.appendChild(document.createElement("tt-vod-sr-wrap"));
  const canvas = wrap.appendChild(document.createElement("canvas"));
  const paint = () => {
    Object.assign(canvas, { width: video.videoWidth, height: video.videoHeight });
    canvas.getContext("2d").drawImage(video, 0, 0);
    video.style.opacity = 0;
    video.requestVideoFrameCallback(paint);
  };
  video.requestVideoFrameCallback(paint);
}

// TikTok's own player likes HEVC best; the page does not care what is inside.
const urlFor = ({ video }) => (video.bitrateInfo?.find((b) => /265/.test(b.CodecType) && b.Format !== "dash") ?? { PlayAddr: video.PlayAddrStruct }).PlayAddr.UrlList[0];

// --- The components around a player -----------------------------------------------

const Box = ({ containerId, inBox }) => h("div", { id: named ? containerId : undefined, className: "xgplayer-container tiktok-web-player", ref: inBox });
const Player = ({ videoSource, bitrateInfo, id, urlList, duration, n, inBox }) => h(Box, { containerId: `xgwrapper-${n}-${id}`, player: {}, bitrateInfo, id, inBox });
const PlayerArea = ({ id, desc, bitrateInfo, playUrl, duration, play, n, inBox }) =>
  h("div", { className: "css-player" }, h(Player, { videoSource: play, bitrateInfo, id, urlList: play.url, duration, n, inBox }), h("div", { className: "glass" }));

function areaProps({ id, desc, video }) {
  const p = video.PlayAddrStruct;
  const play = { id, duration: video.duration, width: p.Width, height: p.Height, url: p.UrlList, urlKey: p.UrlKey, codecType: video.codecType, format: "MP4", bitrate: video.bitrate, size: p.DataSize, fileId: p.FileHash };
  return { id, desc, bitrateInfo: video.bitrateInfo, playUrl: video.playAddr, duration: video.duration, play };
}

// --- For You, and a single video ------------------------------------------------------

function Post({ item, index, inBox }) {
  const middle = isVideo(item)
    ? h("section", named ? { "data-player-item-id": item.id } : null, h(PlayerArea, { ...areaProps(item), n: 0, inBox }))
    : h("section", { className: "photos" }, h("div", null, "Photo 1 of 3"));
  return h("article", { id: `one-column-item-${index}`, "data-e2e": "recommend-list-item-container", "data-post": item.id }, middle, h("p", null, `@${item.author.uniqueId} ${item.desc}`));
}

const showInFeed = makePool(2);
function Feed({ items }) {
  const boxes = useRef(new Map());
  const list = useRef(null);
  const [current, setCurrent] = useState(0);
  useEffect(() => {
    const seen = new IntersectionObserver((entries) => entries.forEach((e) => e.isIntersecting && setCurrent(+e.target.id.split("-").pop())), { root: list.current, threshold: 0.6 });
    for (const article of list.current.children) seen.observe(article);
    const key = (e) => /^Arrow(Up|Down)$/.test(e.key) && (e.preventDefault(), list.current.scrollBy({ top: e.key === "ArrowUp" ? -innerHeight : innerHeight, behavior: "smooth" }));
    addEventListener("keydown", key);
    return () => (seen.disconnect(), removeEventListener("keydown", key));
  }, [items]);
  useLayoutEffect(() => {
    const near = [items[current], items[current + 1]].filter(isVideo);
    showInFeed(near.map((item) => ({ id: item.id, url: urlFor(item), box: boxes.current.get(item.id), current: item === items[current] })));
  }, [items, current]);
  return h("main", { ref: list, className: "feed" }, items.map((item, index) => h(Post, { key: item.id, item, index, inBox: (el) => el && boxes.current.set(item.id, el) })));
}

// --- Explore: small cards that play under the pointer -------------------------------------

function Card({ info, open }) {
  const [hovered, setHovered] = useState(false);
  const box = useRef(null);
  useLayoutEffect(() => {
    if (!hovered) return;
    const show = makePool(1);
    show([{ id: info.id, url: info.url, box: box.current, current: true }]);
    return () => show([]);
  }, [hovered]);
  return h(
    "div",
    { className: "card", "data-e2e": "explore-item", "data-post": info.id, onMouseEnter: () => setHovered(true), onMouseLeave: () => setHovered(false) },
    h("a", { href: `https://www.tiktok.com/@${info.user}/video/${info.id}`, onClick: (e) => (e.preventDefault(), open(info.id)) }, hovered && h(PlayerArea, { ...info.area, n: 1, inBox: box })),
  );
}

function Explore({ items }) {
  const [opened, open] = useState(null);
  const videos = items.filter(isVideo);
  const cards = videos.map((item) => ({ id: item.id, user: item.author.uniqueId, url: urlFor(item), area: areaProps(item) }));
  return h("main", null, h("div", { className: "grid" }, cards.map((info) => h(Card, { key: info.id, info, open }))), opened && h(Cinema, { items: videos, start: opened }));
}

// --- The full-window viewer: the post before, this one, the next one ----------------------------

const Row = ({ itemSnapshot, index, place, inBox }) =>
  h("div", { className: "row", style: { transform: `translateY(${place * 100}%)` }, "data-cinema-mode-snap-row": itemSnapshot.id, "data-index": index, "data-post": itemSnapshot.id }, h(PlayerArea, { ...areaProps(itemSnapshot), n: 10, inBox }));

const showInCinema = makePool(3);
function Cinema({ items, start }) {
  const [current, setCurrent] = useState(items.findIndex(({ id }) => id === start));
  const boxes = useRef([]);
  const busy = useRef(false);
  const near = [current - 1, current, current + 1].filter((i) => items[i]);
  useLayoutEffect(() => {
    showInCinema(near.map((i, row) => ({ id: items[i].id, url: urlFor(items[i]), box: boxes.current[row], current: i === current })));
    history.replaceState(null, "", `/@${items[current].author.uniqueId}/video/${items[current].id}`);
  }, [current]);
  const wheel = (e) => {
    if (busy.current) return;
    busy.current = true;
    setTimeout(() => (busy.current = false), 300);
    setCurrent((i) => Math.min(Math.max(i + Math.sign(e.deltaY), 0), items.length - 1));
  };
  // No keys: React draws the next post into the row that had this one.
  return h("div", { className: "cinema", role: "dialog", onWheel: wheel }, near.map((i, row) => h(Row, { key: row, itemSnapshot: items[i], currentItemId: items[current].id, index: i, place: i - current, inBox: (el) => (boxes.current[row] = el) })));
}

// --- Start -----------------------------------------------------------------------------------------

document.head.append(
  Object.assign(document.createElement("style"), {
    textContent: `
      * { box-sizing: border-box } body { margin: 0; background: #111; color: #eee; font: 14px sans-serif }
      .feed { height: 100vh; overflow-y: scroll; scroll-snap-type: y mandatory }
      article { height: 100vh; scroll-snap-align: start; scroll-snap-stop: always; display: grid; place-content: center; position: relative }
      article p { position: absolute; bottom: 0; left: 20px; width: 280px }
      section { width: 420px; height: 740px; position: relative; background: #222 } .photos { display: grid; place-content: center }
      .css-player, .css-player > div, .tiktok-web-player > div, video, canvas { position: absolute; inset: 0; width: 100%; height: 100% }
      .grid { display: grid; grid-template-columns: repeat(5, 1fr); gap: 12px; padding: 20px }
      .card a { display: block; height: 400px; position: relative; background: #223 }
      .cinema { position: fixed; inset: 0; background: #000; overflow: hidden } .row { position: absolute; inset: 0 }`,
  }),
);
const root = createRoot(document.querySelector("#app"));
if (single) root.render(h(Feed, { items: [single] }));
else {
  const { itemList } = await (await fetch("/api/recommend/item_list/")).json();
  root.render(h(location.pathname === "/explore" ? Explore : Feed, { items: itemList }));
}
