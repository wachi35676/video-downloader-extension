// Has the wanted video played through, so that its player fetches all of it
// and hands all of it over.
//
// Calmly: it plays as always, with its sound; only what is missing at the
// beginning, or was skipped, is gone back to. Or quickly, without sound. Then
// not by playing fast: at 16x a player believes that it runs dry, and drops to
// its worst quality. The playhead jumps along inside what is already loaded and
// always keeps some seconds in hand. So the player sees a comfortable buffer
// and fetches as fast as the line allows.
//
// This happens in front of somebody. Their clicks come first: when they pause
// the video or go somewhere else in it, it is theirs until they let it play on.
// In the end it is where it was, as loud and as fast as before.

import { hush } from "./hush.js";
import { detail, likeness, pictureOf } from "./likeness.js";
import { pathTo } from "./look.js";
import { gaps, join } from "./ranges.js";

const TICK = 100; // ms
const SAME_LENGTH = 0.6; // s: the same film in another quality can differ a little
const VERY_SAME = 0.1; // s: … when its length is all there is to go by
const ALIKE = 0.8; // see likeness()
const PLAIN = 6; // pictures with less detail than this say nothing
const HOLE = 0.25; // s; shorter ones are in the film itself, players skip them
const STUCK = 6000; // ms without anything new
const NUDGES = 6; // times to get a player going again
const INPUT = 1000; // ms: what happens to the video so soon after a click or a key comes from the person
const THEIRS = 10_000; // ms: … and then it is left alone
const TAIL = 3000; // ms to wait for a last piece that is shorter than what gaps() lets pass
const ADVERTS = 240_000; // ms: as long as adverts in between may last
const LEFT = 10_000; // ms without the player: they have gone on to something else

const later = window.setTimeout.bind(window);
// In a tab behind another one, the browser lets a silent page go on with a chain
// of timers only once a minute. A message in between breaks the chain: once a second.
const { port1, port2 } = new MessageChannel();
const post = port1.postMessage.bind(port1); // the browser's own, whatever the page puts in its place later
const due = [];
port2.onmessage = () => due.shift()();
const wait = (ms) => new Promise((resolve) => later(() => post(due.push(resolve)), ms));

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
 * @param {import("./look.js").Look} options.look  what the person clicked on
 * @param {boolean} options.quick  jump along, without sound
 * @param {ReturnType<import("./record.js").record>} options.recorder
 * @param {(message: object) => void} options.tell
 *   waiting   { why } "play", the person has to start it, or to let it go on; "advert", something else is playing first
 *   nothing   … they did, and still no player has asked for anything
 *   other     { likeness } a video of the same length, with other pictures
 *   unsure    the picture does not tell, and there are several of about that length
 *   protected
 *   found     { source, duration, likeness, path }
 *   anew      { source }  its player has begun from scratch: what was there before does not count
 *   progress  { covered }  0…1
 *   covered   everything has been handed over
 *   stuck     { at }  the player does not go on
 *   left      the page shows something else now
 * @param {AbortSignal} options.signal
 * @returns {{ again(ranges: [number, number][], must?: boolean): void, over: Promise<void> }}
 *   again: has these stretches fetched once more (must: they are missing; otherwise it would only be nicer);
 *   over: the video has been given back
 */
