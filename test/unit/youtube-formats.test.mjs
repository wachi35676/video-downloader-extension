import assert from "node:assert/strict";
import { test } from "node:test";
import { allProtected, chooseFormats, lesser, linesOf } from "../../src/offscreen/youtube-formats.js";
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

test("stereo, as on YouTube's own page, not the surround sound with the higher bitrate", () => {
  assert.equal(pick({ surround: true }).audio, 140);
  assert.equal(pick({ surround: true }, { audioOnly: true }).audio, 140);
  assert.equal(chooseFormats(parsed({ surround: true }).filter((f) => f.itag === 137 || f.itag === 258)).audio.itag, 258, "if there is nothing else");
});

test("a wide film: 1080p is what YouTube calls 1080p", () => {
  const wide = parsed({ tall: false });
  for (const f of wide) if (f.height) f.height = Math.round(f.height * 0.744);
  assert.equal(chooseFormats(wide, { maxLines: 1080 }).video.itag, 137, "not 1440p, though that has 1072 lines");
  const all = withAddress(wide, 18);
  assert.equal(lesser(all, chooseFormats(all)), 360);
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

// Since 2026, as a rule: everything is in the list, but only 360p has an address.
const withAddress = (all, ...itags) => {
  for (const f of all) if (!itags.includes(f.itag)) f.signature_cipher = f.url = undefined;
  return all;
};

test("only the small file has an address: that one, and it says so", () => {
  const all = withAddress(parsed(), 18);
  const chosen = chooseFormats(all);
  assert.deepEqual([chosen.video.itag, chosen.audio], [18, null]);
  assert.equal(lesser(all, chosen), 360);
  assert.equal(lesser(all, chosen, { maxLines: 720 }), 360);
  assert.equal(lesser(all, chosen, { maxLines: 360 }), undefined, "no more was asked for");
});

test("the best H.264 is not a lesser version, though VP9 goes higher", () => {
  assert.equal(lesser(parsed(), chooseFormats(parsed())), undefined);
  assert.equal(lesser(parsed({ dash: false }), chooseFormats(parsed({ dash: false }))), undefined, "YouTube has no more");
});

test("sound only, and no file of its own for it: out of the small one", () => {
  const all = withAddress(parsed(), 18);
  const chosen = chooseFormats(all, { audioOnly: true });
  assert.deepEqual([chosen.video, chosen.audio.itag], [null, 18]);
  assert.equal(lesser(all, chosen, { audioOnly: true }), undefined);
  assert.equal(chooseFormats(withAddress(parsed()), { audioOnly: true }), null);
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
