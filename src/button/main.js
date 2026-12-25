// The button on the video: point at a video, a small button shows at its top
// right, one click saves it.
//
//   find.js   which video the pointer is on, and what lies around it
//   place.js  where on the video there is room
//   view.js   the button itself
//   saves.js  which video was clicked, and how its save is going
//   words.js  what the button says
//
// Runs in every frame of every page, in the extension's own world. One
// function decides what is shown, and where: look(). It runs a moment after
// something happened (pointer, wheel, focus, news about a save) and again every
// quarter second while the button is up. Otherwise nothing runs here.

import { ANSWER, ASK } from "../shared/channel.js";
import { anyVideo, cornerOf, focusedIn, homeOf, inTheWay, isHere, isInSight, pictureOf, searchRoots, videoAt, videoIn } from "./find.js";
import { inspect } from "./inspect.js";
import { findSpot, high, holds, inset, overlap, wide } from "./place.js";
import { elementAt, lookAt, whyNot } from "./record.js";
import { addSave, forget, latestSaves, named, running, saveById, saveOf } from "./saves.js";
import * as view from "./view.js";
import { face, reasonFor } from "./words.js";

// All in ms.
const ARRIVE = 120; // on a video this long: show. Crossing one shows nothing, and the player's own controls come first
const LEAVE = 250; // away from it this long: fade
const REST = 3000; // the pointer at rest this long: fade, as players do with their controls
const AGAIN = 250; // from one look to the next while the button is up
const PACE = 80; // … and at the very least
const SETTLE = 120; // since the last scrolling: nothing new shows while the page flies past
const SAVED = 4000; // "Downloaded" stays this long wherever the pointer is
const FAILED = 12_000; // … and a failure, which has to be read
const STALE = 60_000; // a failure this old is no news: offer the download again

const now = () => performance.now();

/** False once the extension was updated or removed under the open page. */
function alive() {
  try {
    return !!chrome.runtime?.id;
  } catch {
    return false;
  }
}

// --- What is known ----------------------------------------------------------------

let pointer = null; // { x, y, at, touch }: where it is in this frame, and when it last did something
let keyboard = null; // { video, control }: the first of a player's controls that Tab went to
let typed = -Infinity; // the last key while the button was up for the keyboard
let elsewhere = false; // the button is up in another frame of the page
let scrolled = -Infinity;

let wanted = null; // the video that should have the button …
let since = 0; // … and from when
let current = null; // the video that has it
let last = null; // … or had it last
let resting = false; // it is only there for Tab, out of sight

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
const isNews = (save, t) => !!save && alive() && (running(save) || t - save.ended < (save.state === "failed" ? FAILED : SAVED));

/** The save whose state the video shows. */
function shown(video) {
  const save = saveOf(video);
  if (!save) return lookingFor && now() - lookingFor.heard < SILENT ? lookingFor : null;
  return save.state === "failed" && now() - save.ended > STALE ? null : save;
}

/** The video that should have the button now, or null. */
function choose(t) {
  resting = false;
  if (pointer) {
    const { x, y } = pointer;
    const onButton = !!current && view.hit(x, y);
    let video = videoAt(x, y);
    if (!video && pointer.at > searched && t - searched > 300) {
      searched = t;
      if (searchRoots(x, y)) video = videoAt(x, y);
    }
    if (!video && onButton) video = underButton(); // a message may be wider than its video
    if (video && (onButton || t - pointer.at < REST || isNews(saveOf(video), t))) return video;
  }
  // Never pulled away from under the keyboard; but a player keeps the focus for
  // as long as the video plays, so it fades here too.
  const focused = view.isFocused() && isHere(current);
  if (focused || (isHere(keyboard?.control) && isHere(keyboard.video))) {
    const video = focused ? current : keyboard.video;
    resting = t - typed > (focused ? 3 * REST : REST) && !isNews(saveOf(video), t);
    return video;
  }
  if (elsewhere) return null;
  for (const save of latestSaves()) {
    const video = isNews(save, t) && save.video.deref();
    if (video && isHere(video) && saveOf(video) === save && isInSight(video)) return video;
  }
  return null;
}

