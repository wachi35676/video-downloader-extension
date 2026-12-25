// To which video a save belongs: src/button/saves.js
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { addSave, forget, latestSaves, named, running, saveById, saveOf } from "../../src/button/saves.js";

/** As much of a <video> as is looked at. */
const player = (of = {}) => {
  const video = Object.assign(new EventTarget(), { src: "", currentSrc: "", srcObject: null, networkState: 1, poster: "", duration: NaN, page: "https://example.com/", ...of });
  video.hasAttribute = (name) => name === "src" && !!video.src;
  Object.defineProperty(video, "ownerDocument", { get: () => ({ URL: video.page }) });
  return video;
};
let n = 0;
const blob = () => `blob:https://example.com/${++n}`;

/** The player loads something, as a browser does it: the length comes later. */
const load = (video, { duration, ...of } = {}) => {
  Object.assign(video, { currentSrc: blob(), networkState: 2, duration: NaN, ...of });
  video.dispatchEvent(new Event("loadstart"));
  return () => (video.duration = duration);
};

beforeEach(() => latestSaves().forEach(forget));

test("the clicked video shows its save, others do not", () => {
  const clicked = player({ src: blob(), duration: 20 });
  const save = addSave(clicked);
  assert.equal(saveOf(clicked), save);
  assert.equal(saveOf(player({ src: blob(), duration: 20 })), null);
  assert.equal(saveById(save.id), save);
});

test("an element that goes on to the next post does not keep the state", () => {
  const video = player({ src: blob(), poster: "https://cdn.example.com/1.jpg", duration: 15 });
  addSave(video);
  Object.assign(video, { src: "", currentSrc: video.src, networkState: 0, duration: NaN }); // emptied: currentSrc stays behind
  assert.equal(saveOf(video), null);
  Object.assign(video, { src: blob(), networkState: 1, duration: 15, poster: "https://cdn.example.com/2.jpg" });
  assert.equal(saveOf(video), null);
});

test("the same length on the same page is no proof", () => {
  addSave(player({ src: blob(), duration: 15.069 }));
  assert.equal(saveOf(player({ src: blob(), duration: 15.069 })), null);
});

test("the same post in a new player is recognised by its poster and length", () => {
  const poster = "https://cdn.example.com/1.jpg";
  const save = addSave(player({ src: blob(), poster, duration: 37.8 }));
  assert.equal(saveOf(player({ src: blob(), poster, duration: 37.8 })), save);
  assert.equal(saveOf(player({ src: blob(), poster, duration: NaN })), null); // not loaded yet
  assert.equal(saveOf(player({ src: blob(), poster, duration: 12 })), null); // one poster for all videos of a site
});

test("a MediaSource given as an object", () => {
  const stream = {};
  const save = addSave(player({ srcObject: stream, duration: 5 }));
  assert.equal(saveOf(player({ srcObject: stream, duration: 5 })), save);
  assert.equal(saveOf(player({ srcObject: {}, duration: 5 })), null);
});

test("a player that goes on to the next page's video in the same stream", () => {
  const video = player({ src: blob(), duration: 200, page: "https://example.com/watch?v=1" });
  const save = addSave(video);
  video.page = "https://example.com/"; // the same video in a mini player
  assert.equal(saveOf(video), save);
  Object.assign(video, { page: "https://example.com/watch?v=2", duration: 340 });
  assert.equal(saveOf(video), null);
});

test("a live stream gets longer all the time", () => {
  const video = player({ src: blob(), duration: 100 });
  const save = addSave(video);
  video.duration = 900;
  assert.equal(saveOf(video), save);
});

test("clicked during an advert: the video after it has the state", () => {
  const video = player({ src: blob(), duration: 15 });
  const save = addSave(video);
  assert.equal(named(save, { id: "yt:1", duration: 213 }), save);
  assert.equal(saveOf(video), save);
  Object.assign(video, { src: blob(), duration: 213.4 });
  assert.equal(saveOf(video), save);
  assert.equal(saveOf(player({ src: blob(), duration: 213.4 })), null); // another element on that page
  Object.assign(video, { src: blob(), duration: 60 });
  assert.equal(saveOf(video), null);
});

for (const poster of ["https://cdn.example.com/1.jpg", ""])
  test(`a player that has loaded nothing yet, ${poster ? "with" : "without"} a poster`, () => {
    const video = player({ networkState: 0, poster });
    const save = named(addSave(video), { id: "bluesky:1", duration: undefined });
    assert.equal(saveOf(video), save);
    assert.equal(saveOf(player({ networkState: 0, poster })), null); // the next one on the page
    const itsLength = load(video, { duration: 52.5 }); // pressed play
    assert.equal(saveOf(video), save);
    itsLength();
    assert.equal(saveOf(video), save);
    load(video, { duration: 52.5, poster: poster.replace("1.jpg", "2.jpg") })(); // the next post
    assert.equal(saveOf(video), null);
  });

