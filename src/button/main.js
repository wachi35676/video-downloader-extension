// The button on the video: point at a video, a small button shows at its top
// right, one click saves it.
//
//   door.js    looks out for a video in every frame, and calls for all the rest
//   find.js    which video the pointer is on, and what lies around it
//   place.js   where on the video there is room
//   view.js    the button itself
//   saves.js   which video was clicked, and how its save is going
//   words.js   what the button says
//   record.js  whether a video could be recorded, if nothing else works
//
// Runs in every frame with a video, in the extension's own world. One function
// decides what is shown, and where: look(). It runs a moment after something
// happened (pointer, wheel, focus, news about a save) and again every quarter
// second while the button is up. Otherwise nothing runs here.

import { follow, isOff, load, siteOf } from "../../extension/off.js";
import { ANSWER, ASK } from "../shared/channel.js";
import { anyVideo, cornerOf, focusedIn, homeOf, inTheWay, isAround, isHere, isInSight, isUnderPopover, pictureOf, searchRoots, videoAt, videoIn } from "./find.js";
import { inspect, noteLoad } from "./inspect.js";
import { findSpot, high, inset, overlap, shifted, wide } from "./place.js";
import { elementAt, lookAt, whyNot } from "./record.js";
import { addSave, forget, latestSaves, named, running, saveById, saveOf } from "./saves.js";
import { alive, CLICKED, HERE, HIDDEN, SHOWN } from "./signals.js";
import * as view from "./view.js";
import { face, reasonFor } from "./words.js";

// All in ms.
const ARRIVE = 120; // on a video this long: show. Crossing one shows nothing, and the player's own controls come first
const LEAVE = 250; // away from it this long: fade
const REST = 3000; // the pointer at rest this long: fade, as players do with their controls
const AGAIN = 250; // from one look to the next while the button is up
const PACE = 80; // … and at the very least
const SETTLE = 120; // since the last scrolling: nothing new shows while the page flies past
const NOTICE = 250; // a click this soon after the button came up under the pointer was not meant for it
const READ = 400; // … nor one this soon after it began to say something else, for that
const DONE = 1000; // … and this soon after "Saved" it was one more of the same, not "again, please"
const GROUND = 2000; // where it was clicked is its own this long, also when it has become smaller, or gone
const SAVED = 4000; // "Saved" stays this long wherever the pointer is
const FAILED = 12_000; // … and a failure, which has to be read
const STALE = 60_000; // a failure this old is no news: offer the download again

// Edge draws a bar of its own over a video that is pointed at: a window of the
// browser, in front of everything here. Measured in Edge 159 on videos from 200 to
// 640 px: in the middle, 20 to 60 px below the top edge, 76 px wide (40 on a small one).
const BAR = { width: 76, top: 20, bottom: 60 };
const NARROW = 320; // px: here the button with its word would reach that bar

const now = () => performance.now();

// --- What is known ----------------------------------------------------------------

let pointer = null; // { x, y, at, touch }: where it is in this frame, and when it last did something
let keyboard = null; // { video, control }: the first of a player's controls that Tab went to
let typed = -Infinity; // the last key while the button was up for the keyboard
let elsewhere = null; // the frame of the page in which the button is up, if it is another one
const isElsewhere = () => !!elsewhere && !elsewhere.closed;
let scrolled = -Infinity;

let wanted = null; // the video that should have the button …
let since = 0; // … and from when
let current = null; // the video that has it
let last = null; // … or had it last …
let left = -Infinity; // … until then
let resting = false; // it is only there for Tab, out of sight

// --- Switched off ---------------------------------------------------------------------
// In the toolbar popup, for the site of the page or for all. A frame goes with the
// page it is in. Nothing is shown then, and every click is the page's; a save that
// is on its way goes on.

let off = true; // until the setting is known, a moment after this script has come
let unfollow = () => {};
const site = () => siteOf(location.ancestorOrigins?.length ? location.ancestorOrigins[location.ancestorOrigins.length - 1] : location.href);

function heed(setting) {
  const was = off;
  off = isOff(setting, site());
  if (off === was) return;
  if (!off) return void soon(0);
  wanted = keyboard = press = clicked = null;
  if (current) leave();
}