function look() {
  due = Infinity;
  if (document.hidden) return;
  const t = (looked = now());
  const video = choose(t);
  if (video !== wanted) {
    wanted = video;
    // No waiting where it was a moment ago, nor for the keyboard.
    since = video && (video === last || video === keyboard?.video) ? -Infinity : t;
  }
  let next = wanted || current || (pointer && t - pointer.at < REST && anyVideo()) ? AGAIN : Infinity;
  if (wanted && wanted === current) measure(wanted);
  else if (wanted) {
    if (t - scrolled < SETTLE) next = SETTLE;
    else if (t - since < ARRIVE) next = ARRIVE - (t - since);
    else measure(wanted);
  }
  if (current && wanted !== current) {
    if (!isHere(current) || t - since >= LEAVE) leave();
    else next = Math.min(next, LEAVE - (t - since));
  }
  if (next < Infinity && !(resting && wanted === current)) soon(next);
}

// How much of the video is to be seen, with everything cut off by the window,
// by scrolling boxes and by the frames around this one. The observer reports
// right after the browser has laid out the page, so measuring on from there
// costs the page no second layout.
let eye = null;
function measure(video) {
  eye ??= new IntersectionObserver((entries) => {
    const entry = entries.at(-1);
    if (entry.target === wanted) arrange(entry.target, entry.isIntersecting ? entry.intersectionRect : null);
  });
  eye.disconnect();
  eye.observe(video);
}

function leave() {
  last = current;
  current = null;
  view.hide();
  tell(false);
}

// --- Showing -----------------------------------------------------------------------------

let small = false; // is there only room for the icon?
let spot = null; // where on the visible part the button is: { right, top }
let spotFor = ""; // … for which size of it
let checked = 0; // when that spot was last known to be free
const spots = new Map(); // size -> the spot that was free for it: the next one of that size gets it at once

/** The button belongs on `video`, of which `visible` is to be seen (a box; null: nothing). */
function arrange(video, visible) {
  const image = pictureOf(video);
  let area = visible && overlap(image, visible);
  const { scale, offsetLeft, offsetTop, width, height } = visualViewport;
  if (area && scale > 1.01) area = overlap(area, { left: offsetLeft, top: offsetTop, right: offsetLeft + width, bottom: offsetTop + height });
  if (!area || wide(area) < 72 || high(area) < 44) return void (current && leave());

  const save = shown(video);
  if (save?.video && save.video.deref() !== video) save.video = new WeakRef(video);
  const moved = current !== video;
  const looks = face(save, alive());
  const byKeyboard = !!keyboard && keyboard.video === video;
  if (byKeyboard) view.open(keyboard.control, homeOf(keyboard.control, video));
  else view.open(video);

  const t = now();
  const key = `${Math.round(wide(area))} ${Math.round(high(area))}`;
  const whole = { x: image.right - area.right < 1, y: area.top - image.top < 1 };
  const isNew = moved || key !== spotFor;
  if (isNew) small = wide(area) < 230 || high(area) < 110;
  view.draw(looks, small, !moved);
  if (isNew || (t - checked > (t - since < 1000 ? 300 : 1000) && !isNear())) {
    spot = findRoom(video, area, isNew ? spots.get(key) : spot);
    if (!spot && !small) {
      view.draw(looks, (small = true), false);
      spot = findRoom(video, area);
    }
    spot ??= findRoom(video, area, null, 1) ?? { right: 8, top: 8 };
    spotFor = key;
    checked = t;
    if (whole.x && whole.y) spots.set(key, spot);
    if (spots.size > 50) spots.delete(spots.keys().next().value);
  }

  const box = view.boxNow();
  const right = Math.max(area.right - spot.right, wide(box) + 4); // a long message stays in the window
  const top = area.top + Math.max(4, Math.min(spot.top, high(area) - high(box) - 4));
  view.put(Math.round(right), Math.round(top), whole);
  if (resting) view.rest();
  else view.show(byKeyboard);
  if (pointer) view.hover(!pointer.touch && view.hit(pointer.x, pointer.y));
  current = video;
  if (moved) tell(true);
}

