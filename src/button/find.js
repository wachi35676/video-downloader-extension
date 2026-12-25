// Which video is the pointer on, and what lies around it?
//
// Goes by where things are, not by what gets the events: players put layers
// over their <video>, or take pointer events away from it altogether.
//
// Everything here only reads the page, and only when main.js asks.

import { around, high, holds, overlap, picture, wide, within } from "./place.js";

const all = document.getElementsByTagName("video"); // the browser keeps this up to date
const roots = new Set(); // shadow roots with a video in them that the pointer has come across

// Components keep their insides in a shadow root, closed ones too. Only these
// can have one; what the browser builds its own controls from is not our business.
const COMPONENT = /-|^(article|aside|blockquote|body|div|footer|h[1-6]|header|main|nav|p|section|span)$/;
function insides(el) {
  if (!COMPONENT.test(el.localName)) return null;
  try {
    return chrome.dom.openOrClosedShadowRoot(el);
  } catch {
    return el.shadowRoot; // not an HTML element, or the extension was updated under the page
  }
}

const parentOf = (el) => el.assignedSlot ?? el.parentElement ?? el.getRootNode().host ?? null;

/** Is `el` around the video (or the video itself), also from outside its shadow root? */
export function isAround(el, video) {
  for (let node = video; node; node = node.getRootNode().host) if (el.contains(node)) return true;
  return false;
}

/** Is `el` earlier in the page than the video? */
function comesBefore(el, video) {
  let node = video;
  while (node && node.getRootNode() !== el.getRootNode()) node = node.getRootNode().host;
  return !node || !!(el.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING);
}

/**
 * Everything under a point that takes part in clicks, front first, insides
 * before their hosts. `met` is told about the shadow roots on the way.
 */
function stackAt(x, y, met = null, scope = document) {
  const stack = [];
  for (const el of scope.elementsFromPoint(x, y)) {
    if (el.getRootNode() !== scope) continue; // of the document around it, which has its own turn
    const root = insides(el);
    if (root) {
      met?.(root);
      stack.push(...stackAt(x, y, met, root));
    }
    stack.push(el);
  }
  return stack;
}

const remember = (root) => {
  if (!roots.has(root) && root.querySelector("video")) roots.add(root);
};

function* videos() {
  yield* all;
  for (const root of roots) {
    if (root.host.isConnected) yield* root.querySelectorAll("video");
    else roots.delete(root);
  }
}

/** Is there any video on this page, as far as is known? Costs next to nothing. */
export const anyVideo = () => all.length > 0 || roots.size > 0;

/** Has the pointer come to a shadow root with a video in it? (Needs a hit test, so not for every move.) */
export function searchRoots(x, y) {
  const before = roots.size;
  stackAt(x, y, remember);
  return roots.size > before;
}

// --- Is it a video to save? -----------------------------------------------------

const bigEnough = (box) => Math.min(wide(box), high(box)) >= 72 && Math.max(wide(box), high(box)) >= 120;

// A camera, a call, a drawing: there is no video behind it to download.
const isCamera = (video) => typeof MediaStream === "function" && video.srcObject instanceof MediaStream;

// (A little opacity is as good as none: it keeps a hidden clip playing.)
const SEEN = { checkOpacity: true, checkVisibilityCSS: true };
const isSeen = (video) => video.checkVisibility(SEEN) && getComputedStyle(video).opacity > 0.1;

/**
 * Upscalers, viewers for 360° and some adverts hide the <video> itself, and
 * paint its picture into a canvas, or a second <video>, of the same player.
 * @returns what shows the picture of this hidden video; null when nobody can see it
 */
