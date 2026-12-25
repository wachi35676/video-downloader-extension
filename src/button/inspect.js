// What a video can say about itself, without help from the site.
//
// Two halves. The first only takes notes, from the very start of the page: when
// each player last began to load something, and what this frame has asked the
// network for since then. It changes nothing and requests nothing, so there is
// nothing for the page to see. The second half runs when somebody asks (a click
// on the button, the toolbar popup) and describes the videos.
//
// extension/seen.js decides from these descriptions which file or stream
// belongs to which video.

import { addressesNear } from "./addresses.js";
import { titlesFor, titlesForFrame } from "./titles.js";

const MAX_LOADS = 60;
const MAX_REQUESTS = 500;
const MAX_LASTING = 100;

// --- Notes ---------------------------------------------------------------------

const latest = new WeakMap(); // <video> -> its latest load
let players = 0; // so far: a number for each
const loads = []; // every load in this frame, oldest first, also of players that are gone by now

const clock = (t) => Math.round(performance.timeOrigin + t); // the worker's clock

export function noteLoad(event) {
  const video = event.target;
  if (video?.localName !== "video") return;
  let load = latest.get(video);
  if (event.type === "loadstart" || !load) {
    load = { player: load?.player ?? ++players, since: clock(event.timeStamp), ready: null, protected: false };
    latest.set(video, load);
    loads.push(load);
    if (loads.length > MAX_LOADS) loads.shift();
    watchRequests();
  }
  if (event.type === "loadedmetadata") Object.assign(load, { ready: clock(event.timeStamp) }, figures(video), { atFirst: video.duration });
  // A player fed by script may learn its length late, and a live one's grows.
  if (event.type === "durationchange" && load.ready) Object.assign(load, figures(video));
  if (event.type === "encrypted") load.protected = true;
}
for (const type of ["loadstart", "loadedmetadata", "durationchange", "encrypted"]) addEventListener(type, noteLoad, { capture: true, passive: true });

// The browser keeps a list of what a page loads, but only the first 250; an
// observer is told about all of it. Started by the first video, so pages
// without one cost nothing.
const requests = new Map(); // address -> note
const manifests = new Set(); // addresses that are never crowded out
const replies = new Set(); // … nor these
let observer = null;

function watchRequests() {
  if (observer) return;
  observer = new PerformanceObserver((list) => list.getEntries().forEach(noteRequest));
  observer.observe({ type: "resource", buffered: true });
}