function findRoom(video, area, known, depth) {
  const box = view.boxNow();
  const margin = inset(small ? 8 : wide(area) > 900 ? 16 : 12, cornerOf(video, area), 11);
  return findSpot({ area, size: { width: wide(box), height: high(box) }, margin, known, depth, inTheWay: (at) => inTheWay(at, video, area) });
}

/** The pointer is about to be on the button: no time to move it. */
const isNear = () => !!pointer && holds(view.boxNow(), pointer.x, pointer.y, 40);

/** Shows at once what has changed about the current video's save. */
function refresh() {
  if (current) view.draw(face(shown(current), alive()), small, true);
  soon(0);
}

// --- What happens on the page -----------------------------------------------------------------
// document.open() takes every listener off a page and its window, these too;
// players and adverts write themselves into an empty frame that way. So they
// are kept in a list and put back when the page gets another root element.

const quietly = { capture: true, passive: true };
const listeners = [];
function on(types, listener, options = quietly) {
  for (const type of types.split(" ")) listeners.push([type, listener, options]);
}
const listen = () => listeners.forEach((one) => addEventListener(...one)); // no effect on those that are still there
new MutationObserver(listen).observe(document, { childList: true });

function onPointer(e) {
  if (!e.isTrusted) return;
  const t = now();
  pointer = { x: e.clientX, y: e.clientY, at: t, touch: e.pointerType === "touch" };
  elsewhere = false;
  if (current) view.hover(!pointer.touch && view.hit(pointer.x, pointer.y));
  soon(Math.max(0, looked + PACE - t));
}
on("pointermove wheel", onPointer); // with the wheel the page goes on under a pointer at rest

// Into a frame, which has a button of its own, or out of the window. (A finger
// is gone with every tap; there the time alone counts.)
const isFrame = (el) => /^(iframe|frame|object|embed)$/.test(el?.localName);
on("pointerout", (e) => {
  if (!pointer || pointer.touch) return;
  const outside = e.clientX <= 0 || e.clientY <= 0 || e.clientX >= innerWidth - 1 || e.clientY >= innerHeight - 1;
  if (!isFrame(e.relatedTarget) && (e.relatedTarget || !outside)) return;
  pointer = null;
  if (wanted || current) soon(0);
});

on("scroll", () => {
  if (!current && !(pointer && anyVideo())) return;
  scrolled = now();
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
  checked = 0;
  soon(0);
});

// Tab to one of a player's controls brings the button, and the next Tab goes to it.
let tabbed = false;
on(
  "keydown keypress keyup",
  (e) => {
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
  },
  { capture: true, passive: false }
);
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
// theirs back (a save may still be running there). Only this listener gets to
// see the message: it is on every window before any script of the page. The
// mark tells it apart without having to unpack everybody else's messages.
const SHOWN = "video-button:shown";
const HIDDEN = "video-button:hidden";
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
  if (!e.userActivation || (e.data !== SHOWN && e.data !== HIDDEN)) return;
  e.stopImmediatePropagation();
  elsewhere = e.data === SHOWN;
  if (elsewhere) keyboard = null;
  if (current || !elsewhere) soon(0);
});

// --- Clicks -----------------------------------------------------------------------------------------
// The page must not see a click on the button: it would pause the video, follow
// a link, close a dialog. These listeners are on the window before any of the
// page's own, and they go by position: the element under the pointer is the
// page's (see view.js).

let press = null; // the pointer went down on the button: { video, main }; everything up to the click is ours

on("pointerdown mousedown pointerup mouseup click dblclick auxclick contextmenu pointercancel", onPress, { capture: true, passive: false });
on("touchstart touchend", onPress); // waiting for these would hold up scrolling with a finger
listen();

function onPress(e) {
  if (e.type === "pointerdown") {
    tabbed = false;
    if (e.pointerType === "touch") onPointer(e);
    press = e.isTrusted && current && view.hit(e.clientX, e.clientY) ? { video: underButton(), main: e.button === 0 } : null;
    if (press?.main) view.press(true);
  }
  const byKey = e.type === "click" && e.detail === 0; // Enter, Space, a screen reader
  if (byKey ? !view.isOurs(e.target) : !press) return;
  e.stopImmediatePropagation();
  if (e.cancelable) e.preventDefault();
  if (byKey) return void (e.isTrusted && activate(current));
  if (e.type !== "pointerup" && e.type !== "pointercancel") return;
  view.press(false);
  if (e.type === "pointerup" && press.main && view.hit(e.clientX, e.clientY)) activate(press.video);
  const done = press; // the click that follows is still part of it
  setTimeout(() => press === done && (press = null), 50);
}

