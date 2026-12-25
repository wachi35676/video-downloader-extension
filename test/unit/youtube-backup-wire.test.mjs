import assert from "node:assert/strict";
import test from "node:test";
import * as P from "googlevideo/protos";
import { keep, requestFor, wholeRequest } from "../../extension/youtube-requests.js";
import { choose, tagsOf } from "../../src/offscreen/youtube-backup/formats.js";
import { readRequest, writeRequest } from "../../src/offscreen/youtube-backup/request.js";
import { Parts, readNumber } from "../../src/offscreen/youtube-backup/ump.js";
import { bytes, concat, int, numbers, read } from "../../src/offscreen/youtube-backup/wire.js";
import { NotThisWay } from "../../src/offscreen/youtube-status.js";
import { clip } from "../fixtures/youtube-backup/clips.mjs";
import { addressOf, playerRequest, tokensOf } from "../fixtures/youtube-backup/sabr-server.mjs";
import { part, umpNumber } from "../fixtures/youtube-backup/wire.mjs";

const same = (a, b, message) => assert.ok(Buffer.from(a).equals(Buffer.from(b)), message);

// --- Bytes ------------------------------------------------------------------------------

test("UMP's numbers, in one to five bytes, as somebody else writes them", () => {
  for (const n of [0, 1, 127, 128, 129, 16383, 16384, 32769, 2 ** 21 - 1, 2 ** 21, 2 ** 28 - 1, 2 ** 28, 2 ** 32 - 1]) {
    const written = umpNumber(n);
    assert.deepEqual(readNumber(written), { value: n, end: written.length }, `${n}`);
    for (let i = 0; i < written.length; i++) assert.equal(readNumber(written.subarray(0, i)), null, `${n}, ${i} bytes of it`);
  }
});

test("a reply comes out the same wherever the network cuts it", () => {
  const sizes = [0, 1, 127, 128, 5000, 40_000];
  const all = sizes.map((size, i) => ({ type: [20, 21, 200, 20000][i % 4], data: Buffer.alloc(size, i + 1) }));
  const stream = Buffer.concat(all.flatMap(({ type, data }) => part(type, data)));
  for (const every of [1, 2, 3, 7, 129, 4096, stream.length]) {
    const parts = new Parts();
    const got = [];
    for (let at = 0; at < stream.length; at += every) got.push(...parts.add(new Uint8Array(stream.subarray(at, at + every))));
    assert.deepEqual(got.map((p) => [p.type, p.data.length]), all.map((p) => [p.type, p.data.length]), `cut every ${every} bytes`);
    got.forEach((p, i) => same(p.data, all[i].data));
    assert.equal(parts.rest, 0);
  }
  const broken = new Parts();
  assert.equal([...broken.add(new Uint8Array(stream.subarray(0, -1)))].length, all.length - 1);
  assert.ok(broken.rest > 0, "and a part that is not whole is told");
});

test("protobuf: written here, read by somebody else, and back", () => {
  const id = { itag: 137, lastModified: "1797752993105539", xtags: "CggKA2RyYxIBMQ" };
  const message = concat([int(1, id.itag), [int(2, id.lastModified), null, false], bytes(3, id.xtags)]);
  assert.deepEqual({ ...P.FormatId.decode(message) }, id);
  assert.deepEqual(read(message)[2], BigInt(id.lastModified));
  assert.deepEqual(numbers(concat([int(4, 300), bytes(4, concat([Uint8Array.of(5, 0x80, 0x02)])), int(3, 9)]), 4), [300, 5, 256], "packed or not");
  same(int(1, -1n), Uint8Array.of(8, ...Array(9).fill(255), 1), "a negative number");
  assert.throws(() => read(message.subarray(0, -1)), RangeError);
});

// --- Requests ---------------------------------------------------------------------------

test("a request has what is the page's, and nothing of the player's own playback", () => {
  const video = clip("short");
  const { body } = playerRequest(video);
  const page = readRequest(body);
  same(page.config, video.config);
  same(page.token, tokensOf(video).real);
  const [video_, audio] = choose(video.formats, {}, 12.5);
  const tracks = [{ ...video_, started: true, next: 3, haveMs: 4000 }, { ...audio, started: false, next: 1, haveMs: 0 }];
  const cookie = Uint8Array.of(9, 9, 200, 1);
  const written = P.VideoPlaybackAbrRequest.decode(writeRequest(page, { playerMs: 0, tracks, cookie, contexts: [[5, Uint8Array.of(1, 2)]], unsent: [7] }));
  const { bufferedRanges: [range], selectedFormatIds, streamerContext: context } = written;
  assert.deepEqual([range.formatId.itag, range.startSegmentIndex, range.endSegmentIndex, range.durationMs], [video_.id.itag, 1, 2, "4000"]);
  assert.deepEqual(selectedFormatIds.map((f) => f.itag), [video_.id.itag]);
  assert.deepEqual([written.preferredVideoFormatIds, written.preferredAudioFormatIds].map((ids) => ids.map((f) => f.itag)), [[video_.id.itag], [140]]);
  assert.deepEqual([context.sabrContexts[0].type, context.unsentSabrContexts, context.clientInfo.clientName], [5, [7], 1]);
  // The library would lose some of these bytes.
  same(read(read(writeRequest(page, { playerMs: 0, tracks, cookie, contexts: [], unsent: [] }))[19])[1], read(read(body)[19])[1], "who is asking");
  same(read(read(writeRequest(page, { playerMs: 0, tracks, cookie, contexts: [], unsent: [] }))[19])[3], cookie);
  for (const not of ["", "nothing like it", "\x0a\x00"]) assert.equal(readRequest(new TextEncoder().encode(not)), null);
});

