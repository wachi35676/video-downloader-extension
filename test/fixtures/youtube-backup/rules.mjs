// What a client may ask of the media server, rule by rule. A rule looks at one
// request and says, in words, what is wrong with it.
//
// The server never knows for sure what arrived. After a reply that broke off,
// a client may be in several states: with the new cookie or still with the old
// one, with some of the segments or none. So a session holds every state that
// is possible, and the client's next request tells which one it is.

import * as P from "googlevideo/protos";
import { segmentsOf } from "./clips.mjs";
import { cpnOf, forged, leaks, tokensOf } from "./player-request.mjs";
import { sameBytes } from "./wire.mjs";

/** Rounding: times come in milliseconds, but segments are cut in finer units. */
const TOLERANCE = 2;
/** A range this long is a client's way to say "never send me this track at all". */
const FOREVER = 2 ** 31 - 1;

export const keyOf = ({ itag, lastModified, xtags }) => `${itag}/${lastModified}/${xtags ?? ""}`;
export const kindOf = (format) => format.mimeType.split("/")[0];
/** A format in words: 134, or 140 (Urdu), or 140 (compressed). */
export function nameOf({ itag, audioTrack, isDrc, isVb }) {
  const notes = [audioTrack?.displayName, isDrc && "compressed", isVb && "boosted"].filter(Boolean);
  return `${itag}${notes.length ? ` (${notes.join(", ")})` : ""}`;
}
const near = (a, b) => Math.abs(a - b) <= TOLERANCE;
const numbers = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

// --- What a request says ---------------------------------------------------------------

/** Its ranges, in plain numbers. */
export const rangesOf = (request) =>
  request.bufferedRanges.map(({ formatId, startTimeMs, durationMs, startSegmentIndex, endSegmentIndex, timeRange }) => {
    const range = { key: formatId ? keyOf(formatId) : "", itag: formatId?.itag, startMs: Number(startTimeMs), endMs: Number(startTimeMs) + Number(durationMs), first: startSegmentIndex, last: endSegmentIndex, timeRange };
    return { ...range, whole: range.startMs === 0 && range.endMs >= FOREVER };
  });

/** Is this segment inside one of the ranges? By time, which is right even where a client miscounts. */
export const covered = (ranges, key, segment) => ranges.some((r) => r.key === key && r.startMs <= segment.startMs + TOLERANCE && r.endMs >= segment.startMs + segment.durationMs - TOLERANCE);

/** The formats it wants to have: a picture, a sound, or both. */
export function wantedOf(request, clip, ranges) {
  const soundOnly = request.clientAbrState?.enabledTrackTypesBitfield === 1;
  const asked = (soundOnly ? [] : request.preferredVideoFormatIds).concat(request.preferredAudioFormatIds).map(keyOf);
  const never = ranges.filter((r) => r.whole).map((r) => r.key);
  const good = clip.formats.filter((f) => f.file && asked.includes(keyOf(f)) && !never.includes(keyOf(f)));
  return ["video", "audio"].flatMap((kind) => good.find((f) => kindOf(f) === kind) ?? []);
}

/** The segments a client has: those it surely got, and of the others those it says it has. */
export function heldBy(session, format, ranges) {
  const { segments } = segmentsOf(format);
  const track = session.tracks.get(keyOf(format));
  return new Set(segments.filter((s) => track?.segments.get(s.number) === "sure" || (track?.segments.has(s.number) && covered(ranges, keyOf(format), s))).map((s) => s.number));
}

/** How far it can play before something is missing: the first gap in any track that is not finished. */
function playableUntil(session, formats, ranges) {
  const ends = formats.map((format) => {
    const { segments } = segmentsOf(format);
    const held = heldBy(session, format, ranges);
    const gap = segments.find((s) => !held.has(s.number));
    const last = segments.at(-1);
    return { finished: !gap, ms: gap ? gap.startMs : last.startMs + last.durationMs };
  });
  const open = ends.filter((e) => !e.finished);
  return open.length ? Math.min(...open.map((e) => e.ms)) : Math.max(0, ...ends.map((e) => e.ms));
}

export const tokenOf = (request, clip) => Object.entries(tokensOf(clip)).find(([, token]) => sameBytes(token, request.streamerContext?.poToken ?? new Uint8Array(0)))?.[0] ?? null;