function followSwitch() {
  let news = false; // a change that came before the answer
  try {
    unfollow = follow((setting) => ((news = true), heed(setting)));
    load().then((setting) => news || heed(setting), () => news || heed({ everywhere: false, sites: [] }));
  } catch {
    off = false; // the extension is gone; look() sees to that
  }
}

// --- Deciding ------------------------------------------------------------------------

let timer = 0;
let due = Infinity;
let looked = -Infinity;
let searched = -Infinity;

/** Look again in `ms`, or earlier if that was planned already. */
function soon(ms) {
  const at = now() + ms;
  if (at >= due) return;
  clearTimeout(timer);
  due = at;
  timer = setTimeout(look, ms);
}

/** A running save, or one that ended a moment ago: its button stays wherever the pointer is. */
const isNews = (save, t) => !!save && (running(save) || t - save.ended < (save.state === "failed" ? FAILED : SAVED));

/** The save whose state the video shows. */
function shown(video) {
  const save = saveOf(video);
  if (!save) return lookingFor && now() - lookingFor.heard < SILENT ? lookingFor : null;
  return save.state === "failed" && now() - save.ended > STALE ? null : save;
}

/** The video that should have the button now, or null. */
function choose(t) {
  resting = false;
  if (!pointer) menuOf = null;
  else {
    const { x, y, at, touch } = pointer;
    const onButton = !!current && !touch && view.hit(x, y); // a finger is gone again
    let video = videoAt(x, y);
    if (!video && at > searched && t - searched > 300) {
      searched = t;
      if (searchRoots(x, y)) video = videoAt(x, y);
    }
    if (!video && onButton) video = underButton(); // a message may be wider than its video
    if (video !== menuOf) menuOf = null;
    if (video && video !== menuOf && (onButton || t - at < REST || isNews(saveOf(video), t))) return video;
  }
  // Never pulled away from under the keyboard; but a player keeps the focus for
  // as long as the video plays, so it fades here too.
  const focused = view.isFocused() && isHere(current);
  if (focused || (isHere(keyboard?.control) && isHere(keyboard.video))) {
    const video = focused ? current : keyboard.video;
    resting = t - typed > (focused ? 3 * REST : REST) && !isNews(saveOf(video), t);
    return video;
  }
  if (isElsewhere()) return null;
  for (const save of latestSaves()) {
    const video = isNews(save, t) && save.video.deref();
    if (video && isHere(video) && saveOf(video) === save && isInSight(video)) return video;
  }
  return null;
}

function look() {
  due = Infinity;
  if (!alive() && !orphan) {
    const save = latestSaves().find((one) => running(one) && !one.known);
    if (!save) return retire();
    leaveBehind(save);
  }
  if (off || document.hidden) return;
  const t = (looked = now());
  const video = choose(t);
  if (video !== wanted) {
    wanted = video;
    // No waiting where it was a moment ago, nor for the keyboard, nor when the
    // page has put another player in the place of this one.
    const isSwapped = !!current && !isHere(current);
    since = video && (isSwapped || (video === last && t - left < 1000) || video === keyboard?.video) ? -Infinity : t;
  }
  let next = wanted || current || (pointer && t - pointer.at < REST && anyVideo()) ? AGAIN : Infinity;
  if (wanted && wanted === current) measure(wanted);
  else if (wanted) {
    if (t - scrolled < SETTLE) next = SETTLE;
    else if (t - since < ARRIVE) next = ARRIVE - (t - since);
    else measure(wanted);
  }
  if (current && wanted !== current && since > -Infinity) { // else it goes over to the next one at once
    if (!isHere(current) || t - since >= LEAVE) leave();
    else next = Math.min(next, LEAVE - (t - since));
  }
  if (next < Infinity && !(resting && wanted === current)) soon(next);
}

// How much of the video is to be seen, with everything cut off by the window,
// by scrolling boxes and by the frames around this one. The observer reports
// right after the browser has laid out the page, so measuring on from there
// costs the page no second layout.
const eye = new IntersectionObserver((entries) => {
  const { target, isIntersecting, intersectionRect, boundingClientRect } = entries.at(-1);
  if (target !== wanted) return;
  // On a busy page the report comes late, and the page has scrolled on meanwhile.
  const box = target.getBoundingClientRect();
  arrange(target, isIntersecting ? shifted(intersectionRect, box.left - boundingClientRect.left, box.top - boundingClientRect.top) : null);
});
function measure(video) {
  eye.disconnect();
  eye.observe(video);
}

