// The button itself: one element in the page's top layer that goes from video
// to video, with everything inside a closed shadow root. The looks are
// explained in DESIGN.md.
//
// - It takes no part in hit testing (pointer-events: none), and main.js takes
//   the clicks on it by their position. So the page keeps its hover (previews
//   go on, the player's controls stay) and its focus, and clicks also work
//   above a full-screen player, where a popover is painted but inert.
// - It is tied to its video with CSS anchor positioning: the browser moves the
//   two together, also when the page is too busy to run any script.
// - `:host` rules with !important win over anything in the page's stylesheets.
// - Built node by node and styled by a constructed sheet, which strict content
//   security policies and Trusted Types have nothing against.

import { holds } from "./place.js";
import { usual } from "./words.js";

const EASE = "cubic-bezier(0.23, 1, 0.32, 1)";
export const FADE = 140; // ms

const css = (direction) => `
:host {
  all: initial !important;
  position: fixed !important;
  position-anchor: auto !important;
  inset: auto !important;
  display: block !important;
  width: max-content !important;
  direction: ${direction} !important;
  pointer-events: none !important;
  opacity: 0 !important;
  transition: opacity ${FADE}ms ${EASE} !important;
}
:host(:not(:popover-open)) { display: none !important; }
:host::before, :host::after, :host::backdrop { display: none !important; }

.pill {
  all: unset;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 34px;
  padding: 0 12px 0 9px;
  border: 1px solid transparent;
  border-radius: 11px;
  background: oklch(0.21 0.028 262 / 0.94);
  box-shadow: 0 0 0 1px oklch(1 0 0 / 0.17), 0 1px 3px oklch(0 0 0 / 0.35), 0 5px 16px oklch(0 0 0 / 0.22);
  color: oklch(0.985 0.003 262);
  font: 600 13px/18px "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  transition: transform 140ms ${EASE};
}
.hover .pill { background: oklch(0.31 0.045 262 / 0.97); }
.press .pill { transform: scale(0.97); }
.pill:focus-visible { outline: 2px solid oklch(0.985 0.003 262); outline-offset: 1px; box-shadow: 0 0 0 5px oklch(0.21 0.028 262); }

.icon { display: grid; flex: none; width: 18px; height: 18px; color: oklch(0.81 0.105 248); }
.icon svg { grid-area: 1 / 1; opacity: 0; transform: scale(0.85); transition: opacity 160ms ${EASE}, transform 160ms ${EASE};
  fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.icon .now { opacity: 1; transform: none; }
.tray { color: oklch(0.985 0.003 262); }
.track { opacity: 0.28; color: oklch(0.985 0.003 262); }
.check { color: oklch(0.85 0.15 158); }
.alert { color: oklch(0.84 0.13 75); }
.dot { color: oklch(0.71 0.18 25); fill: currentColor; }
.turn { transform-box: view-box; transform-origin: center; }
.unknown .turn { animation: turn 800ms linear infinite; }
@keyframes turn { to { transform: rotate(1turn); } }

.text { display: grid; }
.room { height: 0; overflow: hidden; visibility: hidden; }
.room span { display: block; }
.action, .note { color: oklch(0.81 0.105 248); font-size: 12px; line-height: 16px; }
.note { color: oklch(0.84 0.13 75); margin-top: 2px; }
.action:empty, .note:empty { display: none; }
.two .pill { align-items: flex-start; max-width: 270px; padding: 7px 13px 8px 9px; white-space: normal; text-wrap: balance; }

.small .pill { min-height: 32px; width: 32px; padding: 0; justify-content: center; border-radius: 10px; }
.small .text { display: none; }

.quiet { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

@media (prefers-reduced-motion: reduce) {
  .press .pill, .icon svg { transform: none; }
  .unknown .turn { animation: breathe 1s ease-in-out infinite alternate; }
  @keyframes breathe { from { opacity: 0.35; } }
}
@media (prefers-reduced-transparency: reduce) {
  .pill { background: oklch(0.21 0.028 262); }
  .hover .pill { background: oklch(0.31 0.045 262); }
}
@media (prefers-contrast: more) {
  .pill { background: oklch(0 0 0); box-shadow: 0 0 0 2px oklch(1 0 0); }
  .hover .pill { background: oklch(0.32 0 0); }
}
@media (forced-colors: active) {
  .pill, .hover .pill { background: Canvas; color: CanvasText; border-color: CanvasText; }
  .hover .pill { border-color: Highlight; }
  .icon, .icon *, .action, .note { color: CanvasText; }
  .pill:focus-visible { outline-color: Highlight; }
}
`;

const HTML = "http://www.w3.org/1999/xhtml";
const SVG = "http://www.w3.org/2000/svg";

