import assert from "node:assert/strict";
import test from "node:test";
import { joinSegments, matchLists, silentFrame } from "../../src/offscreen/join.js";
import { FPS, FRAME, pictures, segment, sounds } from "./engine-media.mjs";

// Lists of segments as hls.js gives them, from [{ part, duration, video, audio }].
async function listOf(contents) {
  let start = 0;
  const list = [];
  for (const { part = 0, duration, ...media } of contents) {
    list.push({ url: "x", part, duration, start, map: null, key: null, bytes: await segment(media) });
    start += duration;
  }
  return list;
}

async function join(plan) {
  const out = { video: [], audio: [] };
  const released = [];
  const segments = { get: async (s) => ({ bytes: s.bytes, init: null }), release: (s) => released.push(s) };
  const writer = { add() {}, async start() {}, async write(kind, packet) { out[kind].push(packet); } };
  await joinSegments(plan, segments, writer, {});
  assert.equal(released.length, plan.picture?.length + (plan.sound?.length ?? 0) || released.length, "every segment is let go");
  return out;
}

const times = (packets) => packets.map((p) => p.timestamp);
const close = (a, b, message, within = 0.0011) => assert.ok(Math.abs(a - b) < within, `${message}: ${a} is not ${b}`);
function evenly(packets, step, message) {
  const t = times(packets);
  for (let i = 1; i < t.length; i++) close(t[i] - t[i - 1], step, `${message}, packet ${i}`);
}
const isSilence = (p) => p.data.length > 2;

test("sound of its own playlist keeps its distance to the picture", async () => {
  const picture = await listOf([0, 1, 2].map((i) => ({ duration: 2, video: pictures(100 + 2 * i, 2 * FPS) })));
  const sound = await listOf([0, 1, 2].map((i) => ({ duration: 2, audio: sounds(100.48 + 94 * i * FRAME, 94) })));
  const { video, audio } = await join({ picture, sound });
  assert.equal(video.length, 6 * FPS);
  close(video[0].timestamp, 0, "picture");
  close(audio[0].timestamp, 0.48, "sound");
  evenly(video, 1 / FPS, "picture");
  evenly(audio, FRAME, "sound");
});

test("sound that starts before the picture is cut, not shifted", async () => {
  const picture = await listOf([{ duration: 2, video: pictures(10, 2 * FPS) }]);
  const sound = await listOf([{ duration: 2, audio: sounds(9.5, 117) }]);
  const { audio } = await join({ picture, sound });
  assert.ok(audio[0].timestamp <= 0 && audio[0].timestamp > -FRAME, `${audio[0].timestamp}`);
});

test("behind a cut, picture and sound go on by the same amount", async () => {
  const picture = await listOf([
    { duration: 2, video: pictures(100, 2 * FPS) },
    { part: 1, duration: 2, video: pictures(7, 2 * FPS) },
  ]);
  const sound = await listOf([
    { duration: 2, audio: sounds(100, 94) },
    { part: 1, duration: 2, audio: sounds(7.2, 84, { mark: 1 }) },
  ]);
  const { video, audio } = await join({ picture, sound });
  close(video[2 * FPS].timestamp, 2, "the second part's picture");
  // Frames lie end to end, so sound may be three quarters of one off.
  close(audio.find((p) => p.data[0] === 1 && !isSilence(p)).timestamp, 2.2, "its sound", 0.75 * FRAME);
  evenly(audio, FRAME, "sound, with silence in the hole");
  assert.ok(audio.some(isSilence));
});

test("a clock that jumps without notice", async () => {
  const picture = await listOf([
    { duration: 2, video: pictures(100, 2 * FPS) },
    { duration: 2, video: pictures(5000, 2 * FPS) },
  ]);
  const { video } = await join({ picture, sound: null, together: true });
  evenly(video, 1 / FPS, "picture");
});

