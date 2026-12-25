// Can this <video> be recorded, and how will it be recognised afterwards?
//
// Runs next to the person's player, on a click. It only reads.

import { pictureOf } from "./likeness.js";

// Never here: these have scripts of their own, show their videos in feeds that
// look different after every loading, and take unusual visits for robots.
const NOT_HERE = /(^|\.)(youtube(-nocookie)?|youtu|x|twitter|instagram|facebook|fb|threads|tiktok|reddit)\.(com|be|watch|net)$/;

const lengths = new WeakMap(); // video -> how long it was when somebody last asked

/** Many players give a live stream a length, too: it grows, and its beginning is thrown away. */
function isLive(video) {
  const { duration, seekable } = video;
  const before = lengths.get(video) ?? duration;
  lengths.set(video, duration);
  return duration === Infinity || duration - before > 0.5 || (seekable.length > 0 && seekable.start(0) > 1);
}

/**
 * The instant answer: null when the last resort could save this video, else why not:
 * "site", "file" (it has an address of its own), "camera", "protected", "live", "empty" (nothing loaded yet) or
 * "old" (a browser before version 140, without what link.js needs).
 */
export function whyNot(video) {
  if (!Uint8Array.prototype.toBase64) return "old";
  if (NOT_HERE.test(location.hostname) || !/^https?:$/.test(location.protocol)) return "site";
  if (video.mediaKeys) return "protected";
  if (video.srcObject instanceof MediaStream) return "camera";
  const address = video.currentSrc || video.src;
  if (!address.startsWith("blob:") && !video.srcObject) return address ? "file" : "empty";
  if (isLive(video)) return "live";
  return video.duration > 0 ? null : "empty";
}

/**
 * What it takes to find this video again once the page was loaded again; null when it cannot be recorded.
 * @typedef {object} Look
 * @property {number} duration
 * @property {number} time       where it was
 * @property {number[]|null} picture  what it showed there, very small (likeness.js)
 * @property {{ x, y, width, height }} box
 * @property {{ x, y }} scroll
 * @returns {Look|null}
 */
export function lookAt(video) {
  if (whyNot(video)) return null;
  const { x, y, width, height } = video.getBoundingClientRect();
  return { duration: video.duration, time: video.currentTime, picture: pictureOf(video), box: { x, y, width, height }, scroll: { x: scrollX, y: scrollY } };
}

/** The way to an element from the document through open shadow roots, to find it from the extension's own world. */
export function pathTo(element) {
  const path = [];
  for (let node = element; node; node = node.getRootNode().host) path.unshift([...node.getRootNode().querySelectorAll(node.localName)].indexOf(node), node.localName);
  return path;
}

export function elementAt(path) {
  let element = null;
  for (let i = 0, root = document; i < path.length && root; i += 2, root = element?.shadowRoot) element = root.querySelectorAll(path[i + 1])[path[i]] ?? null;
  return element;
}
