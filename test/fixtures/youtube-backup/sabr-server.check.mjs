// Proves the stand-in media server right without the extension's own client:
//
//   node test/fixtures/youtube-backup/sabr-server.check.mjs [part of a check's name] [--words]
//
// `--words`: also what the server said about each broken rule.
//
// (a) googlevideo's own SabrStream downloads from it, and gets the files;
// (b) a small client written from the rules survives all the server can do to
//     it, without breaking one; where nobody could go on, it stops for the
//     right reason;
// (c) every rule is broken, in each way there is, and only that is noticed.

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { SabrStream } from "googlevideo/sabr-stream";
import { buildSabrFormat, u8ToBase64 } from "googlevideo/utils";
import { clip, segmentsOf } from "./clips.mjs";
import { download, idOf, message, pairsOf } from "./plain-client.mjs";
import { addressOf, playerRequest, RULES, sabr, serveSabr, tokensOf } from "./sabr-server.mjs";

const words = process.argv.includes("--words");
const only = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "";
let failed = 0;
let done = 0;
/** `run` throws when something is wrong, and may return a remark. */
async function check(name, run) {
  if (!name.includes(only)) return;
  const start = performance.now();
  try {
    const remark = await run();
    done++;
    console.log(`  ok  ${name}${remark ? `: ${remark}` : ""} (${Math.round(performance.now() - start)} ms)`);
  } catch (error) {
    failed++;
    console.log(`  FAILED  ${name}: ${error.stack}`);
  }
}

/** The tracks of a clip that can be served: its picture, and the sound track with that name or the first one. */
function tracksOf({ formats }, sound = null) {
  const served = (kind) => formats.filter((f) => f.file && f.mimeType.startsWith(kind));
  return { video: served("video")[0], audio: served("audio").find((f) => !sound?.name || (f.audioTrack.displayName === sound.name && (f.isDrc ?? false) === (sound.drc ?? false))) };
}
/** Puts something into a request's address. */
const to = (ask, name, value) => ask.url.searchParams.set(name, value);
function assertFile(bytes, format, what) {
  const file = fs.readFileSync(format.file);
  assert.ok(file.equals(Buffer.from(bytes)), `${what}: ${bytes.length} bytes, not the ${file.length} of the file`);
}

// --- (a) The library ----------------------------------------------------------------------------

