// The driver (src/page/capture/drive.js) against a make-believe player: how it
// gets a whole film out of it, and that the person always comes first. The
// real ones are in test/e2e/capture.mjs.

import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "../../src/page/capture/ranges.js";

// --- A page with players in it ---------------------------------------------------

// Ten times as fast as life.
const PACE = 10;
const { now } = Date;
const start = now();
Date.now = () => start + (now() - start) * PACE;
globalThis.window = { setTimeout: (f, ms) => setTimeout(f, ms / PACE) };
const life = (ms) => new Promise((r) => setTimeout(r, ms / PACE));
globalThis.MessageChannel = class {
  port2 = {}; // Node's own would keep the test from ending
  port1 = { postMessage: () => setImmediate(() => this.port2.onmessage()) };
};

const listeners = [];
globalThis.addEventListener = (type, f, options) => {
  listeners.push([type, f]);
  options?.signal?.addEventListener("abort", () => globalThis.removeEventListener(type, f));
};
globalThis.removeEventListener = (type, f) => {
  const at = listeners.findIndex((l) => l[0] === type && l[1] === f);
  if (at >= 0) listeners.splice(at, 1);
};
const fire = (type, target) => {
  let stopped = false;
  for (const [t, f] of [...listeners]) if (t === type && !stopped) f({ type, target, isTrusted: true, stopImmediatePropagation: () => (stopped = true) });
};
const click = (f) => {
  fire("pointerdown");
  fire("pointerup");
  f();
};
Object.assign(globalThis, { scrollX: 0, scrollY: 0 });

class HTMLMediaElement {
  get muted() {
    return this.isMuted;
  }
  set muted(value) {
    this.isMuted = value;
  }
}
globalThis.HTMLMediaElement = HTMLMediaElement;
let videos = [];
// A picture of a video: its film's number and the time, as bars that move.
const shade = (film, time, i) => ((i * (film + 3) + Math.floor(time * 4) * 7) % 32) * 8;
globalThis.document = {
  readyState: "complete",
  querySelectorAll: (name) => videos.filter((v) => name === "*" || name === v.localName),
  createElement: () => ({
    getContext: () => ({
      drawImage(video) {
        this.shown = video;
      },
      getImageData() {
        const { film, currentTime } = this.shown;
        return { data: Uint8ClampedArray.from({ length: 32 * 18 * 4 }, (_, i) => shade(film, currentTime, i >> 2)) };
      },
    }),
  }),
};