function make(tag, attributes, ...children) {
  const el = document.createElementNS(/^(svg|g|path|circle)$/.test(tag) ? SVG : HTML, tag);
  for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
  el.append(...children);
  return el;
}

const icon = (name, ...shapes) => make("svg", { class: name, viewBox: "0 0 18 18", "aria-hidden": "true" }, ...shapes);
const line = (d, attributes) => make("path", { d, ...attributes });
const circle = (r, attributes) => make("circle", { cx: 9, cy: 9, r, ...attributes });

let host = null;
let stage, pill, label, action, note, arc, quiet;
let place; // the style of the `:host` rule: out of the page's reach, unlike the element's own
let source = null; // what the button is tied to; null while it is not up
let tied = false; // whether the browser can do that
let tie = null; // how it was put the last time, see put()
let seenAt = null; // … and where it was then
let visible = false;
let closing = 0; // the timer of a fade-out
let drawn = "";

function build() {
  host = make("div", { "data-video-button": "", popover: "manual" });
  const shadow = host.attachShadow({ mode: "closed" });
  const sheet = new CSSStyleSheet();
  let direction = "ltr";
  try {
    direction = chrome.i18n.getMessage("@@bidi_dir") || direction;
  } catch {}
  sheet.replaceSync(css(direction));
  shadow.adoptedStyleSheets = [sheet];
  place = sheet.cssRules[0].style;
  arc = circle(6.5, { pathLength: 100 });
  const icons = make(
    "span",
    { class: "icon" },
    icon("arrow", line("M9 2.5v8M5.5 7.25 9 10.75l3.5-3.5"), line("M3.25 15h11.5", { class: "tray" })),
    icon("ring", circle(6.5, { class: "track" }), make("g", { class: "turn" }, make("g", { transform: "rotate(-90 9 9)" }, arc))),
    icon("check", line("M3.5 9.5 7.25 13.25 14.5 5")),
    icon("alert", circle(7), line("M9 5.5v4M9 12.4v.01")),
    icon("again", line("M14.6 10a5.75 5.75 0 1 1-1.3-4.9L15 6.75M15 3v3.75h-3.75")),
    icon("pause", line("M6.25 4v10M11.75 4v10")),
    icon("live", circle(6.75, { class: "track" }), circle(3, { class: "dot" }))
  );
  label = make("span", { class: "label" });
  action = make("span", { class: "action" });
  note = make("span", { class: "note" });
  // The words of a download take turns in there. There is room for the longest of them from the start,
  // so the button never changes its size under the pointer.
  const room = make("span", { class: "room", "aria-hidden": "true" }, ...usual().map((word) => make("span", {}, word)));
  pill = make("button", { class: "pill", type: "button" }, icons, make("span", { class: "text" }, label, action, note, room));
  quiet = make("div", { class: "quiet", role: "status" });
  stage = make("div", { class: "stage" }, pill, quiet);
  shadow.append(stage);
}

const isUp = () => !!source && !closing;
export const isShown = () => visible;
/** Does the event name the button itself? With no pointer, that is a key or a screen reader. */
export const isHost = (target) => !!host && target === host;
export const isFocused = () => !!host?.isConnected && host.getRootNode().activeElement === host;
/** Is it the button that an event is about? When it is inside a component, the event only names that. */
export function isOurs(target) {
  if (!host?.isConnected) return false;
  if (target === host) return true;
  let around = host;
  while (around && around !== target) around = around.getRootNode().host;
  return !!around && isFocused();
}
export const boxNow = () => host.getBoundingClientRect();
export const sizeNow = () => `${host.offsetWidth} ${host.offsetHeight}`;
/** Lets an observer of main.js watch the button. */
export const watchWith = (observer) => observer.observe(host);

/** Where the person sees it. When its video is taken out of the page it is gone in the same moment; then: where it was. */
export const boxSeen = () => (source?.isConnected ? (seenAt = boxNow()) : (seenAt ?? boxNow()));

/** Is this point on the button, or so close that it was meant? */
export const hit = (x, y) => visible && holds(boxSeen(), x, y, 3);

function fade(to) {
  visible = to > 0;
  place.setProperty("opacity", to, "important");
  if (!visible) stage.classList.remove("hover", "press");
}

/**
 * Shows a state (see words.js).
 * @param small only the icon, unless the words have to be read
 * @param aloud the state has changed under somebody's hands: tell a screen reader
 */