function painterOf(video, box) {
  const paints = (el) => {
    // A canvas of a few pixels is a blurred placeholder; a video with a file of its own is another clip.
    if (el.localName === "canvas" ? Math.min(el.width, el.height) < 120 : el === video || !isCamera(el)) return false;
    const its = el.getBoundingClientRect();
    return overlaps(its, box, 0.9) && within(its, box, 0.1 * Math.max(wide(box), high(box))) && el.checkVisibility(SEEN);
  };
  if (painters.has(video) && paints(painters.get(video))) return painters.get(video);
  let player = parentOf(video);
  while (player && getComputedStyle(player).display === "contents") player = parentOf(player);
  // Hidden with everything around it: the next clip, a preview that waits for the pointer.
  if (!player?.checkVisibility(SEEN)) return null;
  // The player is what is around the video and has its size.
  const isPlayer = (el) => !!el && within(el.getBoundingClientRect(), box, 0.1 * high(box));
  for (let i = 0; i < 4 && isPlayer(parentOf(player)); i++) player = parentOf(player);
  for (const el of isPlayer(player) ? player.querySelectorAll("*") : player.children) {
    for (const part of el.localName.includes("-") ? (insides(el) ?? el).querySelectorAll("canvas,video") : [el]) {
      if (paints(part)) return painters.set(video, part), part;
    }
  }
  return null;
}
const painters = new WeakMap(); // … as it was found the last time

const hasSource = (video) => !!(video.currentSrc || video.src || video.srcObject || video.querySelector("source"));

function opacityOf(color) {
  const alpha = color.match(/\/\s*([\d.]+)(%?)\s*\)$/) ?? color.match(/^rgba\(.*,\s*([\d.]+)()\)$/);
  return alpha ? alpha[1] / (alpha[2] ? 100 : 1) : 1;
}

const REPLACED = /^(img|picture|canvas|video|iframe|embed|object)$/;

/** How much of what is behind it an element hides: 0 to 1. */
function density(el) {
  const style = getComputedStyle(el);
  const own = REPLACED.test(el.localName) || style.backgroundImage.includes("url(") ? 1 : opacityOf(style.backgroundColor);
  return own * style.opacity;
}

const overlaps = (inner, outer, part) => wide(inner) >= wide(outer) * part && high(inner) >= high(outer) * part;

/**
 * Is the video out of sight at this point, because a dialog, a menu or the
 * page's own header is in front of it? What belongs to the player does not
 * count: controls, a poster, a layer that takes the clicks.
 */
function isCovered(video, box, stack, painter) {
  const screen = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
  const grown = 0.1 * Math.min(wide(box), high(box));
  const listed = stack.includes(video);
  for (const el of stack) {
    if (el === video || el === painter) return false;
    if (isAround(el, video)) continue; // its background is behind the video
    if (el.matches(":modal")) return true;
    // A video that takes no part in clicks is not in the list: take what comes
    // earlier in the page to be behind it.
    if (!listed && comesBefore(el, video)) continue;
    if (el.localName === "iframe") return true; // an advert over the player, which has a button of its own
    const its = el.getBoundingClientRect();
    if (within(its, box, grown)) continue;
    const hides = density(el);
    if (hides > 0.6) return true;
    if (hides >= 0.1 && overlaps(its, screen, 0.9)) return true; // the page is dimmed for a dialog
  }
  return false;
}

/** Is this point outside what a scrolling or clipping box around the video lets through? */
function isClipped(video, x, y) {
  for (let el = parentOf(video); el; el = parentOf(el)) {
    if (el === document.body || el === document.documentElement) return false;
    if (!holds(el.getBoundingClientRect(), x, y) && getComputedStyle(el).overflow !== "visible") return true;
  }
  return false;
}

// A silent, endless clip across the whole page with the page's words on it is
// wallpaper. Everything has to agree: a button too many beats one too few.
const worded = new WeakMap(); // <video> -> does the page write on it?
function isWallpaper(video, box) {
  if (!video.muted || !video.loop || video.controls || video.webkitAudioDecodedByteCount > 0) return false;
  if (window !== top || innerWidth < 700 || wide(box) < innerWidth * 0.95 || document.fullscreenElement) return false;
  if (!worded.has(video)) {
    let hero = video;
    for (let el = parentOf(video); el && el !== document.body && within(el.getBoundingClientRect(), box, 0.15 * high(box)); el = parentOf(el)) hero = el;
    worded.set(video, hero.innerText.trim().length > 12);
  }
  return worded.get(video);
}