const isManifest = (url, type) => /\.(m3u8|mpd)(\?|#|$)/i.test(url) || /mpegurl|dash\+xml|vnd\.mpeg\.dash/i.test(type);

function noteRequest(e) {
  if (!/^(xmlhttprequest|fetch|video|audio|other|)$/.test(e.initiatorType) || !/^https?:/.test(e.name)) return;
  if (e.name.endsWith("#t=0")) return; // the extension's own look (extension/in-page.js)
  const at = clock(e.startTime);
  const note = requests.get(e.name);
  if (note) {
    note.last = at;
    note.times++;
    return;
  }
  // `inside`: a service worker of the page was asked first.
  const type = e.contentType ?? "";
  requests.set(e.name, { url: e.name, by: e.initiatorType, type, size: e.decodedBodySize || 0, first: at, last: at, times: 1, inside: e.workerStart > 0 });
  // A manifest is asked for once, at the start, and wanted later; so is a
  // reply that may have one inside. (Not all of them: live players may ask for
  // theirs under a new address every second.)
  const kept = isManifest(e.name, type) ? manifests : /json|xml|text\/plain/i.test(type) ? replies : null;
  if (kept?.size < MAX_LASTING) kept.add(e.name);
  if (requests.size <= MAX_REQUESTS) return;
  for (const url of requests.keys()) if (!manifests.has(url) && !replies.has(url)) return void requests.delete(url);
}

// --- Descriptions ----------------------------------------------------------------

const ranges = (r) => Array.from({ length: Math.min(r.length, 20) }, (_, i) => [+r.start(i).toFixed(3), +r.end(i).toFixed(3)]);

// A MediaSource given as srcObject (Facebook, players in a worker) leaves no
// address at all; a MediaStream there is a camera, a call or a drawing.
const isCamera = (video) => video.srcObject instanceof MediaStream;
const sourceOf = (video) => video.currentSrc || video.src || (video.srcObject && !isCamera(video) ? "blob:srcObject" : "");

// Live streams have no length. Shaka writes that as 2^32 seconds; others show
// how much there has been so far (`growing`).
const endless = (video) => video.duration > 1e8;
const figures = (video) => ({
  streamed: /^blob:/.test(sourceOf(video)),
  duration: Number.isFinite(video.duration) && !endless(video) ? video.duration : null,
  live: endless(video),
  growing: !endless(video) && video.duration - latest.get(video)?.atFirst >= 1,
  width: video.videoWidth,
  height: video.videoHeight,
});

/** Every video of the page, also those inside shadow roots. */
export function allVideos(root = document) {
  const found = [];
  const visit = (node) => {
    for (const element of node.querySelectorAll("*")) {
      if (element.localName === "video") found.push(element);
      const inner = element.shadowRoot ?? (element.localName.includes("-") ? globalThis.chrome?.dom?.openOrClosedShadowRoot?.(element) : null);
      if (inner) visit(inner);
    }
  };
  visit(root);
  return found;
}

// How to find the element again from the page's own world: its place in each
// root on the way down. Null inside a closed root, which that world cannot enter.
function pathTo(video) {
  const path = [];
  for (let node = video; ; ) {
    const root = node.getRootNode();
    path.unshift([...root.querySelectorAll(node.localName)].indexOf(node), node.localName);
    if (root === document) return path;
    if (!(root instanceof ShadowRoot) || root.mode !== "open") return null;
    node = root.host;
  }
}

/** What this frame has asked for: { url, by, type, size, first, last, times, inside }[] */
function requested() {
  watchRequests();
  observer.takeRecords().forEach(noteRequest);
  // The first call finds the browser's own list not delivered yet.
  if (!requests.size) performance.getEntriesByType("resource").forEach(noteRequest);
  return [...requests.values()];
}

/** @returns {VideoInfo} see docs/on-video-button.md */
export function inspect(video, asked = requested()) {
  const r = video.getBoundingClientRect();
  const all = document.querySelectorAll("video");
  const sources = [...video.querySelectorAll("source[src]")];
  const src = sourceOf(video) || sources[0]?.src || "";
  const load = latest.get(video);
  const titles = titlesFor(video);
  return {
    src,
    ...figures(video),
    sources: sources.map((s) => ({ url: s.src, type: s.type })),
    addresses: addressesNear(video, src),
    poster: video.poster || null,
    title: titles.title,
    titles,
    pageTitle: titles.document,
    camera: isCamera(video),
    protected: !!video.mediaKeys || !!load?.protected,
    time: video.currentTime,
    buffered: ranges(video.buffered),
    player: load?.player ?? null,
    since: load?.since ?? null,
    ready: load?.ready ?? null,
    // The other things this frame's players loaded, to tell whose stream is
    // whose. Those with the same `player` number are earlier ones of this very element.
    others: [
      ...loads.filter((l) => l !== load && l.streamed),
      ...[...all].filter((v) => v !== video && !latest.has(v)).map((v) => ({ since: null, ready: null, ...figures(v) })).filter((l) => l.streamed),
    ],
    requests: asked,
    opened: Math.round(performance.timeOrigin),
    path: pathTo(video),
    rect: { x: r.left, y: r.top, w: r.width, h: r.height },
    index: [...all].indexOf(video),
    count: all.length,
    frameUrl: location.href,
  };
}

// --- For the toolbar popup ----------------------------------------------------------

function thumbnail(video) {
  if (video.poster) return video.poster;
  if (video.readyState < 2 || !video.videoWidth) return null;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 192;
    canvas.height = Math.round((192 * video.videoHeight) / video.videoWidth);
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.7);
  } catch {
    return null; // cross-origin video without CORS taints the canvas
  }
}

const MAX_LISTED = 60; // of a wall of clips: nobody reads a longer list
const onScreen = (r) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;

// The extension's own world is out of the page's sight, so the popup can find
// these here (popup.js runs functions in every frame that call them).
globalThis.videoButton = {
  /** The videos of this frame, with what a list of them needs. `requests` is the same for all, so it comes once. */
  list() {
    const all = allVideos().map((video, index) => ({ video, index, box: video.getBoundingClientRect() }));
    const area = ({ box }) => box.width * box.height;
    const listed = all.length > MAX_LISTED ? all.toSorted((a, b) => onScreen(b.box) - onScreen(a.box) || area(b) - area(a)).slice(0, MAX_LISTED) : all;
    return {
      url: location.href,
      title: titlesFor(null).title,
      requests: requested(),
      videos: listed.map(({ video, index, box }) => ({
        ...inspect(video, null),
        place: index, // in elements()
        area: box.width * box.height,
        visible: onScreen(box),
        thumb: thumbnail(video),
        playing: !video.paused && !video.ended,
        started: video.currentTime > 0,
        // Hover/thumbnail previews: silent, looping or autoplaying, no controls.
        silentLoop: video.muted && (video.loop || video.autoplay) && !video.controls,
      })),
    };
  },
  /** The elements themselves. */
  elements: allVideos,
  /** What this page calls itself, or the player it shows in the frame at `address`. */
  titles: (address) => (address ? titlesForFrame(address) : titlesFor(null)),
};
