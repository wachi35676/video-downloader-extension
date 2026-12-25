// What a frame notes about its players and its requests (src/button/inspect.js),
// with a pretended page: a few <video>s, and the browser's messages about them.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

const listeners = {};
let tell; // what the browser tells the PerformanceObserver
globalThis.addEventListener = (type, listen) => (listeners[type] = listen);
globalThis.PerformanceObserver = class {
  constructor(hear) {
    tell = (...entries) => hear({ getEntries: () => entries });
  }
  observe() {}
  takeRecords() {
    return [];
  }
};
globalThis.MediaStream = class {};
globalThis.ShadowRoot = class {};
globalThis.location = new URL("https://site.example/watch/1");
let onPage = [];
globalThis.document = { title: "", baseURI: location.href, querySelector: () => null, querySelectorAll: (selector) => (selector === "video" ? onPage : []) };

const { inspect } = await import("../../src/button/inspect.js");

const box = { x: 0, y: 0, left: 0, top: 0, right: 640, bottom: 360, width: 640, height: 360 };
const player = (more) => ({
  localName: "video",
  currentSrc: "blob:https://site.example/1",
  duration: NaN,
  videoWidth: 0,
  videoHeight: 0,
  currentTime: 0,
  buffered: { length: 0 },
  dataset: {},
  attributes: [],
  parentElement: null,
  getRootNode: () => document,
  getBoundingClientRect: () => box,
  getAttribute: () => null,
  hasAttribute: () => false,
  querySelectorAll: () => [],
  ...more,
});
const say = (type, video, at) => listeners[type]({ type, target: video, timeStamp: at });
/** The player begins to load at `at`, and knows its film half a second later. */
function loads(video, at, duration) {
  say("loadstart", video, at);
  Object.assign(video, { duration, videoWidth: 1280, videoHeight: 720 });
  say("loadedmetadata", video, at + 500);
}
const entry = (name, more) => ({ name, initiatorType: "fetch", contentType: "", decodedBodySize: 1000, startTime: 100, workerStart: 0, ...more });
const clock = (t) => Math.round(performance.timeOrigin + t);

beforeEach(() => (onPage = []));

test("when each player began to load, and when it knew its film", () => {
  const [a, b] = (onPage = [player(), player()]);
  loads(a, 1000, 60);
  loads(b, 1200, 30);
  const { since, ready, duration, width, player: number, others } = inspect(a);
  assert.deepEqual([since, ready, duration, width], [clock(1000), clock(1500), 60, 1280]);
  assert.deepEqual(others.map((o) => [o.since, o.duration]), [[clock(1200), 30]]);
  assert.notEqual(others[0].player, number);
});

test("what this element had before is told from what another one has", () => {
  const [a] = (onPage = [player()]);
  loads(a, 2000, 15); // an advert
  loads(a, 17_000, 60);
  const { duration, player: number, others } = inspect(a);
  assert.equal(duration, 60);
  assert.deepEqual(others.filter((o) => o.player === number).map((o) => o.duration), [15]);
});

test("a live stream: endless, however a player writes that, or longer all the time", () => {
  const live = (duration) => {
    const v = player();
    onPage = [v];
    loads(v, 3000, duration);
    return v;
  };
  for (const endless of [Infinity, 2 ** 32]) assert.deepEqual((({ live, duration, growing }) => [live, duration, growing])(inspect(live(endless))), [true, null, false]);
  const v = live(30);
  assert.equal(inspect(v).growing, false);
  v.duration = 42;
  say("durationchange", v, 9000);
  assert.deepEqual((({ live, duration, growing }) => [live, duration, growing])(inspect(v)), [false, 42, true]);
});

test("a camera is no video", () => {
  const v = player({ currentSrc: "", srcObject: new MediaStream() });
  assert.deepEqual((({ camera, src }) => [camera, src])(inspect(v)), [true, ""]);
  // A MediaSource that was given the same way is one, without an address.
  assert.deepEqual((({ camera, src }) => [camera, src])(inspect(player({ currentSrc: "", srcObject: {} }))), [false, "blob:srcObject"]);
});

test("requests: the extension's own are not the page's, and what may name the film is kept", () => {
  const v = player();
  onPage = [v];
  loads(v, 4000, 60);
  tell(
    entry("https://site.example/api/film/7", { contentType: "application/json" }),
    entry("https://cdn.example/7/index.m3u8"),
    entry("https://cdn.example/7/index.m3u8", { startTime: 9000 }),
    entry("https://cdn.example/7/index.m3u8#t=0", { startTime: 9500 }),
    entry("https://site.example/look.css", { initiatorType: "link" })
  );
  const found = () => new Map(inspect(v).requests.map((r) => [r.url, r]));
  const manifest = found().get("https://cdn.example/7/index.m3u8");
  assert.deepEqual([manifest.first, manifest.last, manifest.times], [clock(100), clock(9000), 2]);
  assert.deepEqual([...found().keys()].filter((url) => url.endsWith("#t=0") || url.endsWith(".css")), []);
  // Two hours of pieces later.
  tell(...Array.from({ length: 2000 }, (_, i) => entry(`https://cdn.example/7/${i}.ts`)));
  const after = found();
  assert.ok(after.has("https://cdn.example/7/index.m3u8") && after.has("https://site.example/api/film/7") && after.has("https://cdn.example/7/1999.ts"));
  assert.ok(after.size <= 501, String(after.size));
});

test("a page that asks for its data under a new address every second does not fill the memory", () => {
  const v = player();
  onPage = [v];
  loads(v, 5000, 60);
  tell(...Array.from({ length: 3000 }, (_, i) => entry(`https://site.example/api/viewers?at=${i}`, { contentType: "application/json" })));
  assert.ok(inspect(v).requests.length <= 501);
});
