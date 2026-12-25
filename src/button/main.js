// The button on the video: point at a video, a small button shows at its top
// right, one click saves it.
//
// Runs in every frame, in the extension's own world. The button is one element
// that moves to whichever video is under the pointer. It sits in the top layer
// (popover), so it also shows over full-screen players, and keeps its insides
// in a closed shadow root, so page styles cannot reach it.

import { ANSWER, ASK } from "../shared/channel.js";
import { inspect } from "./inspect.js";
import { elementAt, lookAt, whyNot } from "./record.js";

const MIN_WIDTH = 140;
const MIN_HEIGHT = 100;
const MARGIN = 10;
const LINGER = 1200;

let host = null;
let label = null;
let current = null; // the video the button is on
let hideTimer = 0;
const saves = new Map(); // save id -> { video, state, progress, text }

const latest = (video) => [...saves.values()].reverse().find((s) => s.video === video);

// --- Drawing ---------------------------------------------------------------

const STYLE = `
  :host { all: initial; }
  button { all: unset; box-sizing: border-box; width: 100%; height: 100%; display: flex; align-items: center; justify-content: center;
    font: 600 13px/1 "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif; color: #fff; background: rgb(15 15 15 / 0.82);
    border-radius: 8px; cursor: pointer; }
  button:hover { background: rgb(15 15 15 / 0.95); }
`;

function build() {
  host = document.createElement("div");
  host.setAttribute("data-video-button", "");
  host.popover = "manual";
  host.style.cssText = "all:initial;position:fixed;inset:auto;margin:0;padding:0;border:0;width:104px;height:32px;background:none;overflow:visible;z-index:2147483647";
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `<style>${STYLE}</style><button type="button"><span></span></button>`;
  label = root.querySelector("span");
  document.documentElement.append(host);
}

function draw() {
  if (!current) return;
  if (!host?.isConnected) build();
  const save = latest(current);
  const state = save?.state ?? "idle";
  host.dataset.state = state;
  label.textContent =
    state === "idle"
      ? chrome.i18n.getMessage("btnDownload")
      : state === "done"
        ? "Saved"
        : state === "failed"
          ? save.record
            ? "Record"
            : "Failed"
          : save.progress > 0
            ? `${Math.round(save.progress * 100)}%`
            : "…";
  place();
}

function place() {
  if (!current || !host) return;
  const r = current.getBoundingClientRect();
  const width = 104;
  host.style.left = `${Math.max(0, Math.min(r.right, innerWidth) - width - MARGIN)}px`;
  host.style.top = `${Math.max(r.top, 0) + MARGIN}px`;
}

function show(video) {
  clearTimeout(hideTimer);
  if (current !== video) current = video;
  draw();
  if (!host.matches(":popover-open")) host.showPopover();
}

function hide() {
  current = null;
  if (host?.matches(":popover-open")) host.hidePopover();
}

// --- Which video is the pointer on? ------------------------------------------

function videoAt(x, y) {
  let best = null;
  for (const video of document.querySelectorAll("video")) {
    const r = video.getBoundingClientRect();
    if (r.width < MIN_WIDTH || r.height < MIN_HEIGHT || x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
    if (!best || r.width * r.height < best.area) best = { video, area: r.width * r.height };
  }
  return best?.video ?? null;
}

let queued = null;
addEventListener(
  "pointermove",
  (e) => {
    if (queued) return void (queued = e);
    queued = e;
    requestAnimationFrame(() => {
      const { clientX: x, clientY: y, target } = queued;
      queued = null;
      if (target === host) return clearTimeout(hideTimer);
      const video = videoAt(x, y);
      if (video) return show(video);
      clearTimeout(hideTimer);
      hideTimer = setTimeout(hide, LINGER);
    });
  },
  { capture: true, passive: true }
);
addEventListener("scroll", place, { capture: true, passive: true });
addEventListener("resize", place, { passive: true });
document.addEventListener("fullscreenchange", () => {
  // The top layer stacks in order of arrival: go back in, above the full-screen player.
  if (!host?.matches(":popover-open")) return;
  host.hidePopover();
  host.showPopover();
});

// --- Clicks ------------------------------------------------------------------
// The page must not see them (it would pause the video, follow a link, close a
// dialog). This listener is on the window from the very start, so it runs first.

for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "dblclick", "auxclick", "touchstart", "touchend"]) {
  addEventListener(
    type,
    (e) => {
      if (!host || e.target !== host) return;
      e.stopImmediatePropagation();
      if (e.cancelable) e.preventDefault();
      if (type === "click" && e.isTrusted && current) save(current);
    },
    { capture: true, passive: false }
  );
}

// --- Saving --------------------------------------------------------------------

let asked = 0;
/** What the site's own script knows about this video, or null. */
function askSite(video) {
  const n = ++asked;
  return new Promise((resolve) => {
    const answered = (e) => {
      const answer = JSON.parse(e.detail);
      if (answer.n !== n) return;
      done(answer.source, answer.error);
    };
    const timer = setTimeout(() => done(null, "no answer"), 12_000);
    const done = (source, error) => {
      clearTimeout(timer);
      removeEventListener(ANSWER, answered);
      resolve({ source, error });
    };
    addEventListener(ANSWER, answered);
    const ask = new CustomEvent(ASK, { detail: JSON.stringify({ n }), cancelable: true, composed: true });
    if (video.dispatchEvent(ask)) done(null); // nobody claimed it: no script for this site
  });
}

async function save(video) {
  const busy = latest(video);
  if (busy?.state === "recording") return void chrome.runtime.sendMessage({ type: "save-stop", id: [...saves].find(([, save]) => save === busy)[0] });
  if (busy && !["done", "failed", "cancelled"].includes(busy.state)) return;
  const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(36)).join("");
  saves.set(id, { video, state: "preparing", progress: 0 });
  draw();
  if (busy?.record) return void chrome.runtime.sendMessage({ type: "save", id, record: true, quick: true, look: lookAt(video), video: inspect(video) });
  try {
    const { source, error } = await askSite(video);
    await chrome.runtime.sendMessage({ type: "save", id, video: inspect(video), source, siteError: error, canRecord: whyNot(video) === null });
  } catch (e) {
    update(id, { state: "failed", text: String(e?.message ?? e) });
  }
}

function update(id, change) {
  const save = saves.get(id);
  if (!save) return;
  Object.assign(save, change);
  if (save.video === current) draw();
}

chrome.runtime.onMessage.addListener((m) => {
  if (m.type !== "save-state") return;
  // The page was loaded again for a recording: this is the video, and that is its save.
  if (m.path && !saves.has(m.id)) saves.set(m.id, { video: elementAt(m.path) });
  update(m.id, { state: m.state, progress: m.progress ?? 0, text: m.text, record: m.record });
});