test("a hole in the playlist stays one", async () => {
  const picture = await listOf([{ duration: 2, video: pictures(100, 2 * FPS) }, { duration: 2, video: pictures(104, 2 * FPS) }]);
  picture[1].start = 4;
  const { video } = await join({ picture, sound: null, together: true });
  close(video[2 * FPS].timestamp, 4, "after the hole");
});

test("missing sound becomes silence, sound that comes twice goes", async () => {
  const picture = await listOf([{ duration: 4, video: pictures(0, 4 * FPS) }]);
  const audio = [...sounds(0, 40), ...sounds(38 * FRAME, 40), ...sounds(81 * FRAME, 40)];
  const sound = await listOf([
    { duration: 40 * FRAME, audio: audio.slice(0, 40) },
    { duration: 40 * FRAME, audio: audio.slice(40, 80) },
    { duration: 40 * FRAME, audio: audio.slice(80) },
  ]);
  const { audio: out } = await join({ picture, sound });
  assert.equal(out.length, 121);
  assert.equal(out.filter(isSilence).length, 3);
  evenly(out, FRAME, "sound");
});

test("pictures that the next segment shows again are written once", async () => {
  const picture = await listOf([{ duration: 2, video: pictures(0, 2 * FPS + 5) }, { duration: 2, video: pictures(2, 2 * FPS) }]);
  const { video } = await join({ picture, sound: null, together: true });
  assert.equal(video.length, 4 * FPS);
  evenly(video, 1 / FPS, "picture");
});

test("playlists whose clocks have nothing to do with each other", async () => {
  const picture = await listOf([0, 1].map((i) => ({ duration: 2, video: pictures(90_000 + 2 * i, 2 * FPS) })));
  const sound = await listOf([0, 1].map((i) => ({ duration: 2, audio: sounds(94 * i * FRAME, 94) })));
  const { audio } = await join({ picture, sound });
  close(audio[0].timestamp, 0, "sound");
  evenly(audio, FRAME, "sound");
});

test("which picture goes with which sound", () => {
  const list = (...parts) => parts.map(([part, start, duration]) => ({ part, start, duration }));
  const picture = list([0, 0, 4], [0, 4, 4], [1, 8, 4], [1, 12, 4]);
  assert.deepEqual(matchLists(list([0, 0, 2], [0, 2, 2], [0, 4, 4], [1, 8, 8]), picture).map((m) => m.index), [0, 0, 1, 2]);
  // Counted otherwise, but as many: in their order.
  assert.deepEqual(matchLists(list([5, 0, 8], [6, 8, 8]), picture).map((m) => m.index), [0, 2]);
  // An advert that the picture's list does not have.
  assert.deepEqual(matchLists(list([0, 0, 8], [7, 8, 5], [1, 13, 8]), picture).map((m) => m?.index ?? null), [0, null, 2]);
  // Lists that give no durations.
  assert.equal(matchLists(list([0, 0, 0]), list([0, 0, 0]))[0].time, null);
});

test("silence is only made for sound it fits", () => {
  const config = { codec: "mp4a.40.2", numberOfChannels: 2, sampleRate: 44100 };
  const frame = silentFrame({ codec: "aac", config }); // no description: with an ADTS header
  assert.equal(((frame[3] & 3) << 11) | (frame[4] << 3) | (frame[5] >> 5), frame.length);
  const length = (description) => silentFrame({ codec: "aac", config: { ...config, description: Uint8Array.from(description) } })?.length;
  assert.equal(length([0x12, 0x10]), 6, "LC, 44.1 kHz, stereo");
  assert.equal(length([0x11, 0x88]), 4, "LC, 48 kHz, mono");
  assert.equal(length([0xeb, 0x09, 0x88, 0x00]), 4, "HE-AAC v2: two channels made of one");
  assert.equal(length([0x17, 0x80, 0x5d, 0xc0, 0x10]), 6, "a rate written out");
  assert.equal(length([0x11, 0xb0]), undefined, "5.1");
  assert.equal(silentFrame({ codec: "aac", config: { ...config, numberOfChannels: 6 } }), null);
  assert.equal(silentFrame({ codec: "opus", config }), null);
});