/**
 * The video at a point of the window, or null.
 *
 * Several can lie on top of each other: a player's next clip, an advert, a
 * small one in the corner of a big one.
 */
export function videoAt(x, y) {
  const found = [];
  for (const video of videos()) {
    const box = video.getBoundingClientRect();
    if (holds(box, x, y) && bigEnough(box)) found.push({ video, box });
  }
  if (!found.length) return null;

  const stack = stackAt(x, y, remember);
  const depth = ({ video }) => (stack.includes(video) ? stack.indexOf(video) : Infinity);
  const isInSight = ({ video, box, painter }) => {
    // Not in the stack: it takes no part in clicks, is clipped away here, or a dialog has made it inert.
    if (!stack.includes(video) && (isClipped(video, x, y) || isBehindModal(video))) return false;
    return !isCovered(video, box, stack, painter);
  };
  const clips = found.filter(({ video }) => !isCamera(video));
  let good = clips.filter(({ video }) => isSeen(video)).filter(isInSight);
  if (!good.length) good = clips.filter((clip) => (clip.painter = painterOf(clip.video, clip.box))).filter(isInSight);
  good.sort(
    (a, b) =>
      hasSource(b.video) - hasSource(a.video) ||
      (depth(a) === depth(b) ? 0 : depth(a) - depth(b)) ||
      wide(a.box) * high(a.box) - wide(b.box) * high(b.box) ||
      a.video.paused - b.video.paused
  );
  const best = good[0];
  return best && !isWallpaper(best.video, best.box) ? best.video : null;
}

/**
 * Has a component opened something over this point? A popover inside a shadow
 * root comes into the top layer, above the button, and no event tells of it.
 */
export function isUnderPopover(x, y, video) {
  for (const el of stackAt(x, y)) {
    if (isAround(el, video)) return false;
    for (let up = el; up; up = parentOf(up)) {
      if (up.getRootNode() !== document && up.matches(":popover-open, :modal") && !isAround(up, video)) return true;
    }
  }
  return false;
}

/** Is there nothing in front of this video, a dialog for example? Two places have to do. */
export function isInSight(video) {
  const box = overlap(video.getBoundingClientRect(), { left: 0, top: 0, right: innerWidth, bottom: innerHeight });
  const x = (box.left + box.right) / 2;
  return videoAt(x, (box.top + box.bottom) / 2) === video || videoAt(Math.max(x, box.right - 24), Math.min(box.top + 24, box.bottom - 1)) === video;
}

/** The video that a focused control belongs to: it is one, lies on one, or has one in it, as the posts of a feed do. */
export function videoIn(control) {
  if (control.localName === "video") return control;
  const at = (box) => {
    const x = (Math.max(box.left, 0) + Math.min(box.right, innerWidth)) / 2;
    const y = (Math.max(box.top, 0) + Math.min(box.bottom, innerHeight)) / 2;
    return videoAt(x, y) ?? (searchRoots(x, y) ? videoAt(x, y) : null); // the pointer may never have been there
  };
  return at(control.getBoundingClientRect()) ?? [...control.querySelectorAll("video")].find((video) => at(video.getBoundingClientRect()) === video) ?? null;
}

/** Is it in this page, and not in the page of a frame or of a small window it was moved to? */
export const isHere = (el) => !!el?.isConnected && el.ownerDocument === document;

/** Is a modal dialog, or something else shown full screen, open in front of the video? */
function isBehindModal(video) {
  const modal = [...document.querySelectorAll(":modal")].at(-1);
  return !!modal && !isAround(modal, video);
}

/** What has the focus, when a component says that something in it has. */
export function focusedIn(el) {
  for (let inner = el; inner; inner = insides(inner)?.activeElement) el = inner;
  return el;
}

