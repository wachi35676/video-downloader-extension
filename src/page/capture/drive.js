// Plays the wanted video through in the hidden copy, so that its player fetches
// all of it and hands all of it over.
//
// Not by playing fast: at 16x a player believes it runs dry and drops to its
// worst quality. The playhead instead jumps along inside what is already
// loaded, always keeping some seconds in hand. The player sees a comfortable
// buffer and fetches as fast as the line allows.

import { detail, likeness, pictureOf } from "./likeness.js";
import { covers, gaps, join } from "./ranges.js";

const TICK = 100;
const SAME_LENGTH = 0.6; // s: the same film in another quality can differ a little
const ALIKE = 0.8; // see likeness()
const PLAIN = 6; // pictures with less detail than this say nothing
const HOLE = 0.25; // s; shorter ones are in the film itself, players skip them
const STUCK = 6000; // ms without anything new

const later = window.setTimeout.bind(window);
const wait = (ms) => new Promise((resolve) => later(resolve, ms));
const media = HTMLMediaElement.prototype;
const time = Object.getOwnPropertyDescriptor(media, "currentTime");

/** All players of this document, also inside open shadow roots. */
function players(root = document, found = []) {
  for (const element of root.querySelectorAll("*")) {
    if (element.localName === "video") found.push(element);
    if (element.shadowRoot) players(element.shadowRoot, found);
  }
  return found;
}

/**
 * @param {object} options
 * @param {object} options.look  what the person clicked on: { duration, time, picture, box, scroll }
 * @param {ReturnType<import("./record.js").record>} options.recorder
 * @param {{ rate(video, value): void }} options.silent
 * @param {(message: object) => void} options.tell
 * @param {AbortSignal} options.signal
 */
