import assert from "node:assert/strict";
import test from "node:test";
import { codecsOf, isSoundOnly, sortSounds, sortVersions } from "../../src/offscreen/choose.js";

const v = (height, codecs, bandwidth = height * 1000, more = {}) => ({ width: Math.round((height * 16) / 9), height, codecs, bandwidth, ...more });
const best = (versions, quality) => sortVersions(versions, quality)[0];

test("codecs by their names in manifests", () => {
  assert.deepEqual(codecsOf("mp4a.40.5, avc3.640028"), { video: "avc", audio: "aac" });
  assert.deepEqual(codecsOf("vp09.00.40.08,opus"), { video: "vp9", audio: "opus" });
  assert.deepEqual(codecsOf("dvh1.05.06"), { video: "dolby", audio: null });
  assert.deepEqual(codecsOf(undefined), { video: null, audio: null });
});

test("H.264 with AAC before more lines and more bits in another codec", () => {
  const list = [v(2160, "av01.0.12M.08,mp4a.40.2"), v(1080, "hvc1.2.4.L120,mp4a.40.2"), v(720, "avc1.64001f,mp4a.40.2"), v(480, "avc1.64001f,mp4a.40.2")];
  assert.equal(best(list).height, 720);
  assert.equal(best([v(1080, "avc1.640028,ac-3"), v(1080, "avc1.640028,mp4a.40.2", 1)]).codecs, "avc1.640028,mp4a.40.2");
});

test("a version that does not name its codec comes right after H.264", () => {
  assert.equal(best([v(1080, null), v(1080, "vp09.00.40.08")]).codecs, null);
  assert.equal(best([v(1080, null), v(720, "avc1.64001f")]).height, 720);
});

test("lines the person asked for come before the codec", () => {
  const list = [v(2160, "av01.0.12M.08"), v(1080, "avc1.640028"), v(720, "avc1.64001f")];
  assert.equal(best(list, { maxLines: 2160 }).height, 2160);
  assert.equal(best(list, { maxLines: 1080 }).height, 1080);
  assert.equal(best(list, { maxLines: 800 }).height, 720);
  assert.equal(best(list, { maxLines: 144 }).height, 720, "nothing that small: the smallest");
  assert.equal(best([v(1088, "avc1.640028"), v(720, "avc1.64001f")], { maxLines: 1080 }).height, 1088);
});

test("lines are the shorter side", () => {
  const portrait = { width: 1080, height: 1920, codecs: "avc1.640028", bandwidth: 1 };
  assert.equal(best([portrait, v(720, "avc1.64001f")], { maxLines: 1080 }), portrait);
});

test("SDR before HDR", () => {
  assert.equal(best([v(1080, "hvc1.2", 9, { hdr: true }), v(1080, "hvc1.1", 5)]).hdr, undefined);
});

test("sound: the default, never the described one, the original, then the order", () => {
  const s = (name, more = {}) => ({ name, language: name.slice(0, 2), ...more });
  const first = (...list) => sortSounds(list)[0]?.name;
  assert.equal(first(s("en described", { described: true, standard: true }), s("fr"), s("de")), "fr");
  assert.equal(first(s("fr"), s("en", { standard: true })), "en");
  assert.equal(first(s("fr", { auto: true }), s("en (original)", { auto: true })), "en (original)");
  assert.equal(first(s("en described", { described: true })), "en described");
  assert.equal(first(), undefined);
  // Within the language, the codec that plays everywhere.
  assert.equal(first(s("en surround", { standard: true, codecs: "ec-3", bandwidth: 9 }), s("en stereo", { codecs: "mp4a.40.2", bandwidth: 1 }), s("fr", { codecs: "mp4a.40.2" })), "en stereo");
  // A later part goes on in the same language.
  assert.equal(sortSounds([s("fr", { standard: true }), s("en")], "en")[0].name, "en");
});

test("versions without a picture", () => {
  assert.ok(isSoundOnly({ codecs: "mp4a.40.2", width: null }));
  assert.ok(!isSoundOnly({ codecs: null, width: null }));
  assert.ok(!isSoundOnly({ codecs: "avc1.64001f,mp4a.40.2", width: null }));
});
