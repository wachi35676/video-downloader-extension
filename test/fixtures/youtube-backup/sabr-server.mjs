// A strict stand-in for YouTube's media servers (googlevideo.com/videoplayback).
// They speak SABR: the client posts what it has and wants (protobuf), and gets
// a stream of parts back (UMP), with the next seconds of sound and picture.
//
//   const short = clip("short");
//   const server = await serveSabr({ seconds: 6, cut: 2 });     // the 2nd request breaks off
//   const { url, body } = playerRequest(short);                 // what the page's own player sent
//   ... run the client with server.fetch ...
//   assert.deepEqual(server.problems, []);                      // it broke no rule
//   server.log[1].request; server.story();                      // what happened
//
// It is written from the protocol's description, not from our client. What the
// client may ask is in rules.mjs. Whoever breaks a rule gets a SABR error.

import http from "node:http";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { gzipSync } from "node:zlib";
import * as P from "googlevideo/protos";
import { knownClips, segmentsOf } from "./clips.mjs";
import { addressId, forged, idOf } from "./player-request.mjs";
import { covered, fittingContexts, heldBy, keyOf, kindOf, markOf, moved, nameOf, rangesOf, RULES, tokenOf, wantedOf } from "./rules.mjs";
import { dispenser, encode, field, fieldsOf, part, sameBytes, umpNumber } from "./wire.mjs";

export { playerRequest, addressOf, tokensOf } from "./player-request.mjs";
export { RULES } from "./rules.mjs";

const PART = P.UMPPartId;

// --- What a test can ask for -------------------------------------------------------------

/** What the server does unless a test says otherwise. All of it may be changed between requests. */
export const OPTIONS = {
  // Rules. true: only write down what is wrong and answer all the same; a list of rules: only for those.
  lenient: false,

  // How much, and how fast.
  seconds: 15, // of media in a reply, from the player time on
  backoff: 0, // ms the client is told to wait after every reply
  delay: 0, // ms before any answer
  mbps: Infinity, // the line's speed, shared by all requests
  startupLimit: null, // seconds of media for the start-up token, or for none; after that no media and status 3
  startupStatus: 2, // what it says until then; YouTube has been seen to say 1 as well
  startupEnds: 3, // or that status: somebody saw it stay at 2 for sound alone (googlevideo issue 52)
  distrusts: false, // the player's real token counts for no more than the start-up one: seen on a watch page
  silentAfter: null, // seconds of media, then replies with nothing in them but part 35
  adWait: null, // ms (or { ms, replies }): a session's first replies have an advert's context, a wait and no media

  // How a reply is packed.
  interleave: false, // parts of sound and picture take turns; otherwise segment after segment
  partBytes: 32768, // media in one part 21: a number, or [least, most]
  writeBytes: null, // [least, most]: cuts the stream at random places, also inside a part's size
  seed: 1, // of everything random
  unknownParts: false, // parts nobody knows in between
  firstHeaderId: 0, // 128 and more take two bytes
  reuseHeaderIds: false, // every reply counts from firstHeaderId again
  repeatFormats: false, // part 42 in every reply
  policyLast: false, // part 35, with the cookie, at the end of the reply
  noContentLength: false, // part 20 without it
  noEndSegment: false, // part 42 without the number of the last segment
  ticksOnly: false, // part 20 with the times in timeRange only
  looseTimes: false, // each time in part 20 rounded by itself: a segment may end 1 ms off the start of the next one
  cors: true, // the headers that let any page read the reply

  // Events: null (never), true (always), 3 (the 3rd request), [2, 3], or (n, entry) => boolean, which is
  // asked once per request, when its log entry says all about it. With settings of their own (see EVENTS):
  // { on: <any of these>, ... } or { from: 3, to: 5, ... }.
  redirect: null,
  reload: null,
  sabrError: null,
  fail: null,
  cut: null,
  stall: null,
  foreign: null,
  wrongVideo: null,
  twice: null,
  hole: null,
  gzip: null,
  refuse: null,
  pending: null,
  context: null,
  contextPolicy: null,
};

/** What can be said about each event, and what is meant if a test does not say it. */
export const EVENTS = {
  redirect: { media: false, host: false }, // part 43; `media`: with media in the same reply; `host`: to another host (true, or its name)
  reload: {}, // part 46; from then on the address is used up
  sabrError: { type: "sabr.malformed_config", code: 2 }, // part 44
  fail: { status: 503, headers: {} }, // an HTTP error
  cut: { segment: 2, after: null, clean: false }, // breaks off in the middle of the reply's 2nd segment (0: of its first part), or right behind the first part of type `after`; `clean`: as if that were the end
  stall: { segment: 0, ms: Infinity }, // sends nothing more, for that long: from the start, or from the middle of a segment
  foreign: { kind: "video", instead: true }, // a format nobody asked for, instead of or besides the right one
  wrongVideo: {}, // everything says it belongs to another video
  twice: {}, // a segment the client has, and the reply's first one twice
  hole: { kind: "video", segment: 2 }, // that one is left out, later ones are there
  gzip: { value: 1 }, // media compressed, and marked with this value (the library's number for gzip; yt-dlp says 2)
  refuse: {}, // status 3 and no media, whatever the token
  pending: {}, // status 2 with media, also for the real token
  context: { type: 7, value: "a context", sendByDefault: true, writePolicy: 1 }, // part 57
  contextPolicy: { start: [], stop: [], discard: [] }, // part 59
};