// The player got another size, or was taken out of the page.
const shape = new ResizeObserver(() => current && soon(0));

// On a small player the browser's own ⋮ menu opens right over the button, and
// nothing tells a script about it, except that the browser knows whether
// anything is painted over the button. It stays away then, until the pointer
// has left that video. (In a frame the browser says so of everything, as long
// as something of the page around it reaches over the frame: only a change counts.)
let isClear = false;
const cover = new IntersectionObserver(
  (entries) => {
    const was = isClear;
    isClear = entries.at(-1).isVisible;
    if (isClear || !was || !current || !view.isShown()) return;
    menuOf = current;
    soon(0);
  },
  { trackVisibility: true, delay: 100 }
);

function leave() {
  last = current;
  left = now();
  // Scrolled away under the pointer, which has not moved: that counts, too.
  const wasUnder = !!pointer && !!under && left - under.at < 1000 && Math.hypot(pointer.x - under.x, pointer.y - under.y) < 3;
  parked = wasUnder || (pointer && view.hit(pointer.x, pointer.y)) ? pointer : null;
  current = null;
  shape.disconnect();
  cover.disconnect();
  view.hide();
  tell(false);
}

// --- Showing -----------------------------------------------------------------------------

let small = false; // is there only room for the icon?
let spot = null; // where on the visible part the button is: { right, top }
let home = null; // … and where it was with a short word: it goes back there after a message
let spotFor = ""; // … for which size of it
let sizeThen = ""; // … and how big the button was then
let checked = 0; // when that spot was last known to be free
let wasOn = false; // the pointer was on the button
let surprise = null; // { x, y, until }: the button has just come up under the pointer there
let parked = null; // the pointer was on the button when that went: from post to post of a feed it waits there for the next
let under = null; // { x, y, at }: where the pointer was when it was last on the button
let menuOf = null; // the video whose menu was opened, see `cover`
let doing = "save"; // what a click on the button does …
let turned = -Infinity; // … and since when, if that has changed before the person's eyes
const spots = new Map(); // size -> the spot that was free for it: the next one of that size gets it at once

