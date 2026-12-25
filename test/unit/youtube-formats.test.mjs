import assert from "node:assert/strict";
import { test } from "node:test";
import { allProtected, chooseFormats, linesOf } from "../../src/offscreen/youtube-formats.js";
import { parsed } from "../fixtures/youtube/formats.mjs";

const pick = (options, quality, seconds) => {
  const chosen = chooseFormats(parsed(options), quality, seconds);
  return chosen && { video: chosen.video?.itag ?? null, audio: chosen.audio?.itag ?? null, language: chosen.audio?.language ?? null, lines: chosen.video ? linesOf(chosen.video) : null };
};

test("a click: H.264 and AAC at the best resolution that has them, though VP9 goes higher", () => {
  assert.deepEqual(pick(), { video: 137, audio: 140, language: null, lines: 1080 });
  assert.deepEqual(pick({ tall: false }), { video: 137, audio: 140, language: null, lines: 1080 });
});

test("normal sound, not the stable-volume copy with the higher bitrate", () => {
  assert.equal(chooseFormats(parsed()).audio.is_drc, false);
});

test("the popup asked for a resolution only VP9 and AV1 have", () => {
  assert.deepEqual(pick({}, { maxLines: 2160 }), { video: 313, audio: 140, language: null, lines: 2160 });
  assert.equal(pick({ hdr: true }, { maxLines: 2160 }).video, 313, "ordinary colours before HDR");
});

test("the popup asked for a resolution H.264 has too", () => {
  assert.equal(pick({}, { maxLines: 1080 }).video, 137);
  assert.equal(pick({}, { maxLines: 720 }).video, 136);
  assert.equal(pick({}, { maxLines: 1200 }).video, 137, "the best up to it");
  assert.equal(pick({}, { maxLines: 144 }).lines, 360, "or else the smallest there is");
});

test("automatic dubbing: the original language, also when a dub is the default", () => {
  assert.equal(pick({ dubs: true }).language, "en");
  assert.equal(pick({ dubs: true }, { audioOnly: true }).language, "en");
  const chosen = chooseFormats(parsed({ dubs: true })).audio;
  assert.equal(chosen.is_original, true);
  assert.equal(chosen.itag, 140);
});

test("no H.264 at all: the best there is, with sound", () => {
  assert.deepEqual(pick({ h264: false, muxed: false }), { video: 313, audio: 140, language: null, lines: 2160 });
});

test("a small H.264 file with sound in it beats no H.264", () => {
  assert.deepEqual(pick({ h264: false }), { video: 18, audio: null, language: null, lines: 360 });
});

test("old videos with one file only", () => {
  assert.deepEqual(pick({ dash: false }), { video: 18, audio: null, language: null, lines: 360 });
});

test("pictures enlarged by software are left alone", () => {
  assert.equal(pick({ top: 720, sr: true }).video, 136);
});

test("files that cannot be fetched whole are left alone", () => {
  assert.equal(pick({ otf: true }).video, 18);
});

test("sound only: AAC", () => {
  assert.deepEqual(pick({}, { audioOnly: true }), { video: null, audio: 140, language: null, lines: null });
});

test("an encode that broke off early is not the video", () => {
  const formats = parsed();
  formats.find((f) => f.itag === 137).approx_duration_ms = 9000;
  assert.equal(chooseFormats(formats, {}, 37).video.itag, 136);
});

test("protected videos: nothing to choose, and it can be said why", () => {
  assert.equal(pick({ drm: true }), null);
  assert.equal(allProtected(parsed({ drm: true })), true);
  assert.equal(allProtected(parsed()), false);
  assert.equal(allProtected([]), false);
});