/** An event as a test wrote it, in one form. */
function settingsOf(name, value) {
  const plain = value !== null && typeof value === "object" && !Array.isArray(value);
  const { on = true, from = 1, to = Infinity, ...own } = plain ? value : { on: value ?? false };
  const unknown = Object.keys(own).filter((key) => !Object.hasOwn(EVENTS[name], key));
  if (unknown.length) throw new Error(`The option ${name} has no setting ${unknown.join(", ")}`);
  return { on, from, to, own };
}

/** What happens to this request: each event's settings, or null. */
function eventsOf(server, entry) {
  const happens = ({ on, from, to }) => entry.n >= from && entry.n <= to && (typeof on === "function" ? on(entry.n, entry) : [on].flat().some((n) => n === true || n === entry.n));
  return Object.fromEntries(Object.entries(EVENTS).map(([name, usual]) => {
    const settings = settingsOf(name, server[name]);
    return [name, happens(settings) ? { ...usual, ...settings.own } : null];
  }));
}

// --- Sessions ---------------------------------------------------------------------------------

/** One client playing one video. What it may have by now is in lists: see rules.mjs. */
const newSession = (server, clip) => ({
  ...{ number: server.sessions.length + 1, clip, requests: 0, replies: 0, rn: null, playerTime: 0, waitUntil: 0 },
  ...{ cookies: [null], given: [], contexts: [new Map()], tracks: new Map() }, // given: all its cookies, to say which one came back
  ...{ visit: null, addresses: [], headerId: null, open: null },
});

/** Whose request is this? The cookie tells. Without a good one it is a session that never got any, one that lost it, or a new one. */
function sessionOf(server, clip, request, { rn, address }) {
  const cookie = request.streamerContext?.playbackCookie ?? new Uint8Array(0);
  const mine = server.sessions.filter((s) => s.clip === clip);
  const known = (same) => mine.find((s) => s.given.some(same));
  const owner = cookie.length ? (known((g) => sameBytes(g.bytes, cookie)) ?? known((g) => g.mark === markOf(cookie))) : null;
  if (owner) return owner;
  // Whoever has nothing in hand cannot be one that surely has something: that is somebody starting over.
  const blank = !request.bufferedRanges.length && !request.selectedFormatIds.length;
  const possible = mine.filter((s) => (rn === null || !(rn <= s.rn) || moved(s, address)) && !(blank && [...s.tracks.values()].some((t) => t.init === "sure")));
  const found = possible.findLast((s) => s.cookies.includes(null)) ?? (blank ? null : possible.at(-1));
  return found ?? server.sessions[server.sessions.push(newSession(server, clip)) - 1];
}

/** The client has told which of the possible states it is in: only that one is left. */
function narrow(session, { request, address, wanted, ranges }) {
  const cookie = request.streamerContext?.playbackCookie ?? new Uint8Array(0);
  const used = cookie.length ? session.cookies.find((c) => c && sameBytes(c, cookie)) : null;
  if (used !== undefined) session.cookies = [used];
  const contexts = fittingContexts(session, request, address);
  if (contexts) session.contexts = [contexts];
  Object.assign(session, { visit: address.visit, addresses: [address] });
  for (const format of wanted) {
    const track = session.tracks.get(keyOf(format));
    if (!track) continue;
    track.segments = new Map([...heldBy(session, format, ranges)].map((n) => [n, "sure"]));
    if (track.init === "maybe") track.init = request.selectedFormatIds.some((id) => keyOf(id) === keyOf(format)) ? "sure" : null;
  }
}

/** A reply is over. If all of it went out, and nothing in it was wrong on purpose, the client has it all. */
function settle(session, reply) {
  if (reply.settled) return;
  reply.settled = true;
  const sure = reply.ended && !reply.spoiled;
  const next = (possible, value) => (value === null ? possible : sure ? [value] : [...possible, value]);
  session.cookies = next(session.cookies, reply.cookie);
  session.contexts = next(session.contexts, reply.contexts);
  session.addresses = next(session.addresses, reply.address);
  // What was labelled wrongly has no key: nobody can have it.
  for (const { key, number } of reply.out.filter((segment) => segment.key)) {
    if (!session.tracks.has(key)) session.tracks.set(key, { init: null, segments: new Map() });
    const track = session.tracks.get(key);
    if (number === 0) track.init = sure ? "sure" : (track.init ?? "maybe");
    else if (sure || !track.segments.has(number)) track.segments.set(number, sure ? "sure" : "maybe");
  }
  if (sure && reply.wait) session.waitUntil = performance.now() + reply.wait;
}