export function drive({ look, quick, recorder, tell, signal }) {
  let theirs = -Infinity; // when the person last did something with the video
  let resting = false; // they have paused it
  let input = -Infinity; // when they last clicked or pressed a key
  let held = false; // the pointer is down: they may be dragging the playhead
  const ours = { to: -1, play: false, pause: false }; // what was last done here, which is not theirs
  let current = null; // number of the MediaSource it plays
  let wanted = []; // stretches to be fetched once more
  let patience = NUDGES;
  let wake = null;
  const again = (ranges, must = true) => {
    wanted = ranges;
    patience = must ? NUDGES : 1;
    wake?.();
  };

  // (Not navigator.userActivation: that is still on from the click before the page was loaded again.)
  const touch = (e) => {
    if (!e.isTrusted) return;
    held = e.type === "pointerdown";
    input = Date.now();
  };
  for (const type of ["pointerdown", "pointerup", "pointercancel", "click", "keydown", "keyup"]) addEventListener(type, touch, { capture: true, passive: true, signal });

  const refused = new WeakSet(); // other videos
  const over = (async () => {
    for (let next = "find"; !signal.aborted && next !== "end"; ) {
      const video = await find(next === "lost");
      if (!video) return;
      const giveBack = take(video);
      try {
        next = await record(video);
      } finally {
        giveBack();
      }
    }
  })();
  return { again, over };

  /** @returns {Promise<"end"|"other"|"lost">} lost: the page has taken this player away; perhaps there is a new one */
  async function record(video) {
    const same = await compare(video);
    if (same !== null && same < ALIKE) {
      refused.add(video);
      tell({ type: "other", likeness: same });
      return "other";
    }
    if (same === null) {
      await wait(2000); // for others that come a little later
      // Saving a neighbour's video would be worse than saving none.
      if (fitting(players()).length > 1 || Math.abs(video.duration - look.duration) > VERY_SAME) {
        tell({ type: "unsure" });
        return "end";
      }
    }
    current = recorder.sourceOf(video);
    if (!signal.aborted) tell({ type: "found", source: current, duration: video.duration, likeness: same, path: pathTo(video) });
    while (!signal.aborted) {
      const how = await playThrough(video);
      if (how !== "covered") return how;
      // At its end the site would go on to the next video.
      if (quick) pause(video);
      tell({ type: "covered" });
      await new Promise((resolve) => {
        wake = resolve;
        signal.addEventListener("abort", resolve, { once: true });
      });
      const source = recorder.sourceOf(video);
      for (const [from, to] of wanted.splice(0)) await recorder.forget(source, from, to);
    }
    return "end";
  }

  // --- Which player? -----------------------------------------------------------

  function fitting(videos) {
    return videos.filter((video) => !refused.has(video) && recorder.sourceOf(video) !== null && isAsLong(video));
  }

  function isAsLong(video) {
    return Math.abs(video.duration - look.duration) <= SAME_LENGTH;
  }

  /** Pixels between a video and where the clicked one was. */
  function distance(video) {
    const { x, y, width, height } = video.getBoundingClientRect();
    return Math.hypot(x + width / 2 + scrollX - look.box.x - look.box.width / 2 - look.scroll.x, y + height / 2 + scrollY - look.box.y - look.box.height / 2 - look.scroll.y);
  }

  /** `lost`: it was there before. */
  async function find(lost) {
    const began = Date.now();
    let said = null;
    let touched = 0;
    for (; !signal.aborted; await wait(TICK * 2)) {
      if (document.readyState === "loading") continue;
      const all = players();
      if (all.some((video) => video.mediaKeys)) return void tell({ type: "protected" });
      // Several of the same length: first the one where it was. The picture has the last word.
      const [video] = fitting(all).sort((a, b) => distance(a) - distance(b));
      if (video) return video;
      if (lost && Date.now() - began > LEFT) return void tell({ type: "left" });
      const why = all.some((other) => !other.paused && !other.ended && other.readyState > 2 && distance(other) < look.box.width / 4) ? "advert" : "play";
      if (why !== said && Date.now() - began > 5000) tell({ type: "waiting", why: (said = why) });
      // They pressed play, and the site has nothing for a browser with H.264 alone.
      if (input > 0) touched ||= input;
      if (touched && Date.now() - touched > 8000 && !recorder.any()) return void tell({ type: "nothing" });
    }
    return null;
  }

  /** How alike the two pictures are; null: it cannot be told. */
  async function compare(video) {
    if (!look.picture || detail(look.picture) < PLAIN) return null;
    let best = null;
    // The frame on the screen and the time beside it can be a few frames apart.
    for (const shift of [0, -0.05, -0.1, 0.05, 0.1]) {
      seek(video, Math.min(look.time + shift, video.duration - 0.05));
      for (const until = Date.now() + 20_000; Date.now() < until && !signal.aborted; await wait(30)) {
        if (!video.seeking && video.readyState >= 2) break;
      }
      const picture = pictureOf(video);
      if (picture) best = Math.max(best ?? -1, likeness(picture, look.picture));
      if (best > 0.95) break;
    }
    return best;
  }

  // --- Whose video is it? -----------------------------------------------------------

  /** Takes the player over; returns how to give it back. */
  function take(video) {
    const { loop } = video;
    const loud = quick ? hush(video) : () => {};
    const isTheirs = (e) => {
      if (e.target !== video || !(held || Date.now() - input < INPUT)) return false;
      return e.type === "seeking" ? Math.abs(video.currentTime - ours.to) > 0.05 : !ours[e.type];
    };
    const heard = (e) => {
      const yes = isTheirs(e);
      if (e.target === video) ours[e.type] = false;
      if (!yes) return;
      if (e.type === "seeking" || e.type === "play") theirs = Date.now();
      if (e.type !== "seeking") resting = e.type === "pause" && !video.ended;
    };
    const events = ["pause", "play", "seeking"];
    for (const type of events) addEventListener(type, heard, true);
    video.loop = false;
    return () => {
      for (const type of events) removeEventListener(type, heard, true);
      video.loop = loop;
      // Theirs now, or already the next film in the same player.
      if (Date.now() - theirs < THEIRS || !isAsLong(video)) return loud();
      if (!quick) return loud();
      try {
        // The browser stops a video that turns loud without a click of theirs, so it is stopped here.
        pause(video);
        seek(video, look.time);
      } finally {
        loud();
      }
    };
  }

  function seek(video, to) {
    ours.to = Math.min(Math.max(to, 0), video.duration);
    video.currentTime = ours.to;
  }

  function play(video) {
    ours.play = true;
    // Some pages have a play() of their own, which gives nothing back.
    video.play()?.catch?.(() => (ours.play = false));
  }

  function pause(video) {
    if (video.paused) return;
    ours.pause = true;
    video.pause();
  }

  // --- Playing it through ---------------------------------------------------------

  /** @returns {Promise<"covered"|"lost"|"end">} covered: everything has been handed over */
  async function playThrough(video) {
    const address = location.href;
    let away = 0; // since when the player has shown something else
    let most = 0; // s: how far ahead this player loads
    let total = -1;
    let news = Date.now(); // when something new last arrived
    let nudges = 0;
    let sought = { to: -1, at: 0 };
    let whole = 0; // when nothing but perhaps a last bit was missing
    let paused = false; // by them, and it was told
    for (; !signal.aborted; await wait(TICK)) {
      const source = recorder.sourceOf(video);
      const { duration } = video;
      const have = recorder.have(source);
      if (!video.isConnected) return "lost";
      if (!have.length || !isAsLong(video)) {
        // An advert in between has the player. Or the page has gone on to another video.
        away ||= Date.now();
        if (Date.now() - away < (location.href === address ? ADVERTS : LEFT)) continue;
        tell({ type: "left" });
        return "end";
      }
      away = 0;
      if (source !== current) {
        tell({ type: "anew", source: (current = source) });
        total = -1;
      }
      const missing = gaps(have, duration, HOLE, recorder.ended(source));
      const seconds = duration - missing.reduce((sum, [a, b]) => sum + b - a, 0);
      if (seconds > total + 0.05) {
        total = seconds;
        news = Date.now();
        nudges = 0;
        tell({ type: "progress", covered: Math.min(1, total / duration) });
      }
      if (!missing.length) {
        const end = Math.min(...have.map((ranges) => ranges.at(-1)?.[1] ?? 0));
        whole ||= Date.now();
        if (duration - end < 0.05 || recorder.ended(source) || Date.now() - whole > TAIL) return "covered";
      }
      if (resting !== paused) {
        paused = resting;
        tell(paused ? { type: "waiting", why: "play" } : { type: "progress", covered: Math.min(1, total / duration) });
      }
      if (resting || Date.now() - theirs < THEIRS) {
        news = Date.now();
        continue;
      }

      const now = video.currentTime;
      const next = missing[0]?.[0] ?? duration - 0.05;
      const loaded = join(Array.from({ length: video.buffered.length }, (_, i) => [video.buffered.start(i), video.buffered.end(i)]), HOLE);
      const here = loaded.find(([a, b]) => a <= now + HOLE && b >= now);
      const ahead = here ? here[1] - now : 0;
      most = Math.max(most, ahead);
      if (video.paused) play(video);
      // A player that has enough in hand waits, too, until the playhead comes nearer.
      if (Date.now() - news > STUCK && (quick || ahead < 1)) {
        news = Date.now();
        if (++nudges > patience) {
          tell({ type: "stuck", at: next });
          return "end";
        }
        tell({ type: "nudge", n: nudges, at: next });
        // What gets players going again: a little further, a little back, away and back.
        seek(video, [next + 0.1, next - 4, next + 30, next - 1, next + 0.5, next - 8][nudges - 1]);
        continue;
      }
      if (video.seeking) continue;
      if (here && next >= here[0] - 0.5 && next <= here[1] + 0.5) {
        const keep = Math.min(12, Math.max(2, most / 2));
        if (quick && ahead >= Math.min(most - 0.5, keep * 2) && ahead > keep + 1) seek(video, here[1] - keep);
      } else if (sought.to !== next || Date.now() - sought.at > 3000) {
        // What is missing next is somewhere else.
        sought = { to: next, at: Date.now() };
        seek(video, next - 0.1);
      }
    }
    return "end";
  }
}