export async function drive({ look, recorder, silent, tell, signal }) {
  const known = new Set(); // players the page has started, wherever they are
  const { play } = media;
  media.play = new Proxy(play, {
    apply(target, self, args) {
      if (self instanceof HTMLVideoElement) known.add(self);
      return Reflect.apply(target, self, args);
    },
  });

  const video = await find();
  if (!video || signal.aborted) return;
  await playThrough(video, 0);

  // --- Which player? -----------------------------------------------------------

  async function find() {
    const refused = new WeakSet();
    const began = Date.now();
    let pressed = 0;
    for (; !signal.aborted; await wait(TICK * 2)) {
      if (document.readyState === "loading") continue;
      if (look.scroll && scrollY !== look.scroll.y && Date.now() - began < 5000) {
        scrollTo(look.scroll.x, look.scroll.y);
        dispatchEvent(new Event("scroll"));
      }
      for (const each of new Set([...known, ...players()])) {
        if (refused.has(each)) continue;
        const source = recorder.sourceOf(each);
        if (!Number.isFinite(each.duration)) {
          if (each.paused && Date.now() - began > 2500) each.play().catch(() => {});
          continue;
        }
        if (Math.abs(each.duration - look.duration) > SAME_LENGTH) {
          // An advert before the film: get it over with.
          if (!each.paused && source !== null) silent.rate(each, 16);
          continue;
        }
        if (source === null) continue;
        silent.rate(each, 1);
        const alike = await compare(each);
        if (signal.aborted) return null;
        if (alike === false) {
          refused.add(each);
          tell({ type: "other", duration: each.duration });
          continue;
        }
        tell({ type: "found", source, duration: each.duration, alike });
        return each;
      }
      if (Date.now() - began > 4000 + pressed * 4000 && pressed < 3) press(pressed++);
    }
    return null;
  }

  /** True or false when the pictures say so, null when they cannot. */
  async function compare(video) {
    if (!look.picture || detail(look.picture) < PLAIN) return null;
    video.play().catch(() => {});
    let best = -1;
    // The frame on the screen and the time beside it can be a few frames apart.
    for (const shift of [0, -0.05, -0.1, 0.05, 0.1]) {
      const at = Math.min(Math.max(look.time + shift, 0), video.duration - 0.05);
      time.set.call(video, at);
      for (const until = Date.now() + 15_000; Date.now() < until && !signal.aborted; await wait(30)) {
        if (!video.seeking && video.readyState >= 2) break;
      }
      const picture = pictureOf(video);
      if (picture) best = Math.max(best, likeness(picture, look.picture));
      if (best > 0.95) break;
    }
    tell({ type: "compared", likeness: best });
    return best < 0 ? null : best >= ALIKE;
  }

  /** The page waits to be told: press what lies in the middle of the player, as the person did. */
  function press(n) {
    const video = players().sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
    const r = video?.getBoundingClientRect() ?? look.box;
    if (!r) return;
    const [clientX, clientY] = [r.x + r.width / 2, r.y + r.height / 2];
    const target = document.elementFromPoint(clientX, clientY) ?? video;
    if (!target || target === document.documentElement || target.closest?.("a[href]:not([href^='#'])")) return;
    const options = { bubbles: true, cancelable: true, composed: true, view: window, clientX, clientY, button: 0, detail: 1 };
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
      target.dispatchEvent(new (type.startsWith("pointer") ? PointerEvent : MouseEvent)(type, options));
    }
    tell({ type: "pressed", n, on: target.localName });
  }

  // --- Playing it through ---------------------------------------------------------

  async function playThrough(video) {
    let most = 0; // s: how far ahead this player loads
    let total = 0;
    let news = Date.now(); // when something new last arrived
    let nudges = 0;
    let sought = -1;
    let soughtAt = 0;
    for (; !signal.aborted; await wait(TICK)) {
      const source = recorder.sourceOf(video);
      const { duration } = video;
      if (source === null || !Number.isFinite(duration)) continue; // an advert in between has taken the player over
      const have = recorder.have(source); // per SourceBuffer, everything it was ever given
      if (!have.length) continue;
      const missing = gaps(have, duration, HOLE, recorder.ended(source));
      const seconds = have.reduce((all, ranges) => all + ranges.reduce((s, [a, b]) => s + b - a, 0), 0) / have.length;
      if (seconds > total + 0.05) {
        total = seconds;
        news = Date.now();
        nudges = 0;
        tell({ type: "progress", covered: Math.min(1, total / duration) });
      }
      if (!missing.length) break;

      const now = time.get.call(video);
      const next = missing[0][0];
      const here = join(Array.from({ length: video.buffered.length }, (_, i) => [video.buffered.start(i), video.buffered.end(i)]), HOLE).find(([a, b]) => a <= now + HOLE && b >= now);
      const ahead = here ? here[1] - now : 0;
      most = Math.max(most, ahead);
      if (video.paused && !video.ended) video.play().catch(() => {});
      if (video.seeking) {
        if (Date.now() - news > STUCK) nudge(video, next);
        continue;
      }

      const loadingHere = here && next >= here[0] - 0.5 && next <= here[1] + 0.5;
      if (!loadingHere) {
        // What is missing next is somewhere else.
        if (sought !== next || Date.now() - soughtAt > 3000) {
          sought = next;
          soughtAt = Date.now();
          time.set.call(video, Math.max(0, next - 0.1));
        }
      } else {
        const keep = Math.min(12, Math.max(2, most / 2));
        if (ahead >= Math.min(most - 0.5, keep * 2) && ahead > keep + 1) time.set.call(video, here[1] - keep);
      }
      if (Date.now() - news > STUCK) nudge(video, next);
    }
    if (!signal.aborted) {
      video.pause();
      tell({ type: "covered" });
    }

    function nudge(video, next) {
      news = Date.now();
      nudges++;
      tell({ type: "nudge", n: nudges, at: next });
      if (nudges > 6) return tell({ type: "stuck", at: next });
      if (nudges === 1) time.set.call(video, next + 0.1);
      else if (nudges === 2) time.set.call(video, Math.max(0, next - 4));
      else if (nudges === 3) time.set.call(video, Math.min(video.duration - 1, next + 30));
      else time.set.call(video, Math.max(0, next - 0.5 * nudges));
      video.play().catch(() => {});
    }
  }
}