async function read(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function library(name, { soundOnly = false } = {}) {
  const video = clip(name);
  const server = await serveSabr({ lenient: true });
  const formats = video.formats.map(buildSabrFormat);
  const id = ({ itag }) => formats.find((f) => f.itag === itag);
  const stream = new SabrStream({
    // Its reader loses bytes when a piece from the network ends inside a part's type or size: here a reply is one piece.
    fetch: async (address, init) => {
      const response = await server.fetch(address, init);
      return new Response(await response.arrayBuffer(), { status: response.status, headers: response.headers });
    },
    ...{ serverAbrStreamingUrl: addressOf(video), videoPlaybackUstreamerConfig: u8ToBase64(video.config), poToken: u8ToBase64(tokensOf(video).real) },
    ...{ clientInfo: { clientName: 1, clientVersion: "2.20261218.01.00" }, durationMs: video.seconds * 1000, formats },
  });
  try {
    const files = tracksOf(video);
    const { videoStream, audioStream } = await stream.start({ videoFormat: id(files.video), audioFormat: id(files.audio), enabledTrackTypes: soundOnly ? 1 : 0, maxRetries: 2, stallDetectionMs: 3000 });
    const [picture, sound] = await Promise.all([read(videoStream), read(audioStream)]);
    if (soundOnly) assert.equal(picture.length, 0);
    else assertFile(picture, files.video, "picture");
    assertFile(sound, files.audio, "sound");
    const broke = Object.keys(RULES).filter((rule) => server.log.some((entry) => entry.broke.includes(rule)));
    return `the bytes are the files' after ${server.log.length} requests; it broke ${broke.join(", ") || "no rule"}${broke.map((rule) => `\n        ${server.problems.find((p) => p.includes(` ${rule}: `))}`).join("")}`;
  } finally {
    await server.close();
  }
}

console.log("(a) googlevideo's own SabrStream (the server only takes notes)");
for (const name of ["short", "long"]) await check(name, () => library(name));
await check("short, the sound alone", () => library("short", { soundOnly: true }));

// --- (b) What a client has to survive --------------------------------------------------------------

/**
 * One download by the small client from a server with these options. `at`: may
 * change the server before the n-th request; `stops`: why it has to give up;
 * `sound`: which track, and without the picture; `seen(server, result)`: proof
 * that the server did what the check is about.
 */
async function survives({ name = "short", options = {}, client = {}, at = null, page = {}, stops = null, sound = null, seen = () => {} }) {
  const video = clip(name);
  const server = await serveSabr({ seconds: 4, ...options });
  const files = tracksOf(video, sound);
  try {
    let result = null;
    let error = null;
    try {
      const meddle = at && ((ask, n) => at(server, n, ask));
      result = await download({ fetch: server.fetch, page: playerRequest(video, page), videoId: video.videoId, video: sound ? null : files.video, audio: files.audio, meddle, ...client });
    } catch (e) {
      error = e;
    }
    const story = `\n${server.problems.join("\n")}\n${server.story()}`;
    assert.deepEqual(server.problems, [], story);
    if (stops) assert.equal(error?.message, `gave up: ${stops}`, story);
    else {
      assert.ok(!error, `${error?.stack}${story}`);
      if (!sound) assertFile(result.video, files.video, "picture");
      assertFile(result.audio, files.audio, "sound");
    }
    const remark = seen(server, result) ?? "";
    return `${server.log.length} requests${remark && `, ${remark}`}`;
  } catch (e) {
    if (!e.message.includes("#1 ")) e.message += `\n${server.story()}`;
    throw e;
  } finally {
    await server.close();
  }
}
const prove = (condition, what) => assert.ok(condition, `the server did not do it: ${what}`);
/** MB/s from the first request to the last reply's end. */
const speedOf = ({ log }) => log.reduce((sum, e) => sum + e.bytes, 0) / 1000 / (log.at(-1).at + log.at(-1).took - log[0].at);
const ended = (n, how) => (server) => prove(server.log[n - 1]?.ended === how, `request ${n} ended "${server.log[n - 1]?.ended}", not "${how}"`);
const parts = (n, ...types) => (server) => prove(types.every((type) => server.log[n - 1]?.parts.includes(type)), `reply ${n} has no part ${types}`);
const again = (name) => (visit) => () => playerRequest(clip(name), { visit });
const renew = again("short")(2);

const asked = [];
const SURVIVE = {
  "a minute and a half, the sound ending early": { name: "long", options: { seconds: 15 } },
  "eleven minutes": { name: "hour", options: { seconds: 60 } },
  "a second at a time": { options: { seconds: 1 } },
  "everything in one reply": { options: { seconds: 100 }, seen: (server) => prove(server.log.length === 1, "one reply") },
  "sound alone": { sound: {}, seen: (server) => prove(server.log.every((e) => !e.segments.some((s) => s.startsWith("134"))), "no picture") },
  "sound alone, the original": { name: "dubbed", sound: { name: "English original" } },
  "sound alone, the dub": { name: "dubbed", sound: { name: "Urdu" } },
  "sound alone, descriptive": { name: "dubbed", sound: { name: "English descriptive" } },
  "sound alone, with a compressed range": { name: "dubbed", sound: { name: "English original", drc: true } },

  // It counts from 1, and sets the switches for compressed and boosted sound (1.46, 1.76) whatever the track.
  "asking the way yt-dlp does": {
    at: (server, n, ask) => (to(ask, "rn", n), Object.assign(ask, { drc: 1, more: { 1: [[76, 1]] } })),
    seen: (server) => prove(server.log[0].rn === 1 && server.log.every(({ request: { clientAbrState: state } }) => state.drcEnabled && state.enableVoiceBoost), "the switches"),
  },
  "a host that fails, and the other one its address names": {
    // The way yt-dlp puts it together: rr{fvip}---{the second one in mn}, and fallback_count.
    options: { fail: { on: [2, 3], status: 500 } },
    at: (server, n, ask) => n > 3 && ((ask.url.hostname = "rr3---sn-other.googlevideo.com"), to(ask, "fallback_count", 1)),
    seen: (server) => prove(server.log[3].address.host === "rr3---sn-other.googlevideo.com" && server.log[3].session === 1, "another host"),
  },

  "a wait after every reply": { options: { backoff: 60 }, seen: (server) => prove(server.log[3].at - server.log[0].at > 170, "three waits") },
  "an advert first": { options: { adWait: 120 }, seen: (server) => (parts(1, 35, 57, 58)(server), prove(!server.log[0].segments.length && server.log.slice(1).every((e) => e.request.streamerContext.sabrContexts[0].type === 5), "its context comes back")) },
  "an advert in two replies": { options: { adWait: { ms: 40, replies: 2 } }, seen: (server) => prove(!server.log[1].segments.length && server.log[2].segments.length, "two replies without media") },
  "contexts started, stopped and thrown away": {
    options: { context: { on: 1, sendByDefault: false } },
    at: (server, n) => (server.contextPolicy = { 2: { start: [7] }, 3: { stop: [7] }, 4: { start: [7], discard: [7] } }[n] ?? null),
    seen: (server) => assert.deepEqual(server.log.slice(0, 5).map((e) => e.request.streamerContext.sabrContexts.length), [0, 0, 1, 0, 0].slice(0, server.log.length)),
  },
  "a context that must not be replaced": {
    options: { context: true },
    at: (server, n) => (server.context = { value: `number ${n}`, writePolicy: 2 }),
    seen: (server) => prove(server.log.slice(1).every((e) => Buffer.from(e.request.streamerContext.sabrContexts[0].value).toString() === "number 1"), "the first value"),
  },
  "a context that is replaced each time": { options: { context: true }, at: (server, n) => (server.context = { value: `number ${n}` }), seen: (server) => prove(Buffer.from(server.log[2].request.streamerContext.sabrContexts[0].value).toString() === "number 2", "the second value") },

  "a redirect without media": { options: { redirect: 2 }, seen: (server) => (parts(2, 43)(server), prove(!server.log[1].segments.length && server.log[2].address.hops === 1, "a new address")) },
  "a redirect at once": { options: { redirect: 1 }, seen: parts(1, 43) },
  "a redirect with media": { options: { redirect: { on: 2, media: true } }, seen: (server) => (parts(2, 35, 43)(server), prove(server.log[1].segments.length, "media")) },
  "three redirects in a row": { options: { redirect: [1, 2, 3] }, seen: (server) => prove(server.log[3].address.hops === 3, "three hops") },
  "a redirect to another host": { options: { redirect: { on: 2, host: true } }, seen: (server) => prove(new Set(server.log.map((e) => e.address.host)).size === 2, "two hosts") },
  "a new address from the site": { options: { reload: 3 }, client: { renew }, seen: parts(3, 46) },
  "a new address, and a new session there": { options: { reload: 3 }, client: { renew, restart: true }, seen: (server) => prove(server.log[3].rn === 0 && server.log[3].session === 1 && server.log[3].request.bufferedRanges.length, "it goes on from what it has") },
  "a new address after an advert": { options: { reload: 3, adWait: 30 }, client: { renew }, seen: (server) => prove(!server.log[3].request.streamerContext.sabrContexts.length, "no contexts afterwards") },
  "an address that has expired": { page: { expiresIn: -5 }, client: { renew }, seen: ended(1, "HTTP 403: expired") },
  "an address that is refused on the way": { options: { fail: { on: 3, status: 403 } }, client: { renew }, seen: (server) => prove(server.log[3].address.visit !== server.log[2].address.visit && server.log[3].rn === 3, "a new address, going on") },
  "an address that is refused on the way, and a new session": { options: { fail: { on: 3, status: 403 } }, client: { renew, restart: true }, seen: (server) => prove(server.log[3].address.visit !== server.log[2].address.visit && server.log[3].rn === 0, "a new address, starting over") },
  "a SABR error": { options: { sabrError: 2 }, seen: parts(2, 44) },
  "the start-up token until it is refused": { name: "long", options: { seconds: 15, startupLimit: 60 }, page: { real: false }, client: { renew: () => playerRequest(clip("long")) }, seen: (server) => assert.deepEqual(server.log.map((e) => e.protection), [2, 2, 2, 2, 3, 1, 1]) },
  "a real token that is not accepted yet": { options: { pending: true }, seen: (server) => prove(server.log.every((e) => e.protection === 2), "status 2") },

  "part 42 in every reply": { options: { repeatFormats: true }, seen: parts(2, 42) },
  "part 42 without the last segment's number": { options: { noEndSegment: true }, seen: (_, { saw }) => prove(!saw.fields[42].has(4) && saw.fields[42].has(3), "42 without field 4") },
  "part 20 without the length": { options: { noContentLength: true }, seen: (_, { saw }) => prove(!saw.fields[20].has(14), "20 without field 14") },
  "part 20 with ticks only": { name: "long", options: { seconds: 15, ticksOnly: true }, seen: (_, { saw }) => prove(!saw.fields[20].has(11) && !saw.fields[20].has(12) && saw.fields[20].has(15), "20 without fields 11 and 12") },
  "part 20 with loose times": { name: "long", options: { seconds: 15, looseTimes: true }, seen: (_, { saw }) => (prove(saw.gaps > 3, "segments that do not quite meet"), `${saw.gaps} segments end 1 ms off the next one`) },
  "part 35 at the end": { options: { policyLast: true }, seen: (server) => prove(server.log[0].parts.at(-1) === 35, "the last part") },
  "header numbers used again": { options: { reuseHeaderIds: true }, seen: (_, { saw }) => prove(saw.ids[0][0] === 0 && saw.ids[1][0] === 0, "0 again") },
  "header numbers of two bytes": { options: { firstHeaderId: 200 }, seen: (_, { saw }) => prove(saw.ids[0][0] === 200, "200") },
  "header numbers of four bytes": { options: { firstHeaderId: 3_000_000 }, seen: (_, { saw }) => prove(saw.ids[0][0] === 3_000_000, "3000000") },
  "picture and sound taking turns": { options: { interleave: true }, seen: (server) => prove(server.log[0].parts.join().includes("20,20,21,21"), "parts side by side") },
  "small parts of any size": { options: { partBytes: [0, 900], interleave: true }, seen: (server) => prove(server.log[0].parts.filter((type) => type === 21).length > 500, "many parts") },
  "parts nobody knows": { options: { unknownParts: true }, seen: (server) => prove(server.log[0].parts.some((type) => type > 60), "a stranger") },
  "pieces that end anywhere": { options: { writeBytes: [0, 4000], partBytes: [1, 6000], interleave: true, unknownParts: true }, seen: (_, { saw }) => (prove(saw.torn > 20, `only ${saw.torn} pieces ended inside a part's type or size`), `${saw.torn} of the pieces ended inside a part's type or size`) },

  "a reply that breaks off in its first part": { options: { cut: { on: 2, segment: 0 } }, seen: (server) => (ended(2, "cut")(server), prove(server.log[1].bytes < 100 && server.log[2].request.streamerContext.playbackCookie.length === server.log[1].request.streamerContext.playbackCookie.length, "nothing complete")) },
  "a reply that breaks off": { options: { cut: 2 }, seen: ended(2, "cut") },
  "a reply that breaks off, forgotten": { options: { cut: 2 }, client: { rewind: true }, seen: ended(2, "cut") },
  "the first reply breaking off at once": { options: { cut: { on: 1, segment: 1 } }, seen: ended(1, "cut") },
  "the first reply breaking off at once, forgotten": { options: { cut: { on: 1, segment: 1 } }, client: { rewind: true }, seen: ended(1, "cut") },
  "a reply that breaks off as if that were its end": { options: { cut: { on: 2, clean: true } }, seen: ended(2, "cut, cleanly") },
  "a reply that breaks off with a new context in it, forgotten": { options: { cut: 2, adWait: 30, context: true }, client: { rewind: true }, seen: ended(2, "cut") },
  "a reply that breaks off behind its cookie": { options: { cut: { on: 2, after: 35 } }, seen: (server) => (ended(2, "cut")(server), assert.deepEqual(server.log[1].parts, [35])) },
  "a reply that breaks off behind its cookie, forgotten": { options: { cut: { on: 2, after: 35 } }, client: { rewind: true }, seen: ended(2, "cut") },
  "a reply that breaks off behind its last part": { options: { policyLast: true, cut: { on: 2, after: 35 } }, seen: (server) => (ended(2, "cut")(server), prove(server.log[1].segments.length && server.log[1].parts.at(-1) === 35, "all parts")) },
  "a reply that breaks off between two parts about contexts": {
    // Part 57 has come, part 59 has not.
    options: { context: 2, contextPolicy: { on: 2, stop: [7] }, cut: { on: 2, after: 57 } },
    seen: (server) => (ended(2, "cut")(server), prove(server.log[1].parts.join() === "35,58,57" && server.log[2].request.streamerContext.sabrContexts.length === 1, "part 57 alone")),
  },
  "events asked for by a function, once per request": {
    options: { fail: { on: (n, { request, nth, session, broke }) => (asked.push(n), session === 1 && nth === 2 && request.bufferedRanges.length === 2 && !broke.length), status: 500 } },
    seen: (server) => (ended(2, "HTTP 500")(server), assert.deepEqual(asked, server.log.map((e) => e.n))),
  },
  "every other reply breaking off": { options: { cut: (n) => n % 2 === 0 }, client: { rewind: true }, seen: ended(4, "cut") },
  ...Object.fromEntries([403, 429, 500, 503].map((status) => [`HTTP ${status}`, { options: { fail: { on: [1, 3], status } }, seen: ended(3, `HTTP ${status}`) }])),
  "no answer": { options: { stall: 2 }, client: { patience: 150 }, seen: ended(2, "stalled") },
  "no more after half a segment": { options: { stall: { on: 2, segment: 2 } }, client: { patience: 150 }, seen: ended(2, "stalled") },
  "a pause in half a segment": { options: { stall: { on: 2, segment: 1, ms: 150 } }, seen: (server) => prove(server.log[1].took > 145 && server.log[1].ended === "whole", "a pause") },
  "a slow start": { options: { delay: 50 }, seen: (server) => prove(server.log[0].took > 45, "a delay") },

  "another video's media": { options: { wrongVideo: 2 }, seen: (server) => prove(server.log[1].segments.every((s) => s.endsWith("of another video")), "wrong media") },
  "a picture nobody asked for, once": { options: { foreign: 2 }, seen: (server) => prove(server.log[1].segments.some((s) => s.startsWith("248:")), "a foreign format") },
  "a sound nobody asked for, once": { options: { foreign: { on: 1, kind: "audio" } }, seen: (server) => prove(server.log[0].segments.some((s) => s.startsWith("251:")), "a foreign format") },
  "a picture nobody asked for, besides": { options: { foreign: { on: true, instead: false } }, seen: (server) => prove(server.log[1].segments.some((s) => s.startsWith("248:")), "a foreign format") },
  "a picture when only sound was asked for": { sound: {}, options: { foreign: { on: true, instead: false } }, seen: (server) => prove(server.log[0].segments.some((s) => s.startsWith("248:")), "a foreign format") },
  "segments sent twice": { options: { twice: true }, seen: (server) => prove(new Set(server.log[1].segments).size < server.log[1].segments.length, "one twice") },
  "a hole": { name: "long", options: { seconds: 30, hole: 2 }, seen: (server) => prove(server.log[2].request.bufferedRanges.length === 3, "two ranges for the picture") },
  "a hole in the sound": { name: "long", options: { seconds: 30, hole: { on: 2, kind: "audio" } }, seen: (server) => prove(server.log[2].request.bufferedRanges.length === 3, "two ranges for the sound") },
  "media marked as compressed": { options: { gzip: 2 }, seen: (server) => prove(server.log[1].segments.every((s) => s.endsWith("compressed")), "compressed media") },
  "a slow line": {
    options: { mbps: 25 },
    seen: (server) => {
      const mbps = speedOf(server) * 8;
      prove(mbps < 26, `it ran at ${mbps} Mbit/s`);
      return `${mbps.toFixed(1)} of 25 Mbit/s`;
    },
  },

  "all of it at once": {
    name: "long",
    options: {
      ...{ seconds: 10, interleave: true, partBytes: [1, 20000], writeBytes: [1, 30000], unknownParts: true, repeatFormats: true, reuseHeaderIds: true, noContentLength: true, looseTimes: true, adWait: 40, backoff: 10 },
      ...{ cut: 3, redirect: { on: 4, media: true, host: true }, fail: 5, hole: 6, twice: 7, stall: { on: 8, segment: 1 }, sabrError: 9, foreign: 10, reload: 11, gzip: 12, wrongVideo: 13, context: { on: [2, 14], value: "one more" } },
    },
    client: { renew: again("long")(2), patience: 300 },
    seen: (server) => prove(server.log.length > 14, "all of it"),
  },
  "36 MB": {
    ...{ name: "heavy", options: { seconds: 15 } },
    seen: (server) => `${Math.round(speedOf(server))} MB/s`,
  },
};
/** Where nobody could go on: it has to notice, and to stop. */
const STOP = {
  "silence after some seconds": { options: { silentAfter: 4 }, stops: "nothing new", seen: (server) => prove(server.log.at(-1).parts.join() === "35", "nothing but part 35") },
  "only a picture nobody asked for": { options: { foreign: true }, stops: "nothing new" },
  "the start-up token, and no other": { name: "long", options: { seconds: 15, startupLimit: 60 }, page: { real: false }, stops: "refused", seen: (server) => prove(server.log[4].segments.length === 0 && server.log[3].segments.length > 0, "a minute, then nothing") },
  "the start-up token staying at status 2": { name: "long", sound: {}, options: { seconds: 15, startupLimit: 60, startupEnds: 2 }, page: { real: false }, stops: "nothing new" },
  "refused from the start": { options: { refuse: true }, stops: "refused" },
  "a used-up address, and no other": { options: { reload: 2 }, stops: "reload" },
  "HTTP 403 for ever": { options: { fail: { on: true, status: 403 } }, stops: "HTTP 403" },
};

console.log("(b) a small client of its own, in everything the server can do, breaking no rule");
for (const [name, what] of Object.entries(SURVIVE)) await check(name, () => survives(what));
await check("three downloads at once on one line", async () => {
  const server = await serveSabr({ seconds: 4, mbps: 60 });
  const jobs = ["short", "short", "dubbed"].map((name) => {
    const { video, audio } = tracksOf(clip(name));
    return download({ fetch: server.fetch, page: playerRequest(clip(name)), videoId: clip(name).videoId, video, audio }).then((result) => (assertFile(result.video, video, name), assertFile(result.audio, audio, name)));
  });
  await Promise.all(jobs);
  await server.close();
  const mbps = speedOf(server) * 8;
  assert.deepEqual(server.problems, []);
  assert.equal(server.sessions.length, 3);
  assert.ok(mbps < 62, `${mbps} Mbit/s together`);
  return `${Math.round(mbps)} of 60 Mbit/s together`;
});
/** Somebody else's server, and a request of the page's sent there instead. */
async function listening(handler) {
  const listener = http.createServer(handler);
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
  return listener;
}
const at = (listener, { url, body }) => ({ url: url.replace("https://rr1---sn-test.googlevideo.com", `http://127.0.0.1:${listener.address().port}`), body });

await check("the same seed cutting at the same places", async () => {
  const run = async (seed) => {
    const server = sabr({ seconds: 4, seed, writeBytes: [1, 5000], partBytes: [1, 5000], unknownParts: true });
    const sizes = []; // as they are written: on the way, the network may put some together
    const listener = await listening((req, res) => {
      const { write } = res;
      res.write = (data, sent) => (sizes.push(data.length), write.call(res, data, sent));
      server.handle(req, res);
    });
    const { video, audio } = tracksOf(clip("short"));
    await download({ fetch, page: at(listener, playerRequest(clip("short"))), videoId: clip("short").videoId, video, audio });
    listener.closeAllConnections();
    listener.close();
    assert.deepEqual(server.problems, []);
    return sizes;
  };
  const [one, same, another] = [await run(1), await run(1), await run(2)];
  assert.deepEqual(one, same);
  assert.notDeepEqual(one, another);
  return `${one.length} pieces`;
});
await check("behind somebody else's server, asked by a page", async () => {
  const server = sabr({ seconds: 4 });
  const other = await listening(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    server.handle(req, res, Buffer.concat(chunks));
  });
  const { video, audio } = tracksOf(clip("short"));
  const page = at(other, playerRequest(clip("short")));
  const origin = { origin: "https://www.youtube.com" };
  const preflight = await fetch(page.url, { method: "OPTIONS", headers: { ...origin, "access-control-request-method": "POST", "access-control-request-headers": "content-type" } });
  const seen = [];
  const result = await download({ page, videoId: clip("short").videoId, video, audio, fetch: async (url, init) => (seen.push(await fetch(url, { ...init, headers: { ...init.headers, ...origin } })), seen.at(-1)) });
  other.close();
  other.closeAllConnections();
  assertFile(result.video, video, "picture");
  assertFile(result.audio, audio, "sound");
  assert.deepEqual(server.problems, []);
  assert.deepEqual([preflight.status, server.preflights], [204, 1]);
  assert.match(preflight.headers.get("access-control-allow-headers"), /content-type/);
  for (const { headers } of [preflight, ...seen]) assert.equal(headers.get("access-control-allow-origin"), "https://www.youtube.com");
});

