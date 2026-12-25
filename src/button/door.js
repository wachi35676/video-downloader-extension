// The door: what runs in every frame of every page from the start.
//
// Most frames never have a video in them, and there this is all. It keeps a
// place in front of the page's own scripts and looks out for a video. Only with
// the first one comes the rest (main.js): it is in the same file, but as one
// function, which the browser does not even compile before (scripts/rest.mjs).

import { rest } from "button:rest";
import { stackAt } from "./roots.js";
import { alive, CLICKED, HERE, HIDDEN, SHOWN } from "./signals.js";

// A click on the button, a key pressed on it and what its frames tell each
// other are not for the page. So these listeners have to be on the window
// before any of the page's own.
const HELD = "pointerdown mousedown pointerup mouseup click dblclick auxclick contextmenu pointercancel touchstart touchend keydown keypress keyup message";
// Something begins to load, somebody points at something, or goes to it with Tab.
const SIGNS = "loadstart pointermove focusin";
const types = `${HELD} ${SIGNS}`.split(" ");

/** Is there a video in this document? The browser keeps that list up to date. */
const hasVideo = () => document.getElementsByTagName("video").length > 0;

let listeners = null; // those of main.js, by type, once it is here
let tab = null; // the Tab key was the last one pressed
let moved = null; // the pointer's latest movement, or a finger's tap …
let search = 0; // … and the timer that will look what is there

function hear(e) {
  if (e.type === "message") {
    // The mark tells it apart without having to unpack everybody else's messages.
    if (!e.userActivation || (e.data !== SHOWN && e.data !== HIDDEN)) return;
    e.stopImmediatePropagation();
  }
  if (listeners) listeners[e.type]?.(e);
  else if (e.isTrusted) lookOut(e);
}

/** Is there a video now? */
function lookOut(e) {
  const { type, target } = e;
  if (type === "loadstart") return void (target.localName === "video" && open(e));
  if (type === "keydown") tab = e.key === "Tab" || (tab && e.key === "Shift") ? e : null;
  if (type === "focusin" && tab) {
    const box = target.getBoundingClientRect();
    if (hasVideo() || isVideoAt((box.left + box.right) / 2, (box.top + box.bottom) / 2)) open(tab, e);
  }
  if (type !== "pointermove" && type !== "pointerdown") return;
  if (type === "pointermove" || e.pointerType === "touch" || !moved) moved = e;
  if (hasVideo()) return open(e);
  search ||= setTimeout(() => {
    search = 0;
    if (!alive()) return close();
    if (!listeners && (hasVideo() || isVideoAt(moved.clientX, moved.clientY))) open(moved);
  }, 300);
}

/** … inside a component: what goes on in there, nobody outside hears of. */
function isVideoAt(x, y) {
  let found = false;
  stackAt(x, y, (root) => (found ||= !!root.querySelector("video")));
  return found;
}

/** Lets the rest come in. It has missed nothing: `events` are those that say so. */
function open(...events) {
  if (listeners) return;
  if (!alive()) return close();
  delete globalThis.videoButton;
  listeners = {}; // whatever happens: once
  // The pointer may be at rest where a preview has just begun. Unless it has left this frame meanwhile.
  const pointer = document.documentElement?.matches(":hover") ? moved : null;
  listeners = rest().enter({ held: [...types, CLICKED], first: events[0], pointer, close });
  events.forEach(hear);
  moved = null;
}

const hold = () => types.forEach((type) => addEventListener(type, hear, { capture: true, passive: type.startsWith("touch") })); // no effect on those that are still there
// document.open() takes every listener off a page and its window, these too;
// players and adverts write themselves into an empty frame that way. The page
// gets another root element then.
const page = new MutationObserver(hold);

/** Leaves the page as if it had never been there. */
function close() {
  clearTimeout(search);
  page.disconnect();
  for (const type of types) removeEventListener(type, hear, true);
}

// The worker and the popup put this script into pages that are without it,
// possibly at the same moment. One button is enough.
if (!Object.hasOwn(globalThis, "videoButton")) { // (an element of the page may have that id)
  hold();
  page.observe(document, { childList: true });
  // The popup and the worker ask for this in every frame, see inspect.js.
  Object.defineProperty(globalThis, "videoButton", {
    configurable: true,
    get() {
      delete globalThis.videoButton;
      open();
      return globalThis.videoButton;
    },
  });
  // Not from the start: the extension has just been installed, or updated, and
  // the script of the one before takes itself off now (see retire() in main.js).
  if (document.readyState !== "loading") {
    let click = null;
    const hearing = (e) => (click = e);
    addEventListener(CLICKED, hearing);
    dispatchEvent(new CustomEvent(HERE));
    removeEventListener(CLICKED, hearing);
    // Only after a click of the person's own, and only when the worker has put this
    // script into a page that was open already (extension/fresh.js). A page can be
    // waiting in a frame of its own before any script comes with that, and would
    // pass off a click on anything as one on the button.
    if (click && globalThis.comesLater && navigator.userActivation.isActive) open(click);
  }
}