test("a player that goes to another post before it has loaded anything", () => {
  const video = player({ networkState: 0, poster: "https://cdn.example.com/1.jpg" });
  addSave(video);
  video.poster = "https://cdn.example.com/2.jpg";
  assert.equal(saveOf(video), null);
  load(video, { duration: 20 })();
  assert.equal(saveOf(video), null);
});

test("… or while nobody looks", () => {
  const video = player({ networkState: 0 });
  addSave(video);
  load(video, { duration: 20 })();
  load(video, { duration: 30 })();
  assert.equal(saveOf(video), null);
});

test("an advert comes first in a player that had loaded nothing", () => {
  const video = player({ networkState: 0 });
  const save = named(addSave(video), { id: "yt:1", duration: 213 });
  load(video, { duration: 15 })();
  assert.equal(saveOf(video), save);
  load(video, { duration: 213.4 })();
  assert.equal(saveOf(video), save);
});

test("clicked before the length was known, then the same stream goes on to the next page's video", () => {
  const video = player({ src: blob(), page: "https://example.com/watch?v=1" });
  const save = addSave(video);
  video.duration = 200;
  assert.equal(saveOf(video), save);
  Object.assign(video, { page: "https://example.com/watch?v=2", duration: 340 });
  assert.equal(saveOf(video), null);
});

test("the next post of a feed in the same element, of nearly the same length, is another video", () => {
  // As on TikTok's front page: one <video>, one address, posts of 13.40 s and 12.58 s.
  const video = player({ src: blob(), duration: 13.4, page: "https://www.tiktok.com/" });
  const save = named(addSave(video), { id: "tt:1", duration: 13.4 });
  assert.equal(saveOf(video), save);
  for (const duration of [12.58, 13.44, 13.4]) {
    Object.assign(video, { src: blob(), duration });
    assert.equal(saveOf(video), null, String(duration));
  }
});

test("a player that loads its video anew on the video's own page still has it", () => {
  const video = player({ src: blob(), duration: 213, page: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" });
  const save = named(addSave(video), { id: "yt:dQw4w9WgXcQ", duration: 213 });
  Object.assign(video, { src: blob(), duration: 30 }); // an advert in the middle
  assert.equal(saveOf(video), null);
  Object.assign(video, { src: blob(), duration: 213.4 });
  assert.equal(saveOf(video), save);
});

test("… but a page is not a video's own because its address happens to hold those digits", () => {
  const video = player({ src: blob(), duration: 20, page: "http://localhost:52305/feed?page=10" });
  named(addSave(video), { id: "bench:0", duration: 20 });
  Object.assign(video, { src: blob(), duration: 20 });
  assert.equal(saveOf(video), null);
});

test("a placeholder for a poster is no mark", () => {
  const poster = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
  addSave(player({ src: blob(), poster, duration: 15 }));
  assert.equal(saveOf(player({ src: blob(), poster, duration: 15 })), null);
});

test("the same video clicked in two places is saved once", () => {
  const first = player({ src: blob(), duration: 9 });
  const second = player({ src: blob(), duration: 9 });
  const running1 = named(addSave(first), { id: "tt:7", duration: 9 });
  assert.equal(named(addSave(second), { id: "tt:7", duration: 9 }), null);
  assert.equal(saveOf(second), running1);
  assert.equal(latestSaves().length, 1);
  running1.state = "done";
  const again = addSave(second); // a click once it is there: wanted again
  assert.equal(named(again, { id: "tt:7", duration: 9 }), again);
  assert.equal(saveOf(second), again);
});

test("whatever a page says instead of an answer does no harm", () => {
  const video = player({ src: blob(), duration: 12 });
  for (const source of [undefined, {}, { id: 7, duration: "x" }, { id: { a: 1 }, duration: {} }, "nonsense"]) assert.ok(named(addSave(video), source));
  assert.ok(saveOf(video));
  assert.equal(saveOf(player({ src: blob(), duration: 12 })), null);
});

test("no answer from the site joins nothing", () => {
  const a = addSave(player({ src: blob() }));
  const b = addSave(player({ src: blob() }));
  assert.equal(named(a, null), a);
  assert.equal(named(b, null), b);
});

test("which states are still under way", () => {
  assert.ok(["preparing", "downloading", "recording"].every((state) => running({ state })));
  assert.ok(!["done", "failed", "cancelled"].some((state) => running({ state })));
  assert.ok(!running(null));
});