/** The button belongs on `video`, of which `visible` is to be seen (a box; null: nothing). */
function arrange(video, visible) {
  const image = pictureOf(video);
  let area = visible && overlap(image, visible);
  const { scale, offsetLeft, offsetTop, width, height } = visualViewport;
  if (area && scale > 1.01) area = overlap(area, { left: offsetLeft, top: offsetTop, right: offsetLeft + width, bottom: offsetTop + height });
  if (!area || wide(area) < 72 || high(area) < 44) return void (current && leave());

  const wasThere = !!pointer && view.hit(pointer.x, pointer.y);
  const save = shown(video);
  if (save?.video && save.video.deref() !== video) save.video = new WeakRef(video);
  const moved = current !== video;
  const looks = facing(save, moved);
  const byKeyboard = !!keyboard && keyboard.video === video;
  if (moved || !view.isFocused()) {
    if (byKeyboard) view.open(keyboard.control, homeOf(keyboard.control, video));
    else view.open(video);
  }

  const t = now();
  const size = `${Math.round(wide(area))} ${Math.round(high(area))}`;
  const whole = { x: image.right - area.right < 1, y: area.top - image.top < 1 };
  const isNew = moved || size !== spotFor;
  if (isNew) home = null;
  if (isNew) small = wide(area) < NARROW || high(area) < 110; // … or three times its height
  view.draw(looks, small, !moved);
  const isOn = !moved && !!pointer && view.hit(pointer.x, pointer.y);
  // When the pointer gets there something may have opened in that place: a menu,
  // under the site's own button. After that it does not move under the pointer.
  // (A longer message needs more room.)
  const isLonger = looks.full && view.sizeNow() !== sizeThen; // … also when the pointer is on it: Edge's bar would hide it
  if (isNew || isLonger || (isOn ? !wasOn : view.sizeNow() !== sizeThen || t - checked > (t - since < 1000 ? 300 : 1000))) {
    const margin = inset(small ? 8 : wide(area) > 900 ? 16 : 12, cornerOf(video, area), 11);
    const kind = `${size} ${Math.round(margin)}`;
    spot = findRoom(video, area, margin, isNew ? spots.get(kind) : looks.full ? spot : home);
    if (!spot && !small) {
      view.draw(looks, (small = true), false);
      spot = findRoom(video, area, margin);
    }
    spot ??= findRoom(video, area, margin, null, 1) ?? { right: 8, top: 8 };
    spotFor = size;
    sizeThen = view.sizeNow();
    checked = t;
    if (!looks.full) home = spot;
    if (whole.x && whole.y && !looks.full) spots.set(kind, spot);
    if (spots.size > 50) spots.delete(spots.keys().next().value);
  }
  wasOn = isOn;

  const box = view.boxNow();
  const right = Math.max(area.right - spot.right, wide(box) + 4); // a long message stays in the window
  const top = area.top + Math.max(4, Math.min(spot.top, high(area) - high(box) - 4));
  view.put(right, top, whole, t - scrolled > SETTLE);
  if (resting) view.rest();
  else view.show(byKeyboard);
  if (pointer && !resting) {
    const isUnder = view.hit(pointer.x, pointer.y);
    view.hover(isUnder && !pointer.touch);
    if (isUnder) under = { x: pointer.x, y: pointer.y, at: t };
    const isParked = !!parked && Math.hypot(pointer.x - parked.x, pointer.y - parked.y) < 3;
    if (isUnder && !wasThere && !isParked) surprise = { x: pointer.x, y: pointer.y, until: t + NOTICE };
  }
  current = video;
  if (moved) {
    shape.disconnect();
    shape.observe(video);
    cover.disconnect();
    isClear = false;
    if (video.controls && high(area) < 320) view.watchWith(cover);
  }
  if (!isElsewhere()) tell(true);
}

function findRoom(video, area, margin, known, depth) {
  const box = view.boxNow();
  // Only a message is wide enough to get there, see NARROW.
  const { left, right, top } = pictureOf(video);
  const middle = (left + right) / 2;
  const bar = { left: middle - BAR.width / 2, right: middle + BAR.width / 2, top: top + BAR.top, bottom: top + BAR.bottom };
  const isUnderBar = (at) => wide(box) > 150 && at.left < bar.right && at.right > bar.left && at.top < bar.bottom && at.bottom > bar.top;
  return findSpot({ area, size: { width: wide(box), height: high(box) }, margin, known, depth, inTheWay: (at) => inTheWay(at, video, area) ?? (isUnderBar(at) ? bar : null) });
}

/** Shows at once what has changed about the current video's save. */
function refresh() {
  if (current) view.draw(facing(shown(current), false), small, true);
  soon(0);
}

function facing(save, moved) {
  const looks = face(save);
  const { does = "save" } = looks;
  if (moved) turned = -Infinity; // what the video before said is over
  else if (does !== doing) turned = now();
  doing = does;
  return looks;
}

// --- What happens on the page -----------------------------------------------------------------
// Whatever may have to be kept from the page comes by way of door.js, which has
// the first place on the window. The others are kept in a list, because
// document.open() takes them off (see there, too).

const quietly = { capture: true, passive: true };
const listeners = [];
function on(types, listener) {
  for (const type of types.split(" ")) listeners.push([type, listener, quietly]);
}
let own = []; // … without those that door.js calls
const listen = () => own.forEach((one) => addEventListener(...one)); // no effect on those that are still there
const roots = new MutationObserver(listen);
let closeDoor = () => {};

function onPointer(e) {
  if (!e.isTrusted) return;
  const t = now();
  pointer = { x: e.clientX, y: e.clientY, at: t, touch: e.pointerType === "touch" };
  elsewhere = null;
  if (current) view.hover(!pointer.touch && view.hit(pointer.x, pointer.y));
  soon(Math.max(0, looked + PACE - t));
}
on("pointermove wheel", onPointer); // with the wheel the page goes on under a pointer at rest