/** The video under the button at this moment: feeds swap their players while the pointer rests. */
function underButton() {
  const { left, right, top, bottom } = view.boxNow();
  // The button's top right corner first: that is where it is tied to its video.
  for (const x of [right - 4, (left + right) / 2, left + 4]) {
    const video = videoAt(x, top + 4) ?? videoAt(x, bottom - 4);
    if (video) return video;
  }
  return null;
}

let activated = { video: null, at: 0 };

function activate(video) {
  if (!video) return;
  const save = shown(video);
  const { does = "save" } = face(save, alive());
  if (does === "reload") return reload();
  // The second half of a double click does nothing, whatever became of the first.
  if (activated.video?.deref() === video && now() - activated.at < 1000) return;
  if (does === "nothing") return;
  activated = { video: new WeakRef(video), at: now() };
  if (does === "stop") stop(save);
  else start(video, does === "record");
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

/** @param record nothing else worked, and the person agreed to have the page loaded again for a recording */
async function start(video, record) {
  const save = addSave(video);
  refresh();
  setTimeout(watch, SILENT);
  try {
    const about = inspect(video); // now: soon the element may play another post
    if (record) return void (await send(save, "save", { video: about, record, quick: true, look: lookAt(video) }));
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
  let problem = "no answer";
  for (let tries = 0; tries < 3 && alive(); tries++) {
    if (tries) await later(1000);
    if (save.heard > from) return null; // it has: there was news meanwhile
    try {
      const answer = await Promise.race([chrome.runtime.sendMessage({ type, id: save.id, ...more }), later(5000)]);
      if (answer?.ok || answer?.state) return answer;
    } catch (e) {
      problem = e.message;
    }
  }
  if (save.heard > from) return null;
  throw new Error(problem);
}

/** The worker cannot be reached: say so, a click tries again. */
function lost(save, e) {
  console.debug(`[video button] ${e?.message ?? e}`);
  if (running(save)) hear(save, { state: "failed", reason: "silence" });
}

/** Asks after saves that nothing was heard of for a while. The worker may have been stopped, or not know them any more. */
let watching = 0;
function watch() {
  clearTimeout(watching);
  const open = latestSaves().filter(running);
  if (!open.length || !alive()) return;
  for (const save of open) {
    if (now() - save.heard < SILENT) continue;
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
    return addSave(video, id);
  }
  lookingFor = waiting && running({ state }) ? { state, waiting, heard: now() } : null;
  refresh();
  return null;
}

/** News about a save. */
function hear(save, news) {
  const { state, reason, text = null, progress = state === "downloading" ? save.progress : null } = news;
  const failed = state === "failed";
  Object.assign(save, { state, progress, text, reason: failed ? (reason ?? reasonFor(text)) : null, heard: now() });
  if (failed && !reason) save.text = null; // a technical one, no words for the button
  for (const flag of ["paused", "live", "silent", "record", "waiting"]) save[flag] = !!news[flag];
  if (state !== "recording") save.stopping = false;
  if (!running(save)) save.ended = now();
  if (failed) console.debug(`[video button] ${save.reason}: ${text}`);
  if (state === "cancelled" || save.reason === "cancelled") forget(save); // by the person: as if nothing had been
  refresh();
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type !== "save-state") return;
  const save = saveById(message.id) ?? adopt(message);
  if (save) hear(save, message);
  // Can the person see it? If not, the worker may say it with a notification.
  sendResponse(!!save && !!current && !document.hidden && saveOf(current) === save);
});

let asked = 0;
/** What the site's own script knows about this video, or null. */
function askSite(video) {
  const n = ++asked;
  return new Promise((resolve) => {
    const answered = (e) => {
      const answer = JSON.parse(e.detail);
      if (answer.n === n) done(answer.source, answer.error);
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
