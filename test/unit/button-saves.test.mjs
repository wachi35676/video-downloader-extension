// To which video a save belongs: src/button/saves.js
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { addSave, forget, latestSaves, named, running, saveById, saveOf } from "../../src/button/saves.js";

/** As much of a <video> as is looked at. */
const player = (of = {}) => {
  const video = { src: "", currentSrc: "", srcObject: null, networkState: 1, poster: "", duration: NaN, page: "https://example.com/", ...of };
  video.hasAttribute = (name) => name === "src" && !!video.src;
  Object.defineProperty(video, "ownerDocument", { get: () => ({ URL: video.page }) });
  return video;
};
let n = 0;
const blob = () => `blob:https://example.com/${++n}`;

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
