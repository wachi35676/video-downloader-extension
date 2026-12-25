import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { BufferTarget } from "mediabunny";
import { Film, ProtectedError } from "../../src/offscreen/capture/film.js";
import { plan, write } from "../../src/offscreen/capture/join.js";
import { concat } from "../../src/offscreen/capture/cut.js";
import { isProtected } from "../../src/offscreen/capture/protected.js";
import { DIR, bytes, init, media, memoryStore, packets, pictures, segment } from "./capture-media.mjs";

media();
const SOURCE = new Set([1]);
const [V, A] = [1, 2]; // buffer numbers

function film() {
  const f = new Film(memoryStore());
  f.buffer(V, 'video/mp4; codecs="avc1.64001e"', 1);
  f.buffer(A, 'audio/mp4; codecs="mp4a.40.2"', 1);
  return f;
}

async function save(f, name) {
  const tracks = plan(f, SOURCE);
  const target = new BufferTarget();
  const { seconds } = await write(f, tracks, target);
  const file = path.join(DIR, `out-${name}.mp4`);
  fs.writeFileSync(file, Buffer.from(target.buffer));
  return { tracks, seconds, file };
}

const all = (track) => {
  const file = path.join(DIR, `whole-${track}.mp4`);
  if (!fs.existsSync(file)) fs.writeFileSync(file, concat([init(track), ...[1, 2, 3, 4, 5, 6].map((n) => segment(track, n))]));
  return file;
};
// Times may differ by the millisecond the container rounds to.
function sameFrames(actual, expected, note) {
  const off = expected.findIndex(([, hash], i) => actual[i]?.[1] !== hash);
  assert.ok(off < 0 && actual.length === expected.length, `${note}: ${actual.length} frames, not ${expected.length}; first difference at ${off}: ${actual.slice(off, off + 3).join(" | ")} instead of ${expected.slice(off, off + 3).join(" | ")}`);
  const late = expected.findIndex(([at], i) => Math.abs(actual[i][0] - at) > 1);
  assert.ok(late < 0, `${note}: frame ${late} at ${actual[late]?.[0]} ms, not ${expected[late]?.[0]}`);
}

test("one quality, in order", async () => {
  const f = film();
  await f.append(V, init(0));
  await f.append(A, init(3));
  for (let n = 1; n <= 6; n++) {
    await f.append(V, segment(0, n));
    await f.append(A, segment(3, n));
  }
  const { tracks, file, seconds } = await save(f, "plain");
  assert.ok(Math.abs(seconds - 12) < 0.05, `${seconds} s`);
  for (const t of tracks) assert.deepEqual([t.holes, t.strange], [[], []]);
  sameFrames(packets(file, "video"), packets(all(0), "video"), "picture");
  sameFrames(packets(file, "audio"), packets(all(3), "audio"), "sound");
});

test("lumps of any size, whole segments and thirds of boxes", async () => {
  const f = film();
  const stream = concat([init(0), ...[1, 2, 3, 4, 5, 6].map((n) => segment(0, n))]);
  for (let at = 0, size = 1; at < stream.length; at += size, size = (size * 7919) % 60_013) await f.append(V, stream.slice(at, at + size));
  await f.append(A, concat([init(3), ...[1, 2, 3, 4, 5, 6].map((n) => segment(3, n))]));
  const { file } = await save(f, "lumps");
  sameFrames(packets(file, "video"), packets(all(0), "video"), "picture");
  sameFrames(packets(file, "audio"), packets(all(3), "audio"), "sound");
});

test("any order, some twice, one begun and dropped", async () => {
  const f = film();
  await f.append(V, init(0));
  await f.append(A, init(3));
  for (const n of [4, 5, 1, 2]) await f.append(V, segment(0, n));
  await f.append(V, segment(0, 3).slice(0, 5000));
  f.reset(V);
  for (const n of [2, 3, 4, 6]) await f.append(V, segment(0, n));
  for (const n of [6, 5, 4, 3, 3, 2, 1]) await f.append(A, segment(3, n));
  const { file, tracks } = await save(f, "order");
  for (const t of tracks) assert.deepEqual(t.holes, []);
  sameFrames(packets(file, "video"), packets(all(0), "video"), "picture");
  sameFrames(packets(file, "audio"), packets(all(3), "audio"), "sound");
});

test("a hole is reported, not hidden", async () => {
  const f = film();
  await f.append(V, init(0));
  await f.append(A, init(3));
  for (const n of [1, 2, 4, 5, 6]) await f.append(V, segment(0, n));
  for (let n = 1; n <= 6; n++) await f.append(A, segment(3, n));
  const [video, audio] = plan(f, SOURCE);
  assert.deepEqual(video.holes.map((h) => h.map(Math.round)), [[4, 6]]);
  assert.deepEqual(audio.holes, []);
});

test("begins in a poor quality, which is then replaced", async () => {
  const f = film();
  await f.append(V, concat([init(2), segment(2, 1)]));
  await f.append(V, concat([init(1), segment(1, 2)]));
  await f.append(V, init(0));
  for (const n of [3, 4, 5, 6]) await f.append(V, segment(0, n));
  await f.append(A, init(3));
  for (let n = 1; n <= 6; n++) await f.append(A, segment(3, n));
  const [video] = plan(f, SOURCE);
  assert.equal(video.quality.width, 640);
  assert.deepEqual(video.strange.map((h) => h.map(Math.round)), [[0, 4]]);
  assert.deepEqual(video.holes, []);
  await f.append(V, segment(0, 1));
  await f.append(V, segment(0, 2));
  const { file, tracks } = await save(f, "replaced");
  assert.deepEqual(tracks[0].strange, []);
  sameFrames(packets(file, "video"), packets(all(0), "video"), "picture");
});