// Into a frame, which has a button of its own, or out of the window. (A finger
// is gone with every tap; there the time alone counts. A pen is lifted off
// anywhere.)
const isFrame = (el) => /^(iframe|frame|object|embed)$/.test(el?.localName);
on("pointerout", (e) => {
  if (!pointer || pointer.touch) return;
  const isOut = e.pointerType === "pen" || e.clientX <= 0 || e.clientY <= 0 || e.clientX >= innerWidth - 1 || e.clientY >= innerHeight - 1;
  if (!isFrame(e.relatedTarget) && (e.relatedTarget || !isOut)) return;
  pointer = null;
  if (wanted || current) soon(0);
});

on("scroll", (e) => {
  const video = wanted ?? current;
  if (video ? !isAround(e.target, video) : !(pointer && anyVideo())) return; // a chat beside it
  if (video) scrolled = now();
  soon(current ? 50 : SETTLE);
});
on("resize visibilitychange", () => (current || wanted) && soon(0));

// Players come, go and change under a pointer at rest: previews, feeds that
// give the same element the next post. (Inside a shadow root it takes until the
// next regular look.)
on("loadstart loadedmetadata emptied", () => (current || (pointer && now() - pointer.at < REST)) && soon(0));

on("pagehide", () => current && leave()); // a frame that goes tells the others
on("pageshow", (e) => {
  if (!e.persisted) return;
  // Back from the browser's cache of pages: the news of the meantime are lost, so ask for them.
  for (const save of latestSaves()) save.heard = -Infinity;
  watch();
});

// What comes into the top layer covers the button; and a dialog may have come
// between it and its video, or gone. ("toggle" is for dialogs and popovers.)
on("fullscreenchange toggle", (e) => {
  if (!anyVideo() || view.isOurs(e.target) || e.target.localName === "details") return;
  if (current) view.raise();
  checked = -Infinity;
  soon(0);
});

// Tab to one of a player's controls brings the button, and the next Tab goes to it.
let tabbed = false;
on("keydown keypress keyup", (e) => {
  const pressed = e.type === "keydown";
  if (pressed) tabbed = e.key === "Tab" || (tabbed && e.key === "Shift");
  // On the button these press it, and are not a player's shortcuts. The browser still acts on them …
  if ((e.key === "Enter" || e.key === " ") && view.isOurs(e.target)) {
    e.stopImmediatePropagation();
    if (resting) e.preventDefault(); // … unless nobody could see what they would press
  }
  if (pressed && (keyboard || view.isFocused())) {
    typed = now();
    soon(0);
  }
});
on("focusin", (e) => {
  if (view.isOurs(e.target)) return;
  const control = focusedIn(e.target);
  const video = tabbed && control ? videoIn(control) : null;
  if (video && video === keyboard?.video) return; // it keeps its place in the order
  if (!video && !keyboard) return;
  keyboard = video && { video, control };
  typed = now();
  soon(0);
});
on("focusout", (e) => {
  if (!keyboard || e.relatedTarget) return;
  keyboard = null; // to nothing, or to another window
  soon(0);
});

// One button on the page: a frame that shows it tells the others, which take
// theirs back (a save may still be running there). door.js keeps these messages
// from the page.
let told = false;

function tell(isShown) {
  if (told === isShown || (window === top && !window.length)) return;
  if (isShown && !pointer && !keyboard) return; // only here because of a save
  told = isShown;
  const visit = (frame) => {
    if (frame !== window) frame.postMessage(isShown ? SHOWN : HIDDEN, { targetOrigin: "*", includeUserActivation: true });
    for (let i = 0; i < frame.length; i++) visit(frame[i]);
  };
  visit(top);
}
on("message", (e) => {
  if (e.data === SHOWN) {
    elsewhere = e.source;
    keyboard = null;
    told = false; // that is the one they know of now
    // The pointer is there now, whether or not this frame was told that it left.
    if (pointer && now() - pointer.at > PACE) pointer = null;
  } else if (e.source === elsewhere) elsewhere = null;
  if (current || !elsewhere) soon(0);
});

// --- Clicks -----------------------------------------------------------------------------------------
// The page must not see a click on the button: it would pause the video, follow
// a link, close a dialog. It is known by its position: the element under the
// pointer is the page's (see view.js).

let press = null; // the pointer went down on the button: { video, main }; everything up to the click is ours
let clicked = null; // … and where it did so the last time: { x, y, at }

