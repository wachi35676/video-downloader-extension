import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { BufferTarget } from "mediabunny";
import { Film, ProtectedError } from "../../src/offscreen/capture/film.js";
import { plan, write } from "../../src/offscreen/capture/join.js";
import { concat } from "../../src/offscreen/capture/cut.js";
import { differences, missing } from "../../src/offscreen/capture/compare.js";
import { isProtected } from "../../src/offscreen/capture/protected.js";
import { gaps, join, without } from "../../src/page/capture/ranges.js";
import { DIR, bytes, init, media, memoryStore, opus, packets, pictures, segment, transport } from "./capture-media.mjs";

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

// Opus begins 7 ms before it is heard, which the two containers say in different ways.
const fromZero = (frames) => frames.map(([at, hash]) => [at - frames[0][0], hash]);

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

test("a few frames of another quality are left out", async () => {
  const f = film();
  await f.append(V, concat([init(1), segment(1, 1)]));
  await f.append(V, init(0));
  // The better one begins two frames later (the UN's player).
  const offset = 2 / 30;
  for (let n = 1; n <= 6; n++) await f.append(V, segment(0, n), { offset });
  await f.append(A, init(3));
  for (let n = 1; n <= 6; n++) await f.append(A, segment(3, n));
  const { file, tracks } = await save(f, "sliver");
  assert.deepEqual(tracks[0].strange, []);
  assert.deepEqual(tracks[0].holes.map((hole) => hole.map((t) => Math.round(t * 1000))), [[0, 67]]);
  assert.deepEqual(missing(tracks, 12, 0.25), []);
  sameFrames(packets(file, "video"), packets(all(0), "video").map(([at, hash]) => [at + 67, hash]), "picture");
  sameFrames(packets(file, "audio"), packets(all(3), "audio"), "sound");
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

test("the page has everything outside a window of time thrown away", async () => {
  const cut = async (at) => {
    const f = film();
    await f.append(V, init(0));
    await f.append(A, init(3));
    // Piece 4 lies from 6 s to 8 s: its beginning comes from one window, its end from the next.
    for (const [n, window] of [...[1, 2, 3, 4].map((n) => [n, { to: at }]), ...[4, 5, 6].map((n) => [n, { from: at }])]) {
      await f.append(V, segment(0, n), window);
      await f.append(A, segment(3, n), window);
    }
    return f;
  };
  // Nothing is missing, and nothing is there twice; also where the cut is not at a key frame.
  for (const at of [7, 6.5]) {
    const { file, tracks } = await save(await cut(at), "window");
    for (const t of tracks) assert.deepEqual([t.holes, t.strange], [[], []]);
    sameFrames(packets(file, "video"), packets(all(0), "video"), "picture");
    sameFrames(packets(file, "audio"), packets(all(3), "audio"), "sound");
  }
});

test("the browser puts the pieces one behind the other (sequence mode)", async () => {
  const f = film();
  await f.append(V, init(0));
  await f.append(A, init(3));
  // Pieces 4, 5, 6 lie at 6 s to 12 s in their film; the browser moves them to
  // the front, and says by how much only when it has taken each of them in.
  for (const [n, offset] of [[4, -6], [5, -6], [6, -6]]) {
    for (const [id, track] of [[V, 0], [A, 3]]) {
      const bytes = segment(track, n);
      await f.append(id, bytes.slice(0, 3000), { offset: 0 });
      f.settle(id, 0);
      await f.append(id, bytes.slice(3000), { offset: 0 });
      f.settle(id, offset);
    }
  }
  const { file, seconds } = await save(f, "sequence");
  assert.ok(Math.abs(seconds - 6) < 0.05, `${seconds} s`);
  sameFrames(packets(file, "video"), packets(all(0), "video").slice(180).map(([t, h]) => [t - 6000, h]), "picture");
});

test("… and after a jump the player puts them down where its list says", async () => {
  const f = film();
  await f.append(V, init(0));
  await f.append(A, init(3));
  // It begins at 6 s, goes back to 0, then on behind what it has. The sound of a piece begins
  // some hundredths of a second before its picture, or after it; the list knows only 0, 2, 4 …
  const sound = packets(all(3), "audio");
  const count = (n) => {
    const file = path.join(DIR, `sound-${n}.mp4`);
    fs.writeFileSync(file, concat([init(3), segment(3, n)]));
    return packets(file, "audio").length;
  };
  const own = (n) => sound[Array.from({ length: n - 1 }, (_, i) => count(i + 1)).reduce((a, b) => a + b, 0)][0] / 1000;
  let moved = 0;
  for (const run of [[4, 5], [1, 2, 3], [6]]) {
    const offset = (run[0] - 1) * 2 - own(run[0]); // the run's first piece lies where the list says, the others follow it
    moved = Math.max(moved, Math.abs(offset));
    for (const n of run) {
      await f.append(V, segment(0, n));
      f.settle(V, 0);
      await f.append(A, segment(3, n));
      f.settle(A, offset);
    }
  }
  assert.ok(moved > 0.01, "nothing to set right");
  const { file } = await save(f, "jumps");
  sameFrames(packets(file, "video"), packets(all(0), "video"), "picture");
  sameFrames(packets(file, "audio"), sound, "sound");
});

test("a real break in the clock stays closed, as the browser had it", async () => {
  const f = film();
  await f.append(V, init(0));
  await f.append(A, init(3));
  for (let n = 1; n <= 6; n++) {
    await f.append(V, segment(0, n));
    // From the fourth piece on, the sound's own clock is 0.1 s ahead: nothing is there for that time.
    await f.append(A, segment(3, n), n > 3 ? { offset: -0.1, from: 5.95 } : {});
  }
  const { file } = await save(f, "break");
  const sound = packets(file, "audio").map(([at]) => at);
  const steps = sound.slice(1).map((at, i) => at - sound[i]);
  assert.ok(Math.max(...steps) < 45, `a gap of ${Math.max(...steps)} ms`);
});

test("pieces that do not say where decoding can begin", async () => {
  const f = film();
  await f.append(V, init(0));
  await f.append(A, init(3));
  // The flags of each picture (in tfhd and trun) are emptied: all of them now pass for key frames.
  const flagless = (bytes) => {
    const b = bytes.slice();
    const view = new DataView(b.buffer);
    const find = (name) => Buffer.from(b.buffer).indexOf(name) - 4;
    const tfhd = find("tfhd");
    const has = view.getUint32(tfhd + 8) & 0xffffff;
    assert.ok(has & 0x20, "default flags");
    let at = tfhd + 16;
    for (const [bit, size] of [[1, 8], [2, 4], [8, 4], [16, 4]]) if (has & bit) at += size;
    view.setUint32(at, 0);
    const trun = find("trun");
    const flags = view.getUint32(trun + 8) & 0xffffff;
    let row = trun + 16 + (flags & 1 ? 4 : 0);
    if (flags & 4) view.setUint32(row, 0), (row += 4);
    const step = [0x100, 0x200, 0x400, 0x800].reduce((n, bit) => n + (flags & bit ? 4 : 0), 0);
    const inRow = [0x100, 0x200].reduce((n, bit) => n + (flags & bit ? 4 : 0), 0);
    if (flags & 0x400) for (let i = 0; i < view.getUint32(trun + 12); i++) view.setUint32(row + i * step + inRow, 0);
    return b;
  };
  for (let n = 1; n <= 6; n++) {
    await f.append(V, flagless(segment(0, n)));
    await f.append(A, segment(3, n));
  }
  const keys = f.runs.filter((r) => r.type === "video").flatMap((r) => [...r.key]);
  assert.equal(keys.length, 360);
  assert.deepEqual(keys.flatMap((k, i) => (k ? [i % 30] : [])), Array(12).fill(0), "one each second");
});

test("what was laid out is compared with what the browser had", async () => {
  const f = film();
  await f.append(V, init(0));
  await f.append(A, init(3));
  for (let n = 1; n <= 6; n++) {
    await f.append(V, segment(0, n));
    await f.append(A, segment(3, n));
  }
  const tracks = plan(f, SOURCE);
  const says = (video, audio = [[0, 12]]) => differences(f, tracks, new Map([[V, video], [A, audio]]));
  assert.deepEqual(says([[0, 12]]), []);
  assert.deepEqual(says([[0.07, 11.9]]), [], "both ends are not that exact");
  assert.equal(says([[1, 13]]).length, 2, "all of it a second later: one too many at the front, one too few at the end");
  assert.equal(says([[0, 5], [6, 12]]).length, 1, "a second of ours that it never had");
  assert.deepEqual(missing(tracks, 12, 0.25), []);
  assert.deepEqual(missing(tracks, 14, 0.25).map((r) => r.map(Math.round)), [[12, 14]]);
});

test("stretches of time", () => {
  assert.deepEqual(join([[5, 6], [0, 1], [1.1, 2]], 0.2), [[0, 2], [5, 6]]);
  assert.deepEqual(without([[0, 10]], 3, 4), [[0, 3], [4, 10]]);
  assert.deepEqual(without([[0, 1], [2, 3]], 0.5, 2.5), [[0, 0.5], [2.5, 3]]);
  const picture = [[0, 10]];
  assert.deepEqual(gaps([picture, [[0, 4], [6, 9.8]]], 10, 0.25), [[4, 6]]);
  assert.deepEqual(gaps([[[2, 7]]], 10, 0.25), [[0, 2], [7, 10]]);
  assert.deepEqual(gaps([[[0, 7]]], 10, 0.25, true), [], "the player said that there is no more");
  assert.deepEqual(gaps([[]], 10, 0.25, true), [[0, 10]], "nothing at all is not the end");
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
  sameFrames(fromZero(packets(file, "audio")), fromZero(packets(path.join(DIR, "a.webm"), "audio")), "sound");
});

test("WebM: the last frame of every piece is there, too", async () => {
  const f = film();
  f.buffer(A, 'audio/webm; codecs="opus"', 1);
  for (const piece of opus()) await f.append(A, piece);
  const { file } = await save(f, "opus");
  sameFrames(fromZero(packets(file, "audio")), fromZero(packets(path.join(DIR, "opus.webm"), "audio")), "sound");
});

test("MPEG-TS, whole segments and parts of them", async () => {
  const segments = transport();
  for (const parts of [1, 7]) {
    const f = film();
    f.buffer(V, 'video/mp2t; codecs="avc1.64001e,mp4a.40.2"', 1);
    for (const bytes of segments) {
      const size = Math.ceil(bytes.length / 188 / parts) * 188;
      for (let at = 0; at < bytes.length; at += size) await f.append(V, bytes.slice(at, at + size), { offset: -1.4 - 2 / 30 });
    }
    assert.deepEqual(f.troubles, []);
    const { file, tracks, seconds } = await save(f, `transport-${parts}`);
    assert.ok(Math.abs(seconds - 12) < 0.05, `${seconds} s`);
    for (const t of tracks) assert.deepEqual([t.holes, t.strange], [[], []]);
    // The same pictures (their data has other separators), the very same sound.
    const [is, was] = [pictures(file), pictures(all(0))];
    assert.equal(is.complaints, "");
    assert.deepEqual(is.frames, was.frames);
    const times = (frames) => frames.map(([at]) => [at, null]);
    sameFrames(times(packets(file, "video")), times(packets(all(0), "video")), "picture");
    sameFrames(packets(file, "audio"), packets(all(3), "audio"), "sound");
  }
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