console.log("    and where nobody could go on, it stops");
for (const [name, what] of Object.entries(STOP)) await check(name, () => survives(what));

// --- (c) One broken rule at a time -------------------------------------------------------------------

/**
 * Ways to break each rule. `how(ask, past)` changes the `at`-th request (the
 * 2nd, unless it says otherwise) of a download that is right in everything else.
 */
const other = clip("long");
const only19 = (client, ...left) => message(pairsOf(client).filter(([n]) => !left.includes(n)));
/** The same request number, but at an earlier request's address. */
const goTo = (ask, { url }) => {
  const rn = ask.url.searchParams.get("rn");
  ask.url = new URL(url);
  to(ask, "rn", rn);
};
const BREAK = {
  // YouTube's own player names no types, and its first request can be without a token: no rules on that.
  headers: {
    "another content-type": { how: (ask) => (ask.headers["content-type"] = "text/plain") },
    "another accept": { how: (ask) => (ask.headers.accept = "video/mp4") },
  },
  body: {
    "no protobuf at all": { how: (ask) => (ask.raw = Buffer.from("{}")) },
    "a body that breaks off": { how: (ask) => (ask.raw = message([[5, ask.config]]).subarray(0, 1000)) },
  },
  address: {
    "a GET": { how: (ask) => (ask.method = "GET") },
    "without sabr=1": { how: (ask) => ask.url.searchParams.delete("sabr") },
    "a signed part changed": { how: (ask) => to(ask, "expire", 1999999999) },
    "n changed": { how: (ask) => to(ask, "n", "abc") },
    "of no video": { how: (ask) => to(ask, "id", "o-nothing") },
    "another host": { how: (ask) => (ask.url.hostname = "rr9---sn-wrong.googlevideo.com") },
    "the old one after a redirect": { options: { redirect: 2 }, at: 3, how: (ask, past) => goTo(ask, past[0]) },
    "the old one after part 46": { options: { reload: 2 }, client: { renew }, at: 3, how: (ask, past) => goTo(ask, past[0]) },
  },
  rn: {
    "none": { how: (ask) => ask.url.searchParams.delete("rn") },
    "beginning with 5": { at: 1, how: (ask) => to(ask, "rn", 5) },
    "the same again": { how: (ask) => to(ask, "rn", 0) },
    "counting down": { at: 3, how: (ask) => to(ask, "rn", 0) },
  },
  config: {
    "none": { how: (ask) => delete ask.config },
    "another video's": { how: (ask) => (ask.config = other.config) },
    "a byte short": { how: (ask) => (ask.config = ask.config.subarray(1)) },
  },
  client: {
    "none": { how: (ask) => delete ask.client },
    "without a version": { how: (ask) => (ask.client = only19(ask.client, 17)) },
  },
  token: {
    "another video's": { how: (ask) => (ask.token = tokensOf(other).real) },
    "cut short": { how: (ask) => (ask.token = ask.token.subarray(0, 60)) },
  },
  choice: {
    "the picture alone": { at: 1, how: (ask) => (ask.tracks = 2) },
    "no sound": { at: 1, how: (ask) => (ask.audio = []) },
    "two sounds": { name: "dubbed", at: 1, how: (ask) => ask.audio.push(clip("dubbed").formats.findLast((f) => f.itag === 140)) },
    "no picture": { at: 1, how: (ask) => (ask.video = []) },
    "the same picture twice": { how: (ask) => ask.video.push(ask.video[0]) },
    "a picture when it wants sound alone": { sound: {}, at: 1, how: (ask) => (ask.video = [tracksOf(clip("short")).video]) },
    "subtitles": { how: (ask) => (ask.more[0] = [[18, [[1, 1]]]]) },
  },
  format: {
    "another lastModified": { at: 1, how: (ask) => (ask.video = [{ ...ask.video[0], lastModified: "1700000000000001" }]) },
    "without xtags": { name: "dubbed", at: 1, how: (ask) => (ask.audio = [{ ...ask.audio[0], xtags: undefined }]) },
    "an itag there is not": { at: 1, how: (ask) => (ask.video = [{ ...ask.video[0], itag: 137 }]) },
    "sound as the picture": { at: 1, how: (ask) => (ask.video = ask.audio) },
    "one without a file": { at: 1, how: (ask) => (ask.video = [clip("short").formats[0]]) },
    "the sound with boosted voices": { at: 1, how: (ask) => (ask.audio = [clip("short").formats.find((f) => f.isVb)]) },
  },
  track: {
    "1.69 of another track": { name: "dubbed", how: (ask) => (ask.sound = "ur.10") },
    "a compressed one without 1.46": { name: "dubbed", sound: { name: "English original", drc: true }, how: (ask) => delete ask.drc },
  },
  capabilities: { "1.38": { how: (ask) => (ask.more[1] = [[38, [[1, [[1, 1], [3, 1080]]]]]]) } },
  init: {
    "a format nobody sent yet": { at: 1, how: (ask) => (ask.inits = ask.video) },
    "a format that was never asked for": { how: (ask) => ask.inits.push(clip("short").formats[0]) },
    "left out": { how: (ask) => ask.inits.pop() },
    "twice": { how: (ask) => ask.inits.push(ask.inits[0]) },
  },
  ranges: {
    "more than was sent": { how: (ask) => Object.assign(ask.ranges[0], range(ask.ranges[0].format, 1, 4)) },
    "none of it": { how: (ask) => (ask.ranges = []) },
    "only the last one": { at: 3, how: (ask) => Object.assign(ask.ranges[0], range(ask.ranges[0].format, 3, ask.ranges[0].last)) },
    "over a hole": { options: { seconds: 8, hole: 1 }, how: (ask) => ask.ranges.splice(0, 2, range(ask.ranges[0].format, 1, 4)) },
    "overlapping": { at: 3, how: (ask) => ask.ranges.push(range(ask.ranges[0].format, 2, 3)) },
    "of another format": { how: (ask) => ask.ranges.push({ ...ask.ranges[0], format: clip("short").formats[0] }) },
    "of segments there are not": { how: (ask) => (ask.ranges[1].last = 9) },
    "counting from 0": { how: (ask) => (ask.ranges[0].first = 0) },
  },
  times: {
    "starting late": { at: 3, how: (ask) => (ask.ranges[0].startMs += 3) },
    "too long": { how: (ask) => (ask.ranges[1].durationMs += 3) },
    "without timeRange": { how: (ask) => delete ask.ranges[0].ticks },
    "timeRange without a timescale": { how: (ask) => ask.ranges[0].ticks.pop() },
    "timeRange in another unit": { how: (ask) => (ask.ranges[0].ticks[2] = [3, 90000]) },
  },
  cookie: {
    "in the first request": { at: 1, how: (ask) => (ask.cookie = Buffer.from("0807", "hex")) },
    "none": { how: (ask) => delete ask.cookie },
    "an older one": { at: 3, how: (ask, past) => (ask.cookie = past[1].cookie) },
    "decoded and encoded again": { how: (ask) => (ask.cookie = message(pairsOf(ask.cookie).filter(([n]) => [1, 2, 7, 8].includes(n)))) },
    "one byte changed": { how: (ask) => (ask.cookie = Buffer.from(ask.cookie).fill(1, ask.cookie.length - 1)) },
    "made up": { how: (ask) => (ask.cookie = Buffer.from("0807", "hex")) },
  },
  contexts: {
    "not sent back": { options: { adWait: 20 }, how: (ask) => (ask.contexts = []) },
    "an older one": { options: { context: true }, at: 3, change: (server, n) => (server.context = { value: `number ${n}` }), how: (ask, past) => (ask.contexts = past[1].contexts) },
    "one that was never given": { how: (ask) => ask.contexts.push({ type: 9, value: "mine" }) },
    "one that must not be sent": { options: { context: { on: 1, sendByDefault: false } }, how: (ask) => ask.contexts.push({ type: 7, value: "a context" }) },
    "sent, and listed as not sent": { options: { context: 1 }, how: (ask) => ask.unsent.push(7) },
    "listed, but never given": { how: (ask) => ask.unsent.push(2) },
    "the same twice": { options: { context: 1 }, how: (ask) => ask.contexts.push(ask.contexts[0]) },
  },
  time: {
    "not beginning at 0": { at: 1, how: (ask) => (ask.time = 500) },
    "beyond what it has": { how: (ask) => (ask.time += 5) },
    "backwards": { at: 3, how: (ask) => (ask.time = 0) },
    "another one in field 4": { how: (ask) => (ask.more[0] = [[4, 1234]]) },
  },
  backoff: { "too early": { options: { backoff: 200 }, client: { hurry: 2 }, how: () => {} } },
  cpn: { "the page's": { how: (ask) => to(ask, "cpn", new URL(playerRequest(clip("short")).url).searchParams.get("cpn")) } },
  leak: { "how fast the page's line is": { how: (ask) => (ask.more[1] = [[23, 4718303]]) } },
};