/**
 * Where the keyboard can get from a player's control to its button: inside the
 * same component, or the dialog or full-screen player that holds the video.
 */
export function homeOf(control, video) {
  const root = control.getRootNode();
  if (root !== document) return root;
  const modal = [...document.querySelectorAll(":modal")].at(-1);
  return modal && modal !== video && isAround(modal, video) ? modal : document.documentElement;
}

// --- Where on it is there room? ---------------------------------------------------

/** The part of the element that shows the picture, in the window's pixels. */
export function pictureOf(video) {
  const box = video.getBoundingClientRect();
  const scale = wide(box) / video.offsetWidth;
  // Turned on its side: leave it.
  if (!(Math.abs(high(box) / video.offsetHeight / scale - 1) < 0.1)) return box;
  const style = getComputedStyle(video);
  return picture(box, { width: video.videoWidth, height: video.videoHeight, fit: style.objectFit, position: style.objectPosition, scale });
}

/** The radius of the rounded corner that cuts off the area's top right, by the player or by a box around it. */
export function cornerOf(video, area) {
  let radius = 0;
  for (let el = video, i = 0; el && i < 10; el = parentOf(el), i++) {
    const box = el.getBoundingClientRect();
    if (Math.abs(box.right - area.right) > 2 || Math.abs(box.top - area.top) > 2) continue;
    const style = getComputedStyle(el);
    if (el !== video && style.overflow === "visible") continue;
    const own = style.borderTopRightRadius;
    radius = Math.max(radius, own.includes("%") ? (parseFloat(own) / 100) * Math.min(wide(box), high(box)) : parseFloat(own) || 0);
  }
  return radius;
}

const CONTROLS =
  "a[href],button,input,select,textarea,summary,label,[onclick],[tabindex='0']," +
  ["button", "link", "slider", "switch", "checkbox", "tab", "menuitem", "combobox"].map((role) => `[role=${role}]`).join();

/** The box of the control, or of the foreign thing, that an element in front of the video is part of. */
function obstacle(el, video, area) {
  // As big as the player: a layer that takes its clicks, not a control.
  const small = (box) => wide(box) < wide(area) * 0.8 || high(box) < high(area) * 0.5;
  const control = el.closest(CONTROLS);
  if (control && !isAround(control, video)) {
    const box = control.getBoundingClientRect();
    if (small(box)) return box;
  }
  const own = el.getBoundingClientRect();
  if (el.closest("svg") && Math.max(wide(own), high(own)) <= 64) return own; // an icon: a control in all likelihood
  if (getComputedStyle(el).cursor === "pointer") {
    // The hand is inherited: whatever first shows it is the thing to click.
    let outer = el;
    for (let up = parentOf(el); up && getComputedStyle(up).cursor === "pointer"; up = parentOf(up)) outer = up;
    const box = outer.getBoundingClientRect();
    if (!isAround(outer, video) && small(box)) return box;
  }
  // The page's header, a menu, a picture somebody laid over the corner.
  return small(own) && density(el) > 0.6 ? own : null;
}

/** The box of everything a button at `box` would cover that somebody may want to click; null when it is in nobody's way. */
export function inTheWay(box, video, area) {
  let hit = null;
  // Points close enough together to find an icon of 16 pixels.
  const points = (from, to) => {
    const n = Math.ceil((to - from) / 14);
    return Array.from({ length: n + 1 }, (_, i) => from + ((to - from) * i) / n);
  };
  for (const x of points(box.left - 2, box.right + 2)) {
    for (const y of points(box.top - 2, box.bottom + 2)) {
      if (hit && holds(hit, x, y)) continue;
      for (const el of stackAt(x, y)) {
        if (isAround(el, video)) break; // the video itself, and what is behind it
        const its = obstacle(el, video, area);
        if (!its) continue;
        hit = around(hit, its);
        break;
      }
    }
  }
  return hit;
}