export function draw(face, small, aloud) {
  const now = JSON.stringify([face, small]);
  if (now === drawn) return;
  drawn = now;
  if (aloud && host.dataset.state !== face.state) quiet.textContent = face.state === "idle" ? "" : face.name;
  host.dataset.state = face.state;
  label.textContent = face.label;
  action.textContent = face.action ?? "";
  note.textContent = face.note ?? "";
  pill.setAttribute("aria-label", face.name);
  stage.classList.toggle("two", !!face.action);
  stage.classList.toggle("small", small && !face.full);
  stage.classList.toggle("unknown", face.icon === "ring" && face.progress == null);
  for (const svg of pill.querySelectorAll("svg")) svg.classList.toggle("now", svg.classList.contains(face.icon));
  arc.setAttribute("stroke-dasharray", `${face.progress == null ? 28 : Math.max(3, face.progress * 100)} 100`);
}

/** Into the top layer, tied to `to`, not visible yet. */
export function open(to, home = document.documentElement) {
  if (!host) build();
  clearTimeout(closing);
  closing = 0;
  if (source === to && host.parentNode === home && host.matches(":popover-open")) return;
  if (host.parentNode !== home) home.append(host);
  if (host.matches(":popover-open")) host.hidePopover();
  fade(0);
  quiet.textContent = "";
  source = to;
  tied = false;
  tie = null;
  host.showPopover({
    get source() {
      tied = CSS.supports("top", "anchor(top)"); // this browser asks: it knows the option
      return to;
    },
  });
}

/** Above whatever has come into the top layer since: it stacks in order of arrival. */
export function raise() {
  if (!isUp() || !host.matches(":popover-open") || isFocused()) return;
  host.hidePopover();
  host.showPopover({ source });
}

/**
 * Puts the top right corner at a point of the window.
 * @param along { x, y }: does it move with what it is tied to, or stay where it is in the window?
 * @param still nothing is being scrolled
 */
export function put(right, top, along, still) {
  const x = tied && along.x;
  const y = tied && along.y;
  const from = source.getBoundingClientRect();
  // Whole pixels away from the video's edge, or the window's, and the same number until it is another one.
  const steady = (old, exact) => (Math.abs(old - exact) < 0.9 ? old : Math.round(exact));
  const old = tie?.x === x && tie.y === y ? tie : { dx: NaN, dy: NaN, addX: 0, addY: 0 };
  const dx = steady(old.dx, x ? from.right - right : document.documentElement.clientWidth - right);
  const dy = steady(old.dy, y ? top - from.top : top);
  // The browser moves the button a moment later than its video: where it is
  // says something only once the two have come to rest.
  const isAtRest = !tie || (still && Math.abs(tie.from.right - from.right) < 0.5 && Math.abs(tie.from.top - from.top) < 0.5);
  const isSame = dx === old.dx && dy === old.dy;
  tie = { ...old, x, y, dx, dy, from };
  if (isSame && !isAtRest) return;
  // A page that zooms itself (html { zoom }) does not zoom the button.
  if (!isSame) place.setProperty("zoom", 1 / (document.documentElement.currentCSSZoom ?? 1), "important");
  for (let tries = 0; tries < 2; tries++) {
    if (!isSame || tries) {
      // Far away when the video is taken out of the page, until main.js has noticed.
      place.setProperty("right", x ? `calc(anchor(right, -9999px) + ${dx + tie.addX}px)` : `${dx + tie.addX}px`, "important");
      place.setProperty("top", y ? `calc(anchor(top, -9999px) + ${dy + tie.addY}px)` : `${dy + tie.addY}px`, "important");
    }
    if (!isAtRest) return;
    // Something of the page's may be in the sum: a scroll bar on the left, a moved root.
    const now = boxNow();
    const missX = now.right - (x ? from.right : document.documentElement.clientWidth) + dx;
    const missY = (y ? from.top : 0) + dy - now.top;
    if (Math.abs(missX) < 0.75 && Math.abs(missY) < 0.75) return;
    tie.addX += missX;
    tie.addY += missY;
  }
}

/** Visible, now that it is in its place. `still`: at once, for the keyboard. */
export function show(still) {
  if (visible) return;
  place.setProperty("transition-duration", still ? "0s" : `${FADE}ms`, "important");
  fade(1);
}

/** Out of sight, but Tab still finds it. */
export function rest() {
  if (visible) fade(0);
}

export const hover = (on) => stage?.classList.toggle("hover", on);
export const press = (on) => stage?.classList.toggle("press", on);

export function hide() {
  if (!isUp()) return;
  fade(0);
  closing = setTimeout(close, FADE);
}

function close() {
  closing = 0;
  source = null;
  if (host.matches(":popover-open")) host.hidePopover();
}

/** Leaves nothing of it in the page. */
export function remove() {
  clearTimeout(closing);
  closing = 0;
  source = null;
  visible = false;
  host?.remove();
}