/** A range with the right times for these segments: what a client would say if it had them. */
function range(format, first, last) {
  const { segments } = segmentsOf(format);
  const [startMs, end] = [segments[first - 1].startMs, segments[last - 1].startMs + segments[last - 1].durationMs];
  return { format, startMs, durationMs: end - startMs, first, last, ticks: [[1, startMs], [2, end - startMs], [3, 1000]] };
}

/** Breaks one rule once. Only that may be noticed, and the client has to get all the rest afterwards. */
async function breaks(rules, { name = "short", at = 2, how, change = () => {}, options = {}, client = {}, sound = null }) {
  const video = clip(name);
  const server = await serveSabr({ seconds: 4, ...options });
  const files = tracksOf(video, sound);
  const meddle = (ask, n, past) => {
    change(server, n);
    if (n === at) how(ask, past);
  };
  try {
    const result = await download({ fetch: server.fetch, page: playerRequest(video), videoId: video.videoId, video: sound ? null : files.video, audio: files.audio, meddle, ...client });
    const entry = server.log[at - 1];
    assert.deepEqual(entry.broke, rules ?? entry.broke);
    assert.ok(entry.broke.length, "nothing was noticed");
    assert.equal(server.problems.length, entry.problems.length, "problems in other requests");
    assert.ok(entry.parts.join() === "44" || [400, 403, 405].includes(entry.status), "and it was answered all the same");
    assertFile(result.audio, files.audio, "sound");
    if (!sound) assertFile(result.video, files.video, "picture");
    return entry;
  } catch (error) {
    error.message += `\n${server.problems.join("\n")}\n${server.story()}`;
    throw error;
  } finally {
    await server.close();
  }
}