// --- What goes into a reply ----------------------------------------------------------------------

const digest = (...words) => createHash("sha256").update(words.join(" ")).digest();
const loaded = new Map(); // file -> its bytes
const bytesOf = ({ file }) => (loaded.has(file) ? loaded : loaded.set(file, fs.readFileSync(file))).get(file);

/** Numbers that look random and are the same in every run (mulberry32). */
function random(seed) {
  let state = seed >>> 0;
  return (least, most) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return least + Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * (most - least + 1));
  };
}

/** All that could be sent of a format: its init segment as number 0, then the others. */
function mediaOf(format) {
  const { init, segments, timescale } = segmentsOf(format);
  const common = { format, label: format, key: keyOf(format), kind: kindOf(format), timescale };
  return [{ ...common, ...init, number: 0, startMs: -1, durationMs: 0 }, ...segments.map((s) => ({ ...common, ...s }))];
}

const isStartup = (server, request, clip) => server.distrusts || tokenOf(request, clip) !== "real";

/** The media this request is given: init segments first, then by time. */
function choose({ server, events, request, clip, wanted, ranges }) {
  const time = Number(request.clientAbrState?.playerTimeMs ?? 0);
  const limits = [isStartup(server, request, clip) ? server.startupLimit : null, server.silentAfter].filter((l) => l !== null);
  const limit = Math.min(Infinity, ...limits) * 1000;
  const media = [];
  let held = 0; // back because of a limit
  for (const format of wanted) {
    const [init, ...segments] = mediaOf(format);
    const next = segments.filter((m) => m.startMs + m.durationMs > time && m.startMs < time + server.seconds * 1000 && !covered(ranges, m.key, m));
    const allowed = next.filter((m) => m.startMs < limit);
    held += next.length - allowed.length;
    if (!request.selectedFormatIds.some((id) => keyOf(id) === init.key) && (allowed.length || !next.length)) media.push(init);
    media.push(...allowed);
  }
  media.sort((a, b) => a.startMs - b.startMs); // stable: at the same time, picture comes first
  return { media: disturbed(media, { server, events, clip, wanted, ranges, time }), held };
}

/** The same media, with the faults a test asked for. */
function disturbed(media, { server, events, clip, wanted, ranges, time }) {
  const { hole, twice, foreign, wrongVideo, gzip } = events;
  if (hole) {
    const some = media.filter((m) => m.kind === hole.kind && m.number > 0);
    if (some.length > hole.segment) media = media.filter((m) => m !== some[hole.segment - 1]);
  }
  if (twice) {
    const first = media.findIndex((m) => m.number > 0);
    if (first >= 0) media = media.toSpliced(first, 0, media[first]);
    const old = wanted.flatMap((format) => mediaOf(format).filter((m) => covered(ranges, m.key, m)).slice(-1));
    media = [...old, ...media];
  }
  if (foreign) {
    // Its bytes are those of the file there is, under the name of a format that was not asked for.
    const right = wanted.find((f) => kindOf(f) === foreign.kind);
    const label = clip.formats.find((f) => kindOf(f) === foreign.kind && f !== right);
    const file = right ?? clip.formats.find((f) => kindOf(f) === foreign.kind && f.file);
    const others = mediaOf(file).filter((m) => m.number === 0 || (m.startMs + m.durationMs > time && m.startMs < time + server.seconds * 1000)).map((m) => ({ ...m, label, key: null }));
    media = [...media.filter((m) => !foreign.instead || m.kind !== foreign.kind), ...others];
  }
  if (wrongVideo) media = media.map((m) => ({ ...m, key: null, videoId: "another-one" }));
  if (gzip) media = media.map((m) => ({ ...m, compression: gzip.value }));
  return media;
}

/** Part 42: a format begins. */
function formatPart(server, { label, format, videoId }, clip) {
  const { init, index, segments, timescale } = segmentsOf(format);
  const last = segments.at(-1);
  const range = ({ start, end }) => ({ legacyStart: start, legacyEnd: end - 1, start, end: end - 1 });
  const message = {
    ...{ videoId: videoId ?? clip.videoId, formatId: idOf(label), mimeType: label.mimeType, endTimeMs: last.startMs + last.durationMs },
    ...{ initRange: range({ start: 0, end: index.start }), indexRange: range({ start: index.start, end: init.end }) },
    ...{ durationUnits: last.startTicks + last.durationTicks, durationTimescale: timescale },
    ...(!server.noEndSegment && { endSegmentNumber: segments.length }),
  };
  return { type: PART.FORMAT_INITIALIZATION_METADATA, payload: [encode(P.FormatInitializationMetadata, message)] };
}