/** The number that every cookie of this server has in a field the library knows, so that a rewritten one is recognised. */
export function markOf(cookie) {
  try {
    return P.PlaybackCookie.decode(cookie).field2;
  } catch {
    return 0;
  }
}

/** What does not fit between the contexts a request brings and one state the client may be in. */
function* misfits(state, { sabrContexts = [], unsentSabrContexts = [] } = {}) {
  for (const [type, { value, active }] of state) {
    const sent = sabrContexts.filter((c) => c.type === type);
    const due = active && value;
    if (due && !sent.length) yield `context ${type} has to be sent back and is missing`;
    else if (!due && sent.length) yield `context ${type} is sent although it should not be`;
    else if (sent.length > 1) yield `context ${type} is there ${sent.length} times`;
    else if (due && !sameBytes(sent[0].value, value)) yield `context ${type} is not the one that was given last`;
  }
  for (const { type } of sabrContexts) if (!state.has(type)) yield `context ${type} was never given to this client`;
  for (const type of unsentSabrContexts) {
    if (!state.has(type)) yield `19.6 lists context ${type}, which was never given to this client`;
    else if (sabrContexts.some((c) => c.type === type)) yield `context ${type} is sent and listed as not sent`;
  }
}
/** The state among those possible that fits the request, or undefined. */
export const fittingContexts = (session, request, address) => [...session.contexts, ...(moved(session, address) ? [new Map()] : [])].find((state) => misfits(state, request.streamerContext).next().done);

/**
 * Does this come to another address than before, one the site gave later (after
 * part 46, or when the first one had expired)? Then the client may go on where
 * it was, or without what it was given at the old one, with numbers from 0.
 */
export const moved = (session, address) => session.visit !== null && session.visit !== address.visit;

// --- The rules ----------------------------------------------------------------------------