on("pointerdown mousedown pointerup mouseup click dblclick auxclick contextmenu pointercancel touchstart touchend", onPress);

function onPress(e) {
  if (!e.isTrusted) return; // made up by a script
  // No pointer gets to the button itself: this is a key, or a screen reader that presses it.
  const isAsked = view.isHost(e.target) || (e.type === "click" && e.detail === 0 && view.isOurs(e.target));
  if (e.type === "pointerdown" && !isAsked) {
    tabbed = false;
    if (e.pointerType === "touch") onPointer(e);
    const { clientX: x, clientY: y } = e;
    const isOn = !!current && view.hit(x, y) && isMeant(e);
    const video = isOn ? underButton() : null;
    press = isOn && !isUnderPopover(x, y, video ?? current) ? { video, main: e.button === 0 } : null;
    if (press?.main) {
      view.press(true);
      clicked = { x, y, at: now() };
    } else if (!press && clicked && now() - clicked.at < GROUND && Math.hypot(x - clicked.x, y - clicked.y) < 12) {
      // The second click, by habit, after "Try again" has made way for a shorter word: not for the page either.
      press = { video: null, main: false };
    }
  }
  if (!isAsked && !press) {
    if (e.type !== "click" || !current) return;
    checked = -Infinity; // that may have opened a menu, …
    wasOn = false; // … or been meant for one that covers the button
    return soon(PACE);
  }
  e.stopImmediatePropagation();
  if (e.cancelable) e.preventDefault();
  if (isAsked) return void (e.type === "click" && activate(current));
  if (e.type !== "pointerup" && e.type !== "pointercancel") return;
  view.press(false);
  if (e.type === "pointerup" && press.main && view.hit(e.clientX, e.clientY)) activate(press.video);
  const done = press; // the click that follows is still part of it
  setTimeout(() => press === done && (press = null), 50);
}

/** Not when the button has only just come up where the pointer already was: that click was on its way to the page. */
function isMeant(e) {
  if (!surprise || now() > surprise.until) return true;
  return e.pointerType !== "touch" && Math.hypot(e.clientX - surprise.x, e.clientY - surprise.y) > 6;
}

/** The video under the button at this moment: feeds swap their players while the pointer rests. */
function underButton() {
  const { left, right, top, bottom } = view.boxSeen();
  const found = [right - 4, (left + right) / 2, left + 4].map((x) => videoAt(x, top + 4) ?? videoAt(x, bottom - 4));
  // A message may be wider than its video, and reach over the next one.
  return found.includes(current) ? current : (found.find(Boolean) ?? null);
}

let activated = { video: null, at: 0 };

function activate(video) {
  if (!video) return;
  const save = shown(video);
  // A click that was on its way while "99%" became "Reload the page …" was not meant for that.
  if (now() - turned < (save?.state === "done" ? DONE : READ)) return;
  const { does = "save" } = face(save);
  if (does === "reload") return reload();
  // The second half of a double click does nothing, whatever became of the first.
  if (activated.video?.deref() === video && now() - activated.at < 1000) return;
  if (does === "nothing") return;
  activated = { video: new WeakRef(video), at: now() };
  if (does === "stop") stop(save);
  else start(video, does === "record" ? save : null);
}

function reload() {
  try {
    top.location.reload();
  } catch {
    location.reload(); // the page around this frame is another site's
  }
}

// --- Saving ---------------------------------------------------------------------------------------------
// The messages are described in docs/on-video-button.md. The browser stops the
// worker whenever it likes, so every message may get lost, and nothing here
// waits for an answer to show that something happened.

const SILENT = 10_000; // no news of a running save for this long: ask

/** @param offer the save that failed, when the person agreed to have the page loaded again for a recording */
async function start(video, offer) {
  const save = addSave(video);
  refresh();
  setTimeout(watch, SILENT);
  try {
    if (!alive()) throw new Error("the extension is gone");
    const about = inspect(video); // now: soon the element may play another post
    if (offer) {
      const look = lookAt(video);
      if (!look) return hear(save, { state: "failed", reason: "notFound" }); // it could be recorded a moment ago
      // `typed`: they have read that what they typed will be lost. The worker looks again, and rather asks once more.
      return void (await send(save, "save", { video: about, record: true, typed: offer.typed, quick: true, look }));
    }
    const canRecord = whyNot(video) === null;
    const { source, error } = await askSite(video);
    if (!named(save, source)) return refresh();
    await send(save, "save", { video: about, source, siteError: error, canRecord });
  } catch (e) {
    lost(save, e);
  }
}