/** One segment as parts: its header, its bytes in as many parts as it takes, its end. */
function segmentParts(server, segment, headerId, clip, rng) {
  const { label, format, number, start, end, startTicks, durationTicks, timescale, compression = 0 } = segment;
  let data = bytesOf(format).subarray(start, end);
  if (compression) data = gzipSync(data, { level: 1 });
  const rounded = (ticks) => Math.round((ticks * 1000) / timescale);
  const { startMs, durationMs } = server.looseTimes ? { startMs: rounded(startTicks), durationMs: rounded(durationTicks) } : segment;
  const { itag, lastModified: lmt, xtags = "" } = label;
  const header = {
    ...{ headerId, videoId: segment.videoId ?? clip.videoId, itag, lmt, xtags, formatId: idOf(label), startRange: start, sequenceLmt: lmt, compressionAlgorithm: compression, bitrateBps: label.bitrate },
    ...(number === 0 ? { isInitSeg: true } : { sequenceNumber: number, timeRange: { startTicks, durationTicks, timescale }, ...(!server.ticksOnly && { startMs, durationMs }) }),
    ...(!server.noContentLength && { contentLength: data.length }),
  };
  const id = umpNumber(headerId);
  const parts = [{ type: PART.MEDIA_HEADER, payload: [encode(P.MediaHeader, header)], segment }];
  const [least, most = least] = [server.partBytes].flat();
  if (!(most >= 1)) throw new Error(`partBytes is ${server.partBytes}`);
  for (let at = 0; at < data.length; ) {
    const size = rng(least, most);
    parts.push({ type: PART.MEDIA, payload: [id, data.subarray(at, at + size)], segment });
    at += size;
  }
  parts.push({ type: PART.MEDIA_END, payload: [id], segment, done: (reply) => reply.out.push(segment) });
  return parts;
}

/** The media as parts, one segment after the other or taking turns. */
function mediaParts(server, session, media, clip, rng) {
  const formats = [...new Map(media.filter((m) => m.number === 0 || server.repeatFormats).map((m) => [keyOf(m.label), m])).values()];
  if (server.reuseHeaderIds || session.headerId === null) session.headerId = server.firstHeaderId;
  const segments = media.map((segment) => ({ kind: segment.kind, parts: segmentParts(server, segment, session.headerId++, clip, rng) }));
  let parts = segments.flatMap((s) => s.parts);
  if (server.interleave) {
    const lanes = ["video", "audio"].map((kind) => segments.filter((s) => s.kind === kind).flatMap((s) => s.parts));
    parts = Array.from({ length: Math.max(...lanes.map((lane) => lane.length)) }, (_, i) => lanes.flatMap((lane) => lane[i] ?? [])).flat();
  }
  return [...formats.map((m) => formatPart(server, m, clip)), ...parts];
}

// Those real servers send and nobody reads, and some there are not (yet).
const STRANGERS = [67, 60, 47, 53, 52, 66, 200, 1000, 20000];
function sprinkled(parts, rng) {
  const stranger = () => ({ type: STRANGERS[rng(0, STRANGERS.length - 1)], payload: [digest("stranger", rng(0, 1e9)).subarray(0, rng(0, 32))] });
  return [...parts.flatMap((p) => [stranger(), p]), stranger()];
}

/** Part 35: how long to wait, and the cookie, with fields in it that only this server knows. */
function policyPart(server, entry, session, wanted, wait) {
  const mark = session.number * 100_000 + session.replies;
  const formats = Object.fromEntries(wanted.map((format) => [`${kindOf(format)}Fmt`, idOf(format)]));
  const bytes = Buffer.concat([encode(P.PlaybackCookie, { resolution: 999999, field2: mark, ...formats }), field(5, 300 + session.replies), field(12, digest("cookie", mark)), field(1001, `s${session.number}`)]);
  const policy = encode(P.NextRequestPolicy, { targetAudioReadaheadMs: server.seconds * 1000, targetVideoReadaheadMs: server.seconds * 1000, backoffTimeMs: wait, videoId: session.clip.videoId });
  const done = (reply) => {
    Object.assign(reply, { cookie: bytes, wait });
    session.given.push({ bytes, mark, n: entry.n });
  };
  // Field 7 by hand: the library would take the cookie apart and lose half of it.
  return { type: PART.NEXT_REQUEST_POLICY, payload: [Buffer.concat([policy, field(7, bytes)])], done };
}