/** A video with a player that keeps `ahead` seconds loaded, piece by piece, `speed` pieces a tick, and throws away what is behind. */
class Video extends HTMLMediaElement {
  localName = "video";
  videoWidth = 640;
  readyState = 4;
  mediaKeys = null;
  isMuted = false;
  loop = true;
  paused = false;
  seeking = false;
  ended = false;
  seeks = [];
  held = [];
  given = [];
  #time = 0;
  constructor({ film = 1, duration = 60, ahead = 20, behind = 10, speed = 1, y = 0, dead = () => false }) {
    super();
    Object.assign(this, { film, duration, ahead, behind, speed, y, dead });
    this.go();
  }
  go() {
    this.timer = setInterval(() => {
      for (let i = 0; i < PACE; i++) this.tick();
    }, 20);
  }
  getRootNode = () => document;
  get isConnected() {
    return videos.includes(this);
  }
  getBoundingClientRect = () => ({ x: 0, y: this.y, width: 640, height: 360 });
  get buffered() {
    const { held } = this;
    return { length: held.length, start: (i) => held[i][0], end: (i) => held[i][1] };
  }
  get currentTime() {
    return this.#time;
  }
  set currentTime(to) {
    this.#time = to;
    this.seeks.push(to);
    fire("seeking", this);
  }
  play() {
    this.paused = false;
    fire("play", this);
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
    fire("pause", this);
  }
  tick() {
    const here = this.held.find(([a, b]) => a <= this.#time + 0.1 && b >= this.#time);
    if (!this.paused && here) this.#time = Math.min(here[1], this.#time + 0.02);
    for (let n = 0; n < this.speed; n++) {
      const end = this.held.find(([a, b]) => a <= this.#time + 0.1 && b >= this.#time)?.[1] ?? Math.floor(this.#time / 2) * 2;
      if (end >= this.duration || end - this.#time > this.ahead || this.dead(end, this)) break;
      const piece = [end, Math.min(end + 2, this.duration)];
      this.given = join([...this.given, piece], 0.01);
      this.held = join([...this.held, piece], 0.01).filter(([, b]) => b > this.#time - this.behind);
    }
  }
}

const recorder = {
  sourceOf: (video) => video.film,
  have: (source) => videos.filter((v) => v.film === source).map((v) => v.given),
  ended: () => false,
  any: () => true,
  async forget(source, from, to) {
    for (const v of videos.filter((x) => x.film === source)) for (const name of ["given", "held"]) v[name] = v[name].flatMap(([a, b]) => [[a, Math.min(b, from)], [Math.max(a, to), b]]).filter(([a, b]) => b > a);
  },
};

const { drive } = await import("../../src/page/capture/drive.js");
const { lookAt, whyNot } = await import("../../src/page/capture/look.js");

globalThis.MediaStream = class {};
Uint8Array.prototype.toBase64 ??= () => ""; // Node 22 does not have it
globalThis.location = new URL("https://example.com/watch");
const seen = (film, { time = 11.3, duration = 60, y = 0 } = {}) => {
  const video = { film, duration, currentTime: time, videoWidth: 640, readyState: 4, currentSrc: "blob:x", src: "blob:x", seekable: { length: 0 }, getBoundingClientRect: () => ({ x: 0, y, width: 640, height: 360 }) };
  return lookAt(video);
};

test("what can be recorded, and what cannot", () => {
  const video = { duration: 60, src: "blob:x", currentSrc: "blob:x", seekable: { length: 1, start: () => 0 } };
  const at = (address, more) => {
    globalThis.location = new URL(address);
    const why = whyNot({ ...video, ...more });
    globalThis.location = new URL("https://example.com/watch");
    return why;
  };
  assert.equal(at("https://example.com/"), null);
  assert.equal(at("https://www.netflix.com/"), null, "but for its protection");
  for (const address of ["https://www.youtube.com/watch", "https://m.youtube.com/", "https://www.youtube-nocookie.com/embed/x", "https://x.com/", "https://mobile.twitter.com/", "https://www.instagram.com/", "https://www.facebook.com/", "https://fb.watch/", "https://www.tiktok.com/", "https://old.reddit.com/", "about:srcdoc"]) assert.equal(at(address), "site", address);
  assert.equal(at("https://example.com/", { mediaKeys: {} }), "protected");
  assert.equal(at("https://example.com/", { srcObject: new MediaStream() }), "camera");
  assert.equal(at("https://example.com/", { src: "https://example.com/a.mp4", currentSrc: "https://example.com/a.mp4" }), "file");
  assert.equal(at("https://example.com/", { duration: Infinity }), "live");
  assert.equal(at("https://example.com/", { seekable: { length: 1, start: () => 30 } }), "live", "its beginning is gone");
  assert.equal(at("https://example.com/", { duration: NaN }), "empty");
  const growing = { ...video };
  assert.equal(whyNot(growing), null);
  growing.duration = 66;
  assert.equal(whyNot(growing), "live", "it has grown since the last question");
});

async function run(players, look, { quick = true, until = "covered", ms = 60_000, during = () => {} } = {}) {
  videos = players;
  const messages = [];
  const over = new AbortController();
  const heard = Promise.withResolvers();
  const driver = drive({ look, quick, recorder, signal: over.signal, tell: (m) => (messages.push(m), m.type === until && heard.resolve(m)) });
  const late = setTimeout(() => heard.reject(new Error(`no "${until}", but ${JSON.stringify(messages.slice(-4))}`)), ms / PACE);
  try {
    during({ driver, messages });
    const last = await heard.promise;
    return { messages, last, driver, end: async () => (over.abort(), await driver.over) };
  } catch (e) {
    over.abort();
    throw e;
  } finally {
    clearTimeout(late);
    if (until !== "covered") over.abort();
    for (const v of players) clearInterval(v.timer);
  }
}

test("a whole film, much faster than it plays, and the video is as it was", async () => {
  const video = new Video({});
  const from = Date.now();
  const { messages, end } = await run([video], seen(1));
  assert.deepEqual(video.given, [[0, 60]]);
  assert.ok(Date.now() - from < 30_000, `${Date.now() - from} ms for 60 s`);
  assert.equal(messages.find((m) => m.type === "found").likeness > 0.95, true);
  assert.equal(video.isMuted, true, "silent while it jumps");
  assert.equal(video.muted, false, "which the page does not see");
  assert.equal(video.paused, true, "or the site would go on to its next video");
  await end();
  assert.equal(video.isMuted, false);
  assert.equal(video.loop, true);
  assert.equal(video.paused, true);
  assert.equal(video.currentTime, 11.3);
  assert.equal(listeners.filter(([type]) => type !== "volumechange").length, 0, "nothing of ours stays");
});

test("calmly: only what was skipped is gone back to", async () => {
  const video = new Video({ duration: 24, ahead: 30 });
  const { end } = await run([video], seen(1, { duration: 24, time: 4 }), { quick: false });
  assert.deepEqual(video.given, [[0, 24]]);
  assert.equal(video.isMuted, false);
  assert.ok(video.seeks.length <= 2, `jumped to ${video.seeks}`);
  await end();
  assert.equal(video.paused, false, "it plays on");
});

test("a player that keeps next to nothing", async () => {
  const video = new Video({ ahead: 5, behind: 1, duration: 30 });
  const { end } = await run([video], seen(1, { duration: 30 }));
  assert.deepEqual(video.given, [[0, 30]]);
  await end();
});

test("of two videos of the same length the one that was clicked", async () => {
  const [other, wanted] = [new Video({ film: 1 }), new Video({ film: 2, y: 400 })];
  // It is in the other's place now.
  const { messages, end } = await run([other, wanted], seen(2, { y: 0 }));
  assert.deepEqual(messages.filter((m) => /other|found/.test(m.type)).map((m) => [m.type, m.source]), [["other", undefined], ["found", 2]]);
  assert.deepEqual(wanted.given, [[0, 60]]);
  assert.deepEqual(messages.find((m) => m.type === "found").path, [1, "video"]);
  await end();
});

test("two of the same length and a black picture: nobody guesses", async () => {
  const look = { ...seen(1), picture: Array(32 * 18).fill(16) };
  await run([new Video({ film: 1 }), new Video({ film: 2, y: 400 })], look, { until: "unsure" });
  await run([new Video({ film: 1, duration: 60.3 })], look, { until: "unsure" });
  const { end } = await run([new Video({ film: 1 })], look);
  await end();
});

test("the person pauses it: it stays paused until they play it again", async () => {
  const video = new Video({ duration: 120, speed: 0.5 });
  let seeks;
  const { messages, end } = await run([video], seen(1, { duration: 120 }), {
    ms: 90_000,
    async during() {
      await life(1500);
      {
        click(() => video.pause());
        seeks = video.seeks.length;
      }
      await life(5000);
      {
        assert.equal(video.paused, true);
        assert.equal(video.seeks.length, seeks);
        click(() => video.play());
      }
    },
  });
  assert.ok(seeks < video.seeks.length);
  assert.deepEqual(video.given, [[0, 120]]);
  const at = messages.findIndex((m) => m.type === "waiting");
  assert.equal(messages[at].why, "play");
  assert.equal(messages[at + 1].type, "progress", "and then it goes on");
  await end();
});

test("what came in a poor quality is asked for again", async () => {
  const video = new Video({ duration: 40 });
  videos = [video];
  const { driver, messages, end } = await run([video], seen(1, { duration: 40 }));
  video.go();
  driver.again([[4, 12]]);
  for (let i = 0; i < 200 && messages.filter((m) => m.type === "covered").length < 2; i++) await life(500);
  clearInterval(video.timer);
  assert.equal(messages.filter((m) => m.type === "covered").length, 2);
  assert.deepEqual(video.given, [[0, 40]]);
  await end();
});

test("the page takes the player away and puts in a new one", async () => {
  const [old, young] = [new Video({ duration: 80, speed: 0.5 }), new Video({ duration: 80, speed: 0.5 })];
  const { messages, end } = await run([old], seen(1, { duration: 80 }), {
    ms: 90_000,
    async during() {
      await life(4000);
      videos = [young];
    },
  });
  clearInterval(young.timer);
  assert.equal(old.isMuted, false, "given back");
  assert.equal(messages.filter((m) => m.type === "found").length, 2);
  assert.deepEqual(young.given, [[0, 80]]);
  await end();
});

test("a page whose video throws: that ends it, and the sound is back", async () => {
  const video = new Video({ duration: 20 });
  video.pause = () => {
    throw new Error("of the page");
  };
  const { driver } = await run([video], seen(1, { duration: 20 }), { until: "progress" });
  await assert.rejects(Promise.race([driver.over, life(20_000)]), /of the page/);
  assert.equal(video.isMuted, false);
});

test("the page goes on to something else: nobody waits for ever", async () => {
  await run([new Video({ duration: 80, speed: 0.5 })], seen(1, { duration: 80 }), {
    until: "left",
    ms: 40_000,
    async during() {
      await life(4000);
      videos = [];
    },
  });
  // The same player, with the next film in it: that one is not touched.
  const video = new Video({ duration: 80, speed: 0.5 });
  let seeks;
  await run([video], seen(1, { duration: 80 }), {
    until: "left",
    ms: 40_000,
    async during() {
      await life(4000);
      globalThis.location = new URL("https://example.com/next");
      Object.assign(video, { film: 2, duration: 33, given: [], held: [] });
      seeks = video.seeks.length;
    },
  });
  globalThis.location = new URL("https://example.com/watch");
  await life(1000);
  assert.deepEqual([video.seeks.length, video.paused, video.isMuted], [seeks, false, false]);
});

test("a player that does not go on is given up", async () => {
  const video = new Video({ duration: 40, dead: (at) => at >= 20 && at < 24 });
  const { last } = await run([video], seen(1, { duration: 40 }), { until: "stuck", ms: 120_000 });
  assert.equal(Math.round(last.at), 20);
});

test("… and soon, when it was only asked for something nicer", async () => {
  let done = false;
  const video = new Video({ duration: 40, dead: (at) => done && at >= 4 && at < 12 });
  const { driver, messages, end } = await run([video], seen(1, { duration: 40 }));
  done = true;
  video.go();
  const from = Date.now();
  driver.again([[4, 12]], false);
  for (let i = 0; i < 100 && messages.at(-1).type !== "stuck"; i++) await life(500);
  clearInterval(video.timer);
  assert.equal(messages.at(-1).type, "stuck");
  assert.ok(Date.now() - from < 20_000, `${Date.now() - from} ms`);
  await end();
});