function stop(save) {
  save.stopping = true;
  refresh();
  send(save, "save-stop").catch((e) => lost(save, e));
}

const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Sends a message about a save until the worker says it has it. It may get the
 * same one twice that way; the id tells it so, and there is still one file.
 */
async function send(save, type, more) {
  const from = now();
  // News say so, too. While it goes on recording it has not heard that it is to stop.
  const isTaken = () => (type === "save-stop" ? save.state !== "recording" : save.heard > from);
  let problem = "no answer";
  for (let tries = 0; tries < 3 && alive(); tries++) {
    if (tries) await later(1000);
    if (isTaken()) return null;
    try {
      const answer = await Promise.race([chrome.runtime.sendMessage({ type, id: save.id, ...more }), later(5000)]);
      if (answer?.ok || answer?.state) return (save.known = true), answer;
    } catch (e) {
      problem = e.message;
    }
  }
  if (isTaken()) return null;
  throw new Error(problem);
}

/** The worker cannot be reached: say so, a click tries again. */
function lost(save, e) {
  if (retired || !running(save)) return;
  console.debug(`[video button] ${e?.message ?? e}`);
  if (alive()) hear(save, { state: "failed", reason: "silence" });
  else leaveBehind(save);
}

/** Asks after saves that nothing was heard of for a while. The worker may have been stopped, or not know them any more. */
let watching = 0;
function watch() {
  clearTimeout(watching);
  const open = latestSaves().filter(running);
  if (!open.length || !alive()) return;
  for (const save of open) {
    if (!save.known || now() - save.heard < SILENT) continue; // else the site is still looking for it, or send() is at it
    save.heard = now();
    send(save, "save-check").then(
      (answer) => answer && running(save) && hear(save, answer),
      (e) => lost(save, e)
    );
  }
  watching = setTimeout(watch, SILENT / 4);
}

// The page was loaded again for a recording, which this new document knows
// nothing of. The worker says which video it is, as soon as that was found.
let lookingFor = null; // until then: whichever video the pointer is on tells what is going on

function adopt({ id, path, state, waiting }) {
  const video = path && elementAt(path);
  if (video) {
    lookingFor = null;
    setTimeout(watch, SILENT);
    return Object.assign(addSave(video, id), { known: true });
  }
  lookingFor = waiting && running({ state }) ? { state, waiting, heard: now() } : null;
  refresh();
  return null;
}

/** News about a save. */
function hear(save, news) {
  const { state, reason, text = null, progress = state === "downloading" ? save.progress : null } = news;
  const failed = state === "failed";
  Object.assign(save, { state, progress, text, reason: failed ? (reason ?? reasonFor(text)) : null, heard: now(), known: true });
  if (failed && !reason) save.text = null; // a technical one, no words for the button
  for (const flag of ["paused", "live", "silent", "record", "typed"]) save[flag] = !!news[flag];
  save.takes = Number(news.takes) || save.length || save.marks.find((mark) => mark.duration)?.duration || 0; // the recording it offers, in seconds
  save.waiting = news.waiting || false; // "play" or "advert"
  save.lesser = news.lesser || 0; // so many lines, though the site has the video in better quality
  if (state !== "recording") save.stopping = false;
  if (!running(save)) save.ended = now();
  if (failed) console.debug(`[video button] ${save.reason}: ${text}`);
  if (state === "cancelled" || save.reason === "cancelled") forget(save); // by the person: as if nothing had been
  refresh();
}

function onMessage(message, sender, sendResponse) {
  // The worker is about to load the extension again. Only who is in the middle of something answers.
  if (message.type === "save-near") return void ((current || latestSaves().some(running)) && sendResponse(true));
  if (message.type !== "save-state") return;
  const save = saveById(message.id) ?? adopt(message);
  if (save) hear(save, message);
  // Can the person see it? If not, the worker may say it with a notification.
  sendResponse(!!save && !!current && !document.hidden && saveOf(current) === save);
}