/** Parts 57 and 59: what the client has to send back from now on. */
function contextParts({ context, contextPolicy: policy }, session, advert) {
  const state = new Map(session.contexts.at(-1));
  const change = (type, what) => state.set(type, { value: null, active: false, ...state.get(type), ...what });
  const parts = [];
  /** Each part counts as soon as it is out, also when the reply breaks off before the next one. */
  const add = (type, bytes) => {
    const now = new Map(state);
    parts.push({ type, payload: [bytes], done: (reply) => (reply.contexts = now) });
  };
  const update = ({ type, value: given, sendByDefault, writePolicy }) => {
    const value = typeof given === "string" ? Buffer.from(given) : given;
    const kept = writePolicy === P.SabrContextWritePolicy.KEEP_EXISTING && state.get(type)?.value;
    if (!kept) change(type, { value, ...(sendByDefault && { active: true }) });
    add(PART.SABR_CONTEXT_UPDATE, encode(P.SabrContextUpdate, { type, scope: 4, value, sendByDefault, writePolicy }));
  };
  if (advert) update({ type: 5, value: Buffer.concat([digest("advert", session.number, session.replies), Buffer.from([0, 255, 128])]), sendByDefault: true, writePolicy: 1 });
  if (context) update(context);
  if (policy) {
    for (const type of policy.start) change(type, { active: true });
    for (const type of policy.stop) change(type, { active: false });
    for (const type of policy.discard) change(type, { value: null });
    add(PART.SABR_CONTEXT_SENDING_POLICY, encode(P.SabrContextSendingPolicy, { startPolicy: policy.start, stopPolicy: policy.stop, discardPolicy: policy.discard }));
  }
  return parts;
}

/** Another address for the same video, on the host the request came to or on another one. */
function redirectPart(entry, { host }) {
  const url = new URL(entry.url);
  if (host) {
    const away = url.hostname.endsWith(".googlevideo.com") ? "rr4---sn-other.googlevideo.com" : url.hostname === "localhost" ? "127.0.0.1" : "localhost";
    url.hostname = host === true ? away : host;
  }
  url.searchParams.delete("rn");
  url.searchParams.set("redirect_counter", entry.address.hops + 1);
  const address = { host: url.host, hops: entry.address.hops + 1 };
  return { type: PART.SABR_REDIRECT, payload: [encode(P.SabrRedirect, { url: url.href })], done: (reply) => (reply.address = address) };
}

const statusPart = (status) => ({ type: PART.STREAM_PROTECTION_STATUS, payload: [encode(P.StreamProtectionStatus, { status, maxRetries: status === 3 ? 5 : 0 })] });
const errorPart = (type, code) => ({ type: PART.SABR_ERROR, payload: [encode(P.SabrError, { type, code })] });

/** An ordinary reply: the head, then media, unless there is a reason to send none. */
function replyParts(context, rng) {
  const { server, events, entry, session, request, clip, wanted } = context;
  const { ms, replies } = { ms: 2000, replies: 1, ...(typeof server.adWait === "number" ? { ms: server.adWait } : server.adWait) };
  const advert = server.adWait !== null && server.adWait !== false && session.replies < replies;
  session.replies++;
  const { media, held } = advert || events.refuse ? { media: [], held: 0 } : choose(context);
  const startup = isStartup(server, request, clip);
  const policy = policyPart(server, entry, session, wanted, advert ? ms : server.backoff);
  if (held && !media.length && server.silentAfter !== null) return [policy];
  const over = startup && held > 0 && !media.length;
  const status = events.refuse ? 3 : over ? server.startupEnds : startup ? server.startupStatus : events.pending ? 2 : 1;
  const head = [statusPart(status), ...contextParts(events, session, advert), ...(events.redirect ? [redirectPart(entry, events.redirect)] : [])];
  entry.protection = status;
  const parts = [...head, ...mediaParts(server, session, media, clip, rng)];
  return server.policyLast ? [...parts, policy] : [policy, ...parts];
}

// --- Sending ------------------------------------------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Resolves with the first of these events, after `ms`, or when the client is gone. */
const until = (res, { events = [], ms = Infinity }) =>
  new Promise((resolve) => {
    if (res.destroyed) return resolve();
    const all = [...events, "close"];
    const timer = Number.isFinite(ms) ? setTimeout(done, ms) : null;
    for (const name of all) res.on(name, done);
    function done() {
      clearTimeout(timer);
      for (const name of all) res.off(name, done);
      resolve();
    }
  });

/** Where a reply breaks off: behind a part, or in the middle of its n-th segment (of the reply if it has none); 0 is its first part. */
function placeIn(parts, sizes, { segment: n, after = null }) {
  const behind = after === null ? -1 : parts.findIndex((p) => p.type === after);
  if (behind >= 0) return sizes.slice(0, behind + 1).reduce((a, b) => a + b, 0);
  if (n === 0) return sizes[0] >> 1;
  const segments = [...new Set(parts.filter((p) => p.segment?.number > 0).map((p) => p.segment))];
  const segment = segments[Math.min(n, segments.length) - 1];
  const own = parts.map((p, i) => i).filter((i) => (segment ? parts[i].segment === segment && parts[i].type === PART.MEDIA : true));
  const middle = own[own.length >> 1];
  return sizes.slice(0, middle).reduce((a, b) => a + b, 0) + (sizes[middle] >> 1);
}

