import assert from "node:assert/strict";
import { test } from "node:test";
import { decide, idFromAddress, lengthOf, look, nameOf, playerOf } from "../../src/page/youtube-player.js";

const A = "aaaaaaaaaaa";
const B = "bbbbbbbbbbb";

/** A player element as YouTube makes it: a <div> with functions on it. */
function player({ id = "movie_player", playing, loaded = playing, title = "", author = "", seconds = 30, classes = [], ...functions }) {
  return {
    id,
    classList: { contains: (c) => classes.includes(c) },
    getVideoData: () => ({ video_id: playing, title: `${title}`, author }),
    getPlayerResponse: () => (loaded ? { videoDetails: { videoId: loaded, title, author, lengthSeconds: String(seconds) } } : null),
    ...functions,
  };
}
const on = (p, href) => decide(look(p, href));

test("addresses that name a video", () => {
  for (const href of [`https://www.youtube.com/watch?v=${A}&list=PL1&index=2`, `https://www.youtube.com/shorts/${A}?feature=share`, `https://www.youtube-nocookie.com/embed/${A}`, `https://m.youtube.com/shorts/${A}`, `https://www.youtube.com/live/${A}`]) assert.equal(idFromAddress(href), A);
  for (const href of ["https://www.youtube.com/", "https://www.youtube.com/shorts/", "https://www.youtube.com/embed/videoseries?list=PL1", "https://www.youtube.com/embed/live_stream?channel=UC1", "https://www.youtube.com/@someone/live", "https://www.youtube.com/feed/subscriptions"]) assert.equal(idFromAddress(href), null);
});

test("the player around the clicked video, not another one on the page", () => {
  const outer = { getVideoData() {}, parentElement: null };
  const inner = { parentElement: outer, getVideoData() {} };
  assert.equal(playerOf({ parentElement: { parentElement: inner } }), inner);
  assert.equal(playerOf({ parentElement: null }), null);
});

test("a Short that is simply playing", () => {
  assert.deepEqual(on(player({ id: "shorts-player", playing: A }), `https://www.youtube.com/shorts/${A}`), { id: A, sure: true });
});

test("the middle of a swipe is not certain, whichever changes first", () => {
  assert.equal(on(player({ id: "shorts-player", playing: A }), `https://www.youtube.com/shorts/${B}`).sure, false);
  assert.equal(on(player({ id: "shorts-player", playing: B }), `https://www.youtube.com/shorts/${A}`).sure, false);
  assert.equal(on(player({ id: "shorts-player", playing: B, loaded: A }), `https://www.youtube.com/shorts/${B}`).sure, false);
});

test("an advert in front: the video behind it, whichever id the player reports", () => {
  const href = `https://www.youtube.com/watch?v=${A}`;
  for (const sign of [{ classes: ["ad-showing"] }, { getAdState: () => 1 }, { getPresentingPlayerType: () => 2 }]) {
    assert.deepEqual(on(player({ playing: B, loaded: A, ...sign }), href), { id: A, sure: true });
    assert.deepEqual(on(player({ playing: A, loaded: A, ...sign }), href), { id: A, sure: true });
  }
});

test("the small player and hover previews go by the player alone", () => {
  assert.deepEqual(on(player({ playing: A }), "https://www.youtube.com/"), { id: A, sure: true });
  assert.deepEqual(on(player({ playing: A }), `https://www.youtube.com/shorts/${B}`), { id: A, sure: true });
  assert.deepEqual(on(player({ id: "inline-preview-player", playing: B }), `https://www.youtube.com/watch?v=${A}`), { id: B, sure: true });
});

test("an embed that was given another video: the one it plays, at once", () => {
  assert.deepEqual(on(player({ playing: B }), `https://www.youtube.com/embed/${A}`), { id: B, sure: true });
});

test("nothing loaded, or a player that throws", () => {
  assert.equal(on(player({ playing: undefined }), "https://www.youtube.com/").id, null);
  const broken = { id: "movie_player", classList: { contains: () => false }, getVideoData() { throw new Error("x"); } };
  assert.equal(on(broken, "https://www.youtube.com/").id, null);
});

test("file names", () => {
  const name = (title, author, short = true) => nameOf({ title, author, short });
  assert.equal(name("Ranking Best Of Snowball Fights", "MrPurifiedWater"), "Ranking Best Of Snowball Fights");
  assert.equal(name("#fyp #funny #shorts", "Some Channel"), "Some Channel - #fyp #funny #shorts");
  assert.equal(name("😂😂😂", "Some Channel"), "Some Channel - 😂😂😂");
  assert.equal(name("Wait for it", "Some Channel"), "Some Channel - Wait for it");
  assert.equal(name("Wait for it", "Some Channel", false), "Wait for it");
  assert.equal(name("NBA: Curry", "NBA"), "NBA: Curry");
  assert.equal(name("वाह क्या गोल है देखो सब लोग", "चैनल"), "वाह क्या गोल है देखो सब लोग");
  assert.equal(name("", "Some Channel"), "Some Channel");
  assert.equal(name("", ""), null);
});

test("the length: the element's own, but never an advert's", () => {
  assert.equal(lengthOf({ duration: 36.8 }, { seconds: 37 }), 36.8);
  assert.equal(lengthOf({ duration: 15 }, { seconds: 634 }), 634);
  assert.equal(lengthOf({ duration: NaN }, { seconds: 37 }), 37);
  assert.equal(lengthOf({ duration: Infinity }, { seconds: 0 }), null);
});