/** Is there a script of ours that may answer? Anywhere else an answer would be the page's own. */
function hasScript() {
  const isHost = (pattern) => {
    const host = pattern.split("/")[2]; // "x.com", or "*.x.com" for that and everything below it
    return host[0] === "*" ? `.${location.hostname}`.endsWith(host.slice(1)) : host === location.hostname;
  };
  return chrome.runtime.getManifest().content_scripts.some(({ world, matches }) => world === "MAIN" && matches.some(isHost));
}

let asked = 0;
/** What the site's own script knows about this video, or null. */
async function askSite(video) {
  if (!hasScript()) return { source: null };
  const n = ++asked;
  return new Promise((resolve) => {
    const answered = (e) => {
      let answer = null;
      try {
        answer = JSON.parse(e.detail);
      } catch {} // the page's own idea of an answer
      if (answer?.n === n) done(answer.source, answer.error);
    };
    const waiting = setTimeout(() => done(null, "no answer"), 12_000);
    const done = (source, error) => {
      clearTimeout(waiting);
      removeEventListener(ANSWER, answered);
      resolve({ source, error });
    };
    addEventListener(ANSWER, answered);
    const ask = new CustomEvent(ASK, { detail: JSON.stringify({ n }), cancelable: true, composed: true });
    if (video.dispatchEvent(ask)) done(null); // nobody claimed it: no script for this site
  });
}

// --- Coming and going ----------------------------------------------------------------------------------------
// The extension can be updated, switched off or removed while the page is open.
// This script then goes on without it, and has to go by itself. After an update
// the worker puts the new one into the page (extension/fresh.js), which says so;
// a click that the old one could not get rid of is handed over to it.

let orphan = null; // the save of such a click
let retired = false;

function leaveBehind(save) {
  if (orphan === save) return;
  orphan = save; // its button turns on: the new script may be here in a moment
  setTimeout(() => {
    if (retired || orphan !== save || !running(save)) return;
    hear(save, { state: "failed", reason: "stopped" });
    setTimeout(retire, FAILED);
  }, 3000);
}

on(HERE, () => {
  if (alive()) return; // somebody else's idea
  const save = latestSaves().find((one) => running(one) && !one.known);
  const box = save?.video.deref()?.getBoundingClientRect();
  retire();
  if (box) dispatchEvent(new CustomEvent(CLICKED, { detail: `${(box.left + box.right) / 2} ${(Math.max(box.top, 0) + Math.min(box.bottom, innerHeight)) / 2}` }));
});

/** Leaves the page as if it had never been there. */
function retire() {
  retired = true;
  closeDoor();
  for (const one of own) removeEventListener(...one);
  for (const observer of [roots, eye, shape, cover]) observer.disconnect();
  if (current) tell(false);
  wanted = current = orphan = null;
  view.remove();
  try {
    unfollow();
  } catch {} // the extension is gone, and its events with it
  clearTimeout(watching);
  clearTimeout(timer);
  due = -Infinity; // nothing is planned any more
}

// This is the new one, and that was the click. (Only door.js can say so, not the page.)
on(CLICKED, (e) => {
  const point = e.detail.split(" ").map(Number);
  searchRoots(...point);
  activate(videoAt(...point));
});

/**
 * Called by door.js once there is a video in this frame.
 * @param held the types of events that it passes on
 * @param first the event that told of the video, if it was one
 * @param pointer the event that said where the pointer is, if it is in this frame
 * @param close takes the door off the page
 * @returns the listeners for those types: { [type]: listener }
 */
export function enter({ held, first, pointer: moved, close }) {
  closeDoor = close;
  if (first?.type === "loadstart") noteLoad(first); // too late for the listener of its own
  if (moved) {
    onPointer(moved);
    pointer.at = moved.timeStamp; // at rest since then
  }
  chrome.runtime.onMessage.addListener(onMessage);
  followSwitch();
  const isHeld = ([type]) => held.includes(type);
  own = listeners.filter((one) => !isHeld(one));
  listen();
  roots.observe(document, { childList: true });
  return Object.fromEntries(listeners.filter(isHeld));
}