/** The line that all replies share. */
function pacer(server) {
  let free = 0; // when it is free again
  let busy = 0; // how many replies are on it
  return {
    start() {
      if (busy++ === 0) free = Math.max(free, performance.now()); // an idle line saves nothing up
    },
    stop: () => busy--,
    /** Resolves when these bytes are through. */
    async through(bytes) {
      if (!Number.isFinite(server.mbps)) return;
      const now = performance.now();
      // Timers oversleep, and a lot on a busy PC. That is made up for, but not what a slow client loses.
      free = Math.max(free, now - 250) + (bytes * 8) / (server.mbps * 1000);
      if (free - now > 4) await sleep(free - now);
    },
  };
}

/** A segment in words: "134:init", "140 (Urdu):3", "248:2 of another video". */
const told = ({ label, number, videoId, compression }) => `${nameOf(label)}:${number || "init"}${videoId ? " of another video" : ""}${compression ? " compressed" : ""}`;

/** Sends the parts, and marks each as done once all its bytes are out. Returns how it ended. */
async function transmit({ server, events: { cut, stall }, entry, res, parts, reply, rng, pace }) {
  const bytes = parts.map((p) => part(p.type, ...p.payload));
  const sizes = bytes.map((chunks) => chunks.reduce((sum, c) => sum + c.length, 0));
  const total = sizes.reduce((a, b) => a + b, 0);
  const cutAt = cut ? placeIn(parts, sizes, cut) : Infinity;
  const stallAt = stall?.segment ? placeIn(parts, sizes, stall) : Infinity;
  const take = dispenser(bytes.flat());
  const slow = Number.isFinite(server.mbps) ? Math.max(1400, Math.round(server.mbps * 2500)) : 65536; // 20 ms of the line
  let at = 0;
  let next = 0; // the first part that is not out yet
  let edge = sizes[0]; // where it ends
  let flushed; // the last write has left this process
  for (;;) {
    if (at === stallAt) {
      entry.ended = "stalled";
      await until(res, { ms: stall.ms });
      if (res.destroyed) return "stalled";
      entry.ended = null; // only a pause
    }
    if (res.destroyed) return "client left";
    if (at === cutAt) {
      await Promise.race([flushed, until(res, {})]);
      return cut.clean ? "cut, cleanly" : "cut";
    }
    if (at === total) return "whole";
    let size = server.writeBytes ? rng(...server.writeBytes) : slow;
    // Every other time right behind the next part's first byte or two: inside its type and size.
    if (server.writeBytes && rng(0, 1)) size = Math.min(size, edge - at + rng(1, 2));
    const stops = [total, cutAt, stallAt].filter((stop) => stop > at);
    const data = take(Math.max(1, Math.min(size, ...stops.map((stop) => stop - at))));
    await pace.through(data.length);
    if (res.destroyed) return "client left";
    let room;
    flushed = new Promise((resolve) => (room = res.write(data, resolve)));
    if (!room) await until(res, { events: ["drain"] });
    if (server.writeBytes) await new Promise(setImmediate); // or Node puts them back together
    at += data.length;
    entry.bytes = at;
    for (; next < parts.length && edge <= at; edge += sizes[++next] ?? 0) {
      const { type, segment, done } = parts[next];
      entry.parts.push(type);
      if (type === PART.MEDIA_END) entry.segments.push(told(segment));
      done?.(reply);
    }
  }
}

/** As far as is known: the origin is echoed, and these headers may be read. */
const cors = (server, req) =>
  server.cors && {
    ...{ "access-control-allow-origin": req.headers.origin ?? "*", "access-control-allow-credentials": "true", "timing-allow-origin": req.headers.origin ?? "*", vary: "Origin" },
    "access-control-expose-headers": "Client-Protocol, Content-Length, Content-Type, X-Bandwidth-Est, X-Bandwidth-Est2, X-Bandwidth-Est3, X-Bandwidth-App-Limited, X-Bandwidth-Est-App-Limited, X-Bandwidth-Est-Comp, X-Bandwidth-Avg, X-Head-Seqnum, X-Head-Time-Sec, X-Head-Time-Millis, X-Response-Itag, X-Segment-Lmt, X-Sequence-Num, X-Walltime-Ms",
    "cross-origin-resource-policy": "cross-origin",
  };
const PLAIN = { "x-content-type-options": "nosniff", server: "gvs 1.0" };

// --- The server ------------------------------------------------------------------------------------------

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

/** The address the client meant: behind server.fetch it is not the one the request came to. */
function addressIn(req) {
  const far = req.headers["x-stand-in-host"];
  return new URL(req.url, far ? `https://${far}` : `${req.socket.encrypted ? "https" : "http"}://${req.headers.host}`);
}

/**
 * The server without a port of its own: `handle(req, res, body)` answers one
 * request of any http or https server (`body` only if that has read it).
 * `problems` has a sentence for every rule that was broken, and `log` an entry
 * for every request, written as it goes on: when a client has a reply's end,
 * the entry is complete. `idle()` waits until no request is being answered,
 * which is for clients that left. All OPTIONS are properties.
 */