test("sound only: said so, and no picture named", () => {
  const video = clip("dubbed");
  const tracks = choose(video.formats, { audioOnly: true }, 12).map((f) => ({ ...f, next: 1 }));
  const written = P.VideoPlaybackAbrRequest.decode(writeRequest(readRequest(playerRequest(video).body), { playerMs: 0, tracks, contexts: [], unsent: [] }));
  assert.deepEqual([written.clientAbrState.enabledTrackTypesBitfield, written.clientAbrState.audioTrackId, written.preferredVideoFormatIds.length], [1, "en.4", 0]);
  assert.deepEqual(tagsOf(written.preferredAudioFormatIds[0].xtags), { acont: "original", lang: "en" });
});

test("the sound is the original one, neither compressed nor boosted, whatever the language of the page", () => {
  const { formats } = clip("dubbed");
  const renamed = formats.map((f) => (f.audioTrack ? { ...f, audioTrack: { ...f.audioTrack, displayName: "انگریزی" } } : f));
  for (const list of [formats, renamed, renamed.toReversed()]) assert.equal(choose(list, {}, 12)[1].id.xtags, formats.find((f) => f.hz === 300).xtags);
  assert.equal(choose(clip("short").formats, {}, 12.5)[1].id.xtags, "");
});

test("as the page's player names things: stereo before surround sound, and a wide film's lines", () => {
  const file = (itag, more) => ({ itag, lastModified: "1", contentLength: "1000000", approxDurationMs: "60000", ...more });
  const list = [
    file(299, { mimeType: 'video/mp4; codecs="avc1.64002A"', width: 1920, height: 804, qualityLabel: "1080p60", fps: 60, bitrate: 6_000_000 }),
    file(136, { mimeType: 'video/mp4; codecs="avc1.4D401F"', width: 1280, height: 536, qualityLabel: "720p", fps: 30, bitrate: 2_000_000 }),
    file(140, { mimeType: 'audio/mp4; codecs="mp4a.40.2"', audioChannels: 2, bitrate: 130_992 }),
    file(258, { mimeType: 'audio/mp4; codecs="mp4a.40.2"', audioChannels: 6, bitrate: 389_665 }),
  ];
  const itags = (quality) => choose(list, quality, 60).map((f) => f.id.itag);
  assert.deepEqual(itags({}), [299, 140]);
  assert.deepEqual(itags({ maxLines: 720 }), [136, 140]);
  assert.deepEqual(itags({ audioOnly: true }), [140]);
});

test("no H.264: not for a click, which wants a file that plays everywhere", () => {
  const list = clip("short").formats.map((f) => ({ ...f, mimeType: f.mimeType.replace(/avc1\.\w+/, "av01.0.08M.08") }));
  assert.throws(() => choose(list, {}, 12), NotThisWay);
  assert.equal(choose(list, { maxLines: 1080 }, 12)[0].kind, "video", "asked for in the popup");
});

test("nothing to choose from: said why", () => {
  const { formats } = clip("short");
  assert.throws(() => choose(formats.map((f) => ({ ...f, drmFamilies: ["WIDEVINE"] })), {}, 12), { key: "errDrm" });
  assert.throws(() => choose([], {}, 12), NotThisWay);
  assert.throws(() => choose(formats.filter((f) => f.width), { audioOnly: true }, 12), NotThisWay);
});

// --- What the worker keeps --------------------------------------------------------------

const requestOf = (video, options) => {
  const { url, body } = playerRequest(video, options);
  return wholeRequest(url, body);
};
const namesOf = (video, options) => ({ playback: new URL(addressOf(video, options)).searchParams.get("id") });

test("the player's requests are kept whole, the newest of each video", () => {
  const [short, long] = [clip("short"), clip("long")];
  const first = requestOf(short, { real: false, warm: false });
  assert.deepEqual([first.real, first.playback], [false, namesOf(short).playback]);
  let list = [first, requestOf(long)].reduce(keep, []);
  assert.equal(requestFor(list, namesOf(short)).body, first.body);
  same(Buffer.from(first.body, "base64"), playerRequest(short, { real: false, warm: false }).body);
  const real = requestOf(short);
  list = keep(list, real);
  assert.deepEqual([list.length, requestFor(list, namesOf(short)).real], [2, true]);
  // The player starts over with its stand-in now and then.
  list = keep(list, requestOf(short, { real: false }));
  assert.equal(requestFor(list, namesOf(short)).body, real.body);
  assert.equal(requestFor(list, { playback: "another" }), null);
  assert.equal(requestFor(undefined, namesOf(short)), null);
});

test("a video is known by its files, too, and an address that has expired is no good", () => {
  const short = clip("short");
  const names = { playback: "from another load of the page", files: short.formats.map((f) => `${f.itag}:${f.lastModified}`) };
  assert.ok(requestFor([requestOf(short)], names));
  assert.equal(requestFor([requestOf(short, { expiresIn: -5 })], names), null);
});

test("a long evening: what is kept stays small, and other requests are left alone", () => {
  let list = [];
  for (let i = 0; i < 40; i++) list = keep(list, { ...requestOf(clip("short")), playback: `o-${i}` });
  assert.equal(list.length, 16);
  assert.ok(JSON.stringify(list).length < 100_000, `${JSON.stringify(list).length} bytes`);
  const { url, body } = playerRequest(clip("short"));
  assert.equal(wholeRequest(url.replace("sabr=1", "sabr=0"), body), null);
  assert.equal(wholeRequest(url, undefined), null);
  assert.equal(wholeRequest(url, new Uint8Array(100_000)), null);
  assert.equal(wholeRequest(url, new Uint8Array([255, 255])).real, false, "not protobuf: kept, but without a promise");
});