test("two qualities in one file: every picture is decoded with its own parameters", async () => {
  // Beginning, middle and end from different ones, so that the decoder has to go there and back.
  const from = [2, 0, 0, 1, 0, 2];
  const f = film();
  let last = null;
  for (let n = 1; n <= 6; n++) {
    const quality = from[n - 1];
    if (quality !== last) await f.append(V, init(quality));
    last = quality;
    await f.append(V, segment(quality, n));
  }
  await f.append(A, init(3));
  for (let n = 1; n <= 6; n++) await f.append(A, segment(3, n));
  const { file, tracks } = await save(f, "mixed");
  assert.equal(tracks[0].quality.width, 640);
  const is = pictures(file);
  assert.equal(is.complaints, "");
  const whole = [0, 1, 2].map((q) => pictures(all(q)).frames);
  const should = from.flatMap((quality, i) => whole[quality].slice(i * 60, i * 60 + 60));
  assert.equal(is.frames.length, 360);
  const off = should.findIndex((picture, i) => String(picture) !== String(is.frames[i]));
  assert.ok(off < 0, `picture ${off} differs: ${is.frames[off]} instead of ${should[off]}`);
});

test("the page shifts its pieces in time", async () => {
  const f = film();
  await f.append(V, init(0));
  await f.append(A, init(3));
  // Pieces 4 to 6 first, moved to the front, then 1 to 3 behind them.
  for (const [n, offset] of [[4, -6], [5, -6], [6, -6], [1, 6], [2, 6], [3, 6]]) {
    await f.append(V, segment(0, n), { offset });
    await f.append(A, segment(3, n), { offset });
  }
  const { file, tracks, seconds } = await save(f, "moved");
  assert.ok(Math.abs(seconds - 12) < 0.05, `${seconds} s`);
  for (const t of tracks) assert.deepEqual(t.holes, []);
  const expected = packets(all(0), "video");
  sameFrames(packets(file, "video"), [...expected.slice(180).map(([t, h]) => [t - 6000, h]), ...expected.slice(0, 180).map(([t, h]) => [t + 6000, h])], "picture");
});

test("WebM: VP9 and Opus", async () => {
  const f = new Film(memoryStore());
  f.buffer(V, 'video/webm; codecs="vp9"', 1);
  f.buffer(A, 'audio/webm; codecs="opus"', 1);
  for (const [id, name] of [[V, "v.webm"], [A, "a.webm"]]) {
    const stream = bytes(name);
    for (let at = 0, size = 11; at < stream.length; at += size, size = (size * 7919) % 30_011) await f.append(id, stream.slice(at, at + size));
  }
  const { file, tracks, seconds } = await save(f, "webm");
  assert.ok(Math.abs(seconds - 12) < 0.1, `${seconds} s`);
  assert.deepEqual(tracks.map((t) => t.quality.codec), ["vp9", "opus"]);
  sameFrames(packets(file, "video"), packets(path.join(DIR, "v.webm"), "video"), "picture");
});

test("protected video is refused at its first bytes", async () => {
  const f = film();
  const marked = Buffer.from(init(0));
  marked.write("encv", marked.indexOf("avc1", marked.indexOf("stsd")), "latin1");
  await assert.rejects(f.append(V, new Uint8Array(marked)), ProtectedError);
  assert.equal(f.pieces.length, 0);
});

test("only a mark in the right place says protected", () => {
  // The letters alone say nothing: here they are the name of a track.
  const named = Buffer.from(init(0));
  named.write("encv enca pssh", named.indexOf("VideoHandler"), "latin1");
  assert.equal(isProtected(new Uint8Array(named)), false);
  // A box of a DRM system beside the tracks.
  const moov = Buffer.from(init(0));
  const at = moov.indexOf("moov") - 4;
  const pssh = Buffer.concat([Buffer.from([0, 0, 0, 32]), Buffer.from("pssh"), Buffer.alloc(24)]);
  const bigger = Buffer.concat([moov, pssh]);
  bigger.writeUInt32BE(moov.readUInt32BE(at) + 32, at);
  assert.equal(isProtected(new Uint8Array(bigger)), true);
  // WebM: Segment > Tracks > TrackEntry > ContentEncodings > ContentEncoding > ContentEncryption, each with a one-byte length.
  const nest = (...ids) => ids.reduceRight((inner, id) => [...id, 0x80 | inner.length, ...inner], [0x00]);
  const tracks = nest([0x16, 0x54, 0xae, 0x6b], [0xae], [0x6d, 0x80], [0x62, 0x40], [0x50, 0x35]);
  const head = [0x1a, 0x45, 0xdf, 0xa3, 0x80, 0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
  assert.equal(isProtected(Uint8Array.from([...head, ...tracks])), true);
  // The same two bytes inside the name of the track.
  assert.equal(isProtected(Uint8Array.from([...head, 0x16, 0x54, 0xae, 0x6b, 0x88, 0xae, 0x86, 0x53, 0x6e, 0x83, 0x50, 0x35, 0x80])), false);
});