export const sabr = (options) => create(options);

function create(options = {}, own = {}) {
  const unknown = Object.keys(options).filter((name) => !Object.hasOwn(OPTIONS, name));
  if (unknown.length) throw new Error(`The SABR server has no option ${unknown.join(", ")}`);
  for (const name of Object.keys(EVENTS)) settingsOf(name, options[name]); // so that a misspelt setting shows here
  const running = new Set();
  const server = {
    ...OPTIONS,
    ...options,
    ...own,
    log: [],
    problems: [],
    sessions: [],
    usedUp: new Set(), // addresses that part 46 has ended
    preflights: 0, // OPTIONS requests, which are not in the log
    story: () => server.log.map(line).join("\n"),
    handle(req, res, body) {
      const job = handle(server, { req, res, body, pace }).finally(() => running.delete(job));
      running.add(job);
      return job;
    },
    async idle() {
      while (running.size) await Promise.all(running);
    },
  };
  const pace = pacer(server);
  return Object.seal(server); // so that a misspelt option is an error, not a silence
}

async function handle(server, { req, res, body, pace }) {
  if (req.method === "OPTIONS") {
    server.preflights++;
    return void res.writeHead(204, { ...cors(server, req), "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": req.headers["access-control-request-headers"] ?? "content-type", "access-control-max-age": "86400" }).end();
  }
  body ??= await readBody(req).catch(() => null);
  if (!body) return void res.destroy(); // it left before it had said anything
  const url = addressIn(req);
  const query = url.searchParams;
  // Every answer of the site has another `ei`; an address a test made up may have none.
  const address = { host: url.host, hops: Number(query.get("redirect_counter") ?? 0), visit: query.get("ei") ?? `${query.get("id")} ${query.get("expire")}` };
  const entry = {
    ...{ n: server.log.length + 1, at: performance.now(), url: url.href, address, headers: req.headers, rn: query.has("rn") ? Number(query.get("rn")) : null },
    ...{ session: null, nth: 0, clip: null, request: null, problems: [], broke: [] },
    ...{ status: 0, protection: null, parts: [], segments: [], bytes: 0, ended: null, took: 0 },
  };
  server.log.push(entry);
  const note = (rule, problem) => {
    if (!entry.broke.includes(rule)) entry.broke.push(rule);
    entry.problems.push(problem);
    server.problems.push(`#${entry.n} ${rule}: ${problem}`);
  };
  /** The last thing to say about this request, before the client can know that it is over. */
  const conclude = (ended, status = res.statusCode) => Object.assign(entry, { ended, status, took: performance.now() - entry.at });
  const fail = async (status, headers = {}, ended = `HTTP ${status}`) => {
    conclude(ended, status);
    res.writeHead(status, { ...PLAIN, ...cors(server, req), ...headers }).end();
    if (!res.writableFinished) await until(res, { events: ["finish"] });
  };
  try {
    if (server.delay) await sleep(server.delay);
    await answer({ server, req, res, body, entry, query, note, conclude, fail, pace });
  } catch (error) {
    // A mistake in a test's options, or in this file: never silent.
    note("server", error.stack);
    conclude("server error", 500);
    if (!res.headersSent) res.writeHead(500);
    res.destroy();
  }
}

/** Finds out who is asking for what, and whether they may. */
async function answer(job) {
  const { server, req, body, entry, query, note, fail } = job;
  const clip = knownClips().find((c) => [addressId(c), `o-${c.videoId}`].includes(query.get("id")));
  if (req.method !== "POST" || !clip) {
    note("address", clip ? `the method is ${req.method}, not POST` : `id=${query.get("id")} is no clip's address`);
    return fail(clip ? 405 : 403);
  }
  entry.clip = clip.name;
  try {
    entry.request = P.VideoPlaybackAbrRequest.decode(body);
    fieldsOf(body); // the library lets some broken ones pass
  } catch (error) {
    note("body", `this is no VideoPlaybackAbrRequest: ${error.message}`);
    return fail(400);
  }

  const { request, address } = entry;
  const session = sessionOf(server, clip, request, entry);
  if (session.open) settle(session, session.open); // the client did not wait for the end of it
  if (session.visit === null) Object.assign(session, { visit: address.visit, addresses: [address] }); // its first request
  entry.session = session.number;
  entry.nth = session.requests + 1;
  const ranges = rangesOf(request);
  const context = { server, entry, query, address, request, body, clip, session, ranges, wanted: wantedOf(request, clip, ranges) };
  for (const [rule, check] of Object.entries(RULES)) for (const problem of check(context)) note(rule, problem);
  session.requests++;
  const forgiven = server.lenient === true || (Array.isArray(server.lenient) && entry.broke.every((rule) => server.lenient.includes(rule)));
  const refused = entry.broke.length > 0 && !forgiven;
  // Smaller than the last one only at a new address, where a client may count from 0 again.
  if (!entry.broke.includes("rn") || (forgiven && entry.rn > (session.rn ?? -1))) session.rn = entry.rn;

  const events = (context.events = eventsOf(server, entry));
  if (events.fail) return fail(events.fail.status, events.fail.headers);
  if (forged(query) && !forgiven) return fail(403);
  if (query.has("sig") && query.get("expire") * 1000 < Date.now()) return fail(403, {}, "HTTP 403: expired");
  const rng = random(server.seed * 1009 + entry.n); // every reply has its own, whatever came before
  const reply = { cookie: null, contexts: null, address: null, wait: 0, out: [], spoiled: false, ended: false, settled: false };
  let parts;
  if (refused) parts = [errorPart(request.preferredAudioFormatIds.length ? "sabr.malformed_config" : "sabr.no_audio_selected", 2)];
  else {
    narrow(session, context);
    parts = plan(context, rng);
    reply.spoiled = SPOILERS.some((name) => events[name]);
  }
  await send(job, { events, session, reply, rng, refused, parts: server.unknownParts ? sprinkled(parts, rng) : parts });
}