console.log("(c) each rule broken once in a download that is right otherwise: only that is noticed, and then it goes on");
for (const rule of new Set([...Object.keys(RULES), ...Object.keys(BREAK)])) {
  await check(`rule ${rule}`, async () => {
    assert.ok(BREAK[rule], "nothing here breaks this rule");
    const texts = [];
    for (const [name, what] of Object.entries(BREAK[rule])) {
      const { problems } = await breaks([rule], what).catch((error) => assert.fail(`${name}: ${error.message}`));
      texts.push(words ? `\n        ${name}: "${problems.join(" | ")}"` : name);
    }
    return texts.join(words ? "" : ", ");
  });
}

await check("the page's own playback, one piece at a time", async () => {
  // Everything its request says besides what a client has to take from it (config, client, token).
  const body = pairsOf(playerRequest(clip("dubbed")).body);
  const inside = (at) => pairsOf(body.find(([n]) => n === at)[1]);
  const pieces = [...body.filter(([n]) => ![1, 5, 19].includes(n)).map((p) => [0, p]), ...inside(1).map((p) => [1, p]), ...inside(19).filter(([n]) => n > 2).map((p) => [19, p])];
  // Switches and surroundings that any client may have the same way.
  const harmless = ["1.22", "1.34", "1.71", "1.85"];
  const noticed = new Map();
  for (const [at, [number, , whole]] of pieces) {
    const piece = `${at ? `${at}.` : ""}${number}`;
    if (harmless.includes(piece)) continue;
    const { broke } = await breaks(null, { name: "dubbed", how: (ask) => (ask.more[at] = [whole]) }).catch((error) => assert.fail(`${piece}: ${error.message}`));
    for (const rule of broke) noticed.set(rule, new Set([...(noticed.get(rule) ?? []), piece]));
  }
  return `all noticed, by ${[...noticed].map(([rule, which]) => `${rule} (${[...which].join(" ")})`).join(", ")}; not counted: ${harmless.join(" ")}`;
});
await check("the page's own request, sent again as it is", async () => {
  const server = await serveSabr();
  const { url, body } = playerRequest(clip("dubbed"));
  await (await server.fetch(url, { method: "POST", headers: { "content-type": "application/x-protobuf", accept: "application/vnd.yt-ump" }, body })).arrayBuffer();
  await server.close();
  assert.deepEqual(server.log[0].parts, [44]);
  return server.log[0].broke.join(", ");
});
await check("a server that only takes some rules seriously", async () => {
  const slip = (ask, n) => n === 2 && (ask.sound = "ur.10");
  const { video, audio } = tracksOf(clip("short"));
  const run = async (lenient) => {
    const server = await serveSabr({ seconds: 4, lenient });
    await download({ fetch: server.fetch, page: playerRequest(clip("short")), videoId: clip("short").videoId, video, audio, meddle: slip });
    await server.close();
    return [server.log[1].broke.join(), server.log[1].parts.join() === "44"];
  };
  assert.deepEqual(await run(["track"]), ["track", false]);
  assert.deepEqual(await run(["rn"]), ["track", true]);
  assert.deepEqual(await run(true), ["track", false]);
  // A changed address is refused with an HTTP error, unless that is forgiven as well.
  for (const [lenient, status] of [[false, 403], [["rn"], 403], [["address"], 200], [true, 200]]) {
    const server = await serveSabr({ seconds: 4, lenient });
    await download({ fetch: server.fetch, page: playerRequest(clip("short")), videoId: clip("short").videoId, video, audio, meddle: (ask, n) => n === 2 && to(ask, "expire", 1999999999) });
    await server.close();
    assert.deepEqual([server.log[1].broke.join(), server.log[1].status], ["address", status]);
  }
});
await check("misspelt options", async () => {
  assert.throws(() => sabr({ sceonds: 3 }), /no option sceonds/);
  assert.throws(() => sabr({ cut: { on: 1, segmnt: 3 } }), /cut has no setting segmnt/);
  const server = await serveSabr();
  assert.throws(() => (server.sceonds = 3), TypeError);
  server.cut = { on: 1, segmnt: 3 }; // this cannot be noticed before the next request
  const { url, body } = playerRequest(clip("short"));
  await server.fetch(url, { method: "POST", body }).catch(() => {});
  await server.close();
  assert.ok(server.problems.some((p) => /#1 server: .*cut has no setting segmnt/.test(p)), server.problems.join());
});
await check("clients that leave in the middle", async () => {
  const server = await serveSabr({ seconds: 4, mbps: 20 });
  const { video, audio } = tracksOf(clip("short"));
  // Each time it hangs up after some bytes, and goes on with what was complete by then.
  let n = 0;
  const leaving = async (url, init) => {
    const response = await server.fetch(url, init);
    if (++n > 3) return response;
    let left = 60_000 * n;
    const some = response.body.pipeThrough(new TransformStream({ transform: (chunk, controller) => ((left -= chunk.length) > 0 ? controller.enqueue(chunk) : controller.error(new Error("I have to go"))) }));
    return new Response(some, { status: response.status, headers: response.headers });
  };
  const result = await download({ fetch: leaving, page: playerRequest(clip("short")), videoId: clip("short").videoId, video, audio });
  await server.idle();
  await server.close();
  assert.deepEqual(server.problems, [], server.story());
  assert.equal(server.log.filter((e) => e.ended === "client left").length, 3, server.story());
  assertFile(result.video, video, "picture");
  assertFile(result.audio, audio, "sound");
});

console.log(`\n${failed ? `${failed} FAILED, ` : ""}${done} ok`);
process.exitCode = failed ? 1 : 0;