export const RULES = {
  // YouTube's own player names no types at all, and other clients name these.
  *headers({ entry }) {
    const { "content-type": type, accept = "*/*" } = entry.headers;
    if (type && type !== "application/x-protobuf") yield `content-type is ${type}, not application/x-protobuf`;
    if (accept !== "*/*" && accept !== "application/vnd.yt-ump") yield `accept is ${accept}, not application/vnd.yt-ump`;
  },

  *address({ server, query, address, session }) {
    const trouble = forged(query);
    if (trouble) yield trouble;
    if (query.get("sabr") !== "1") yield "the address has no sabr=1";
    if (server.usedUp.has(address.visit)) yield "this address is used up: part 46 asked for a new one";
    if (moved(session, address)) return;
    const right = session.addresses.find((a) => a.hops === address.hops);
    if (!right) yield `goes to the old address after a redirect to ${session.addresses.at(-1).host}`;
    else if (right.host !== address.host && !query.has("fallback_count")) yield `goes to ${address.host} instead of ${right.host}`;
  },

  *rn({ entry: { rn }, address, session }) {
    const first = rn === 0 || rn === 1;
    if (!Number.isInteger(rn)) yield rn === null ? "rn is missing" : "rn is no number";
    else if (session.rn === null) {
      if (!first) yield `a session begins with rn 0 or 1, not ${rn}`;
    } else if (rn <= session.rn && !(first && moved(session, address))) yield `rn does not count up: ${rn} after ${session.rn}`;
  },

  *config({ request, clip }) {
    const { videoPlaybackUstreamerConfig: config } = request;
    if (!config.length) yield "there is no ustreamer config";
    else if (!sameBytes(config, clip.config)) yield `the ustreamer config (${config.length} bytes) is not this video's`;
  },

  *client({ request }) {
    const { clientName, clientVersion } = request.streamerContext?.clientInfo ?? {};
    if (!clientName || !clientVersion) yield "clientInfo (19.1) is missing, or has no name or version";
  },

  // None at all is fine for a start: the player's own first request has none.
  *token({ request, clip }) {
    const { length = 0 } = request.streamerContext?.poToken ?? {};
    if (length && !tokenOf(request, clip)) yield `the token (${length} bytes) is neither this video's real one nor its start-up one`;
  },

  *choice({ request, ranges }) {
    const { preferredVideoFormatIds: video, preferredAudioFormatIds: audio, preferredSubtitleFormatIds: text } = request;
    const tracks = request.clientAbrState?.enabledTrackTypesBitfield ?? 0;
    if (![0, 1, 3].includes(tracks)) yield `enabledTrackTypesBitfield is ${tracks}: 0 and 3 are sound and picture, 1 is sound; there is no picture alone`;
    if (audio.length !== 1) yield `there are ${audio.length} preferred sound formats, not 1`;
    // A sound download may name a picture format as well, if it marks it as "never send me this".
    const unwanted = video.length === 1 && ranges.some((r) => r.whole && r.key === keyOf(video[0]));
    if (tracks === 1 ? video.length && !unwanted : video.length !== 1) yield `there are ${video.length} preferred picture formats, not ${tracks === 1 ? 0 : 1}`;
    if (text.length) yield "there are preferred subtitles";
  },

  *format({ request, clip }) {
    for (const [kind, ids] of [["video", request.preferredVideoFormatIds], ["audio", request.preferredAudioFormatIds]]) {
      for (const id of ids) {
        const format = clip.formats.find((f) => keyOf(f) === keyOf(id));
        const like = clip.formats.find((f) => f.itag === id.itag);
        if (!format) yield like ? `${id.itag} is there, but with another ${like.lastModified === id.lastModified ? "xtags" : "lastModified"}` : `this video has no format ${id.itag}`;
        else if (kindOf(format) !== kind) yield `${nameOf(format)} is not ${kind}`;
        else if (!format.file) yield `${nameOf(format)} is listed, but this stand-in has no file for it`;
      }
    }
  },

  // yt-dlp sets 1.46 (and 1.76, for boosted voices) whatever the track: only leaving it out can be wrong.
  *track({ request, clip }) {
    const { audioTrackId, drcEnabled } = request.clientAbrState ?? {};
    const audio = clip.formats.find((f) => request.preferredAudioFormatIds.some((id) => keyOf(id) === keyOf(f)));
    if (audioTrackId && audio && audioTrackId !== audio.audioTrack?.id) yield `1.69 names the sound track ${audioTrackId}, but the format asked for is ${nameOf(audio)}`;
    if (audio?.isDrc && !drcEnabled) yield `drcEnabled (1.46) is not set, and ${nameOf(audio)} needs it`;
  },

  // yt-dlp's authors saw the server go by these and no longer by the preferred formats. Others send
  // them all the same: googlevideo since version 5 (for the chosen formats only), eiler2005 the page's.
  *capabilities({ request }) {
    if (request.clientAbrState?.mediaCapabilities) yield "mediaCapabilities (1.38) are there: they may overrule the preferred formats";
  },

  *init({ request, clip, wanted, session, ranges }) {
    const named = request.selectedFormatIds.map(keyOf);
    for (const key of new Set(named)) {
      const format = clip.formats.find((f) => keyOf(f) === key);
      if (ranges.some((r) => r.whole && r.key === key)) continue;
      if (!session.tracks.get(key)?.init) yield `field 2 names ${format ? nameOf(format) : key}, whose init segment was never sent whole`;
    }
    if (new Set(named).size < named.length) yield "field 2 names a format twice";
    for (const format of wanted) {
      if (session.tracks.get(keyOf(format))?.init === "sure" && !named.includes(keyOf(format))) yield `field 2 leaves out ${nameOf(format)}, whose init segment the client has`;
    }
  },

  *ranges({ wanted, session, ranges }) {
    const seen = new Map();
    for (const range of ranges.filter((r) => !r.whole)) {
      const format = wanted.find((f) => keyOf(f) === range.key);
      if (!format) {
        yield `there is a range for ${range.itag}, which is not asked for`;
        continue;
      }
      const { first, last } = range;
      const total = segmentsOf(format).segments.length;
      if (first < 1 || last < first || last > total) {
        yield `the range ${first} to ${last} of ${nameOf(format)} is impossible: there are segments 1 to ${total}`;
        continue;
      }
      const sent = session.tracks.get(range.key)?.segments ?? new Map();
      const never = numbers(first, last).filter((n) => !sent.has(n));
      if (never.length) yield `the range ${first} to ${last} of ${nameOf(format)} covers ${never.join(", ")}, never sent whole`;
      const taken = seen.get(range.key) ?? new Set();
      if (numbers(first, last).some((n) => taken.has(n))) yield `the ranges of ${nameOf(format)} overlap`;
      seen.set(range.key, new Set([...taken, ...numbers(first, last)]));
    }
    for (const format of wanted) {
      const sure = [...(session.tracks.get(keyOf(format))?.segments ?? [])].filter(([, state]) => state === "sure").map(([n]) => n);
      const forgotten = sure.filter((n) => !seen.get(keyOf(format))?.has(n));
      if (forgotten.length) yield `the ranges of ${nameOf(format)} leave out ${forgotten.join(", ")}, which the client has`;
    }
  },

  *times({ wanted, ranges }) {
    for (const range of ranges.filter((r) => !r.whole)) {
      const format = wanted.find((f) => keyOf(f) === range.key);
      const segments = format ? segmentsOf(format).segments : [];
      const first = segments[range.first - 1];
      const last = segments[range.last - 1];
      const which = `the range ${range.first} to ${range.last} of ${range.itag}`;
      if (first && !near(range.startMs, first.startMs)) yield `${which} starts at ${range.startMs} ms, not ${first.startMs}`;
      if (first && last && !near(range.endMs - range.startMs, last.startMs + last.durationMs - first.startMs)) yield `${which} lasts ${range.endMs - range.startMs} ms, not ${last.startMs + last.durationMs - first.startMs}`;
      const { startTicks, durationTicks, timescale } = range.timeRange ?? {};
      if (!timescale) yield `${which} has no timeRange, or one without a timescale`;
      else if (!near((startTicks * 1000) / timescale, range.startMs) || !near((durationTicks * 1000) / timescale, range.endMs - range.startMs)) yield `${which} has a timeRange that says otherwise (${startTicks} and ${durationTicks} at ${timescale})`;
    }
  },

  *cookie({ request, address, session }) {
    const cookie = request.streamerContext?.playbackCookie ?? new Uint8Array(0);
    if (session.cookies.some((c) => (c ? sameBytes(c, cookie) : !cookie.length)) || (!cookie.length && moved(session, address))) return;
    const newest = session.given.at(-1);
    const old = session.given.find((g) => sameBytes(g.bytes, cookie));
    if (!cookie.length) yield `the cookie is missing: the newest one came with reply #${newest.n}`;
    else if (old) yield `the cookie is the one from reply #${old.n}, not the newest one (#${newest.n})`;
    else if (!newest) yield "a session begins without a cookie, and this one never came from this server";
    else if (markOf(cookie) !== newest.mark) yield "the cookie never came from this server";
    else if (cookie.length === newest.bytes.length) yield "the cookie was changed on the way";
    else yield `the cookie was taken apart and put together again: ${newest.bytes.length} bytes went out, ${cookie.length} came back`;
  },

  *contexts({ request, address, session }) {
    if (!fittingContexts(session, request, address)) yield* misfits(session.contexts.at(-1), request.streamerContext);
  },

  *time({ request, wanted, session, ranges }) {
    const time = Number(request.clientAbrState?.playerTimeMs ?? 0);
    const until = playableUntil(session, wanted, ranges);
    if (wanted.length && time > until + TOLERANCE) yield session.requests ? `the player time is ${time} ms, but there is a gap at ${until} ms` : `a session begins at 0, not at ${time} ms`;
    if (time < session.playerTime - TOLERANCE) yield `the player time runs backwards: ${time} ms after ${session.playerTime}`;
    if (Number(request.playerTimeMs) && Number(request.playerTimeMs) !== time) yield `field 4 says ${request.playerTimeMs} ms, 1.28 says ${time}`;
  },

  *backoff({ entry, session }) {
    // Timers of a client may fire a moment early.
    const early = Math.round(session.waitUntil - entry.at);
    if (early > 5) yield `this comes ${early} ms before the wait is over`;
  },

  // On its own, because nobody knows that it does any harm: eiler2005's client keeps the page's whole address.
  *cpn({ clip, query }) {
    if (query.get("cpn") === cpnOf(clip)) yield "the address still has the page's own cpn, the name of its playback";
  },

  *leak({ clip, body }) {
    const found = leaks(clip, body);
    if (found.length) yield `there are pieces of the page's own playback in it: ${found.join(", ")}`;
  },
};