/** After these nobody can say what the client made of the reply. */
const SPOILERS = ["cut", "stall", "foreign", "wrongVideo", "twice", "hole", "gzip"];

/** The parts of a reply to a good request. */
function plan(context, rng) {
  const { server, entry, session, request } = context;
  const { redirect, reload, sabrError: error } = context.events;
  Object.assign(session, { playerTime: Number(request.clientAbrState?.playerTimeMs ?? 0), waitUntil: 0 });
  if (redirect && !redirect.media) return [redirectPart(entry, redirect)];
  if (reload) {
    server.usedUp.add(entry.address.visit);
    return [{ type: PART.RELOAD_PLAYER_RESPONSE, payload: [encode(P.ReloadPlaybackContext, { reloadPlaybackParams: { token: `reload-${entry.n}` } })] }];
  }
  return error ? [errorPart(error.type, error.code)] : replyParts(context, rng);
}

async function send({ server, req, res, entry, conclude, pace }, { events, session, reply, parts, rng, refused }) {
  if (events.stall?.segment === 0) {
    entry.ended = "stalled";
    await until(res, { ms: events.stall.ms });
    if (res.destroyed) return conclude("stalled", 0);
    entry.ended = null;
  }
  session.open = reply;
  res.writeHead(200, { ...PLAIN, ...cors(server, req), "content-type": "application/vnd.yt-ump", "cache-control": "no-cache, no-store, must-revalidate" });
  res.socket?.setNoDelay(true);
  entry.status = 200;
  pace.start();
  try {
    const ended = await transmit({ server, events, entry, res, parts, reply, rng, pace });
    conclude(refused ? "refused" : ended);
    if (ended === "cut") res.destroy();
    else if (!res.destroyed) {
      reply.ended = true; // the client may ask again before this server hears that all has left
      res.end();
      if (!res.writableFinished) await until(res, { events: ["finish"] });
    }
  } finally {
    pace.stop();
    settle(session, reply);
    if (session.open === reply) session.open = null;
  }
}

/** One line about a request, for reading a failed test. */
function line({ n, session, nth, clip, rn, request, broke, status, parts, segments, ended, took }) {
  const has = request?.bufferedRanges.map((r) => `${r.formatId?.itag}:${r.startSegmentIndex}-${r.endSegmentIndex}`).join(" ");
  const others = parts.filter((type) => ![PART.MEDIA_HEADER, PART.MEDIA, PART.MEDIA_END].includes(type));
  return `#${n} ${clip} session ${session}.${nth} rn=${rn} at ${request?.clientAbrState?.playerTimeMs ?? "?"} ms, has ${has || "nothing"} -> ${status} ${ended ? `${ended} in ${Math.round(took)} ms` : "still going"}: ${[...others, ...segments].join(" ")}${broke.length ? ` BROKE ${broke.join(", ")}` : ""}`;
}

const { fetch: network } = globalThis; // a test may put a server's fetch in its place

/**
 * The same with a port of its own on this machine: `base` is its address, and
 * `fetch` goes there whatever googlevideo host it is given (the log shows it).
 */
export async function serveSabr(options = {}) {
  const listener = http.createServer((req, res) => server.handle(req, res));
  await new Promise((done) => listener.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${listener.address().port}`;
  const server = create(options, {
    base,
    fetch(address, init = {}) {
      const url = new URL(address);
      if (!url.hostname.endsWith(".googlevideo.com")) return network(url, init);
      const headers = new Headers(init.headers);
      headers.set("x-stand-in-host", url.host);
      return network(new URL(url.pathname + url.search, base), { ...init, headers });
    },
    close: () => new Promise((done) => (listener.close(done), listener.closeAllConnections())),
  });
  return server;
}
