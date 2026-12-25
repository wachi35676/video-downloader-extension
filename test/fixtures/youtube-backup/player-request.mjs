// What YouTube's own player would send while somebody watches one of the
// clips: the address with its signature, the token, and a body full of that
// player's own playback. Whoever starts a download of its own from it needs
// three things (config, client, token) and has to leave all the rest.

import { createHash } from "node:crypto";
import * as P from "googlevideo/protos";
import { encode, field, fieldsOf, messageIn, sameBytes } from "./wire.mjs";

const digest = (...words) => createHash("sha256").update(words.join(" ")).digest();
const word = (length, ...words) => digest(...words).toString("base64url").slice(0, length);
/** As many bytes as wanted, the same ones every time, and none of them text. */
const noise = (length, ...words) => Buffer.concat(Array.from({ length: Math.ceil(length / 32) }, (_, i) => digest(...words, i))).subarray(0, length);

export const idOf = ({ itag, lastModified, xtags = "" }) => ({ itag, lastModified, xtags });

// --- Tokens ----------------------------------------------------------------------

/** Good for this one video: the real token, and the short one a player starts with. */
export const tokensOf = ({ videoId }) => ({
  real: new Uint8Array(Buffer.concat([Buffer.from([0x32, 0x76]), noise(118, "real token", videoId)])),
  startup: new Uint8Array(Buffer.concat([Buffer.from([0x22, 0x13]), noise(19, "start-up token", videoId)])),
});

// --- Addresses ---------------------------------------------------------------------

const SIGNED = ["expire", "ei", "ip", "id", "source", "requiressl", "vprv", "svpuc", "ns", "rqh"];
const signature = (query) => word(43, "signature", ...SIGNED.map((name) => query.get(name)));
const unscrambled = (query) => word(14, "n", query.get("id"), query.get("ei"));
/** The video in an address: nothing there tells which one it is, as in real ones. */
export const addressId = ({ videoId }) => `o-${word(43, "id", videoId)}`;

/**
 * Where a video is served from. `visit`: with another number it is the site's
 * next answer for the same video, so another address (after a reload, or when
 * the first one has expired). `expiresIn`: seconds.
 */
export function addressOf(clip, { host = "rr1---sn-test.googlevideo.com", visit = 1, expiresIn = 6 * 3600 } = {}) {
  const url = new URL(`https://${host}/videoplayback`);
  const put = (values) => Object.entries(values).forEach(([name, value]) => url.searchParams.set(name, value));
  put({ expire: Math.floor(Date.now() / 1000) + expiresIn, ei: word(22, "visit", clip.videoId, visit), ip: "203.0.113.7", id: addressId(clip), source: "youtube", requiressl: "yes" });
  put({ mh: "tT", mm: "31,29", mn: "sn-test,sn-other", ms: "au,rdu", mv: "m", mvi: 1, pl: 24, fvip: 3, vprv: 1, svpuc: 1, ns: "stand-in", sabr: 1, rqh: 1, c: "WEB" });
  put({ n: unscrambled(url.searchParams), sparams: SIGNED.join(","), sig: signature(url.searchParams) });
  return url.href;
}

/** What is wrong with an address, or null. One without a signature (a test's own) is left alone. */
export function forged(query) {
  if (!query.has("sig")) return null;
  if (query.get("sig") !== signature(query)) return "a signed part of the address was changed or left out";
  return query.get("n") === unscrambled(query) ? null : "n was changed or left out";
}

// --- The player's own playback --------------------------------------------------------

const CLIENT = {
  ...{ clientName: 1, clientVersion: "2.20261218.01.00", osName: "Windows", osVersion: "10.0", acceptLanguage: "en-US", acceptRegion: "US", clientFormFactor: 1 },
  ...{ screenWidthPoints: 1920, screenHeightPoints: 1080, screenPixelDensity: 1, windowWidthPoints: 1707, windowHeightPoints: 961, screenDensityFloat: 1.125, utcOffsetMinutes: "60", timeZone: "Europe/Berlin" },
};
const EDGE = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36 Edg/144.0.0.0,gzip(gfe)";
/** The library has no name for language, country, visitor and browser, but others know them (1, 2, 14, 15). */
const clientOf = ({ videoId }) => Buffer.concat([encode(P.ClientInfo, CLIENT), field(1, "en"), field(2, "US"), field(14, `Cgt${word(20, "visitor", videoId)}%3D%3D`), field(15, EDGE)]);

const CAPABILITIES = {
  videoFormatCapabilities: [1, 2, 3].map((videoCodec) => ({ videoCodec, maxHeight: 2160, maxWidth: 3840, maxFramerate: 60, maxBitrateBps: 40_000_000, is10BitSupported: false })),
  audioFormatCapabilities: [1, 3, 5].map((audioCodec) => ({ audioCodec, numChannels: 2, maxBitrateBps: 512_000, spatialCapabilityBitmask: 0 })),
  hdrModeBitmask: 3,
};

/**
 * What this playback alone knows, by message (0: the request itself). `known`
 * has names in the library, `unknown` has none there and only a number. The
 * values are odd, so that one that turns up elsewhere can only be from here.
 */
const playback = ({ videoId, formats }) => ({
  0: {
    message: P.VideoPlaybackAbrRequest,
    known: { field22: formats[0].itag, field23: 251 },
    unknown: { 24: noise(17, "page 24", videoId), 25: noise(15, "page 25", videoId), 31: 60913 },
  },
  1: {
    message: P.ClientAbrState,
    known: {
      ...{ timeSinceLastManualFormatSelectionMs: "71503", timeSinceLastSeek: "68911", elapsedWallTimeMs: "69427", timeSinceLastActionMs: "68877" },
      ...{ lastManualDirection: 1, lastManualSelectedResolution: 1080, stickyResolution: 1080, clientBitrateCapBytesPerSec: "9437189", playbackRate: 1.25, maxPacingRate: 3, playerState: "1057" },
      ...{ detailedNetworkType: 6, clientViewportWidth: 1283, clientViewportHeight: 722, bandwidthEstimate: "4718303", av1QualityThreshold: 719 },
    },
    unknown: { 73: 90210, 77: noise(6, "page 77", videoId), 80: 40417 },
  },
  19: {
    message: P.StreamerContext,
    known: { field4: noise(9, "page 4", videoId), field7: `page-${word(8, "page 7", videoId)}` },
    unknown: { 9: noise(11, "page 9", videoId), 11: 52711 },
  },
});
const raw = (unknown) => Object.entries(unknown).map(([number, value]) => field(Number(number), value));
/** The name of the page's playback, in its addresses. */
export const cpnOf = ({ videoId }) => word(16, "cpn", videoId);

/** What in a request can only have come from the page's own player, such as "1.23 (bandwidthEstimate)". */
export function leaks(clip, body) {
  const found = [];
  const top = fieldsOf(body);
  for (const [at, { message, known, unknown }] of Object.entries(playback(clip))) {
    const inner = at === "0" ? top : fieldsOf(messageIn(top, Number(at)) ?? Buffer.alloc(0));
    const signs = [...Object.entries(known).map(([name, value]) => [name, encode(message, { [name]: value })]), ...raw(unknown).map((bytes) => ["unknown to the library", bytes])];
    for (const [name, bytes] of signs) {
      // The library always writes 19.6, also when it is empty: that is no sign of anything.
      const sign = fieldsOf(bytes).find((f) => f.bytes.length);
      if (inner.some((f) => f.number === sign.number && sameBytes(f.bytes, sign.bytes))) found.push(`${at === "0" ? "" : `${at}.`}${sign.number} (${name})`);
    }
  }
  return found;
}

/** One track, buffered up to `seconds` in segments of `every`. */
function range(format, seconds, every) {
  const last = Math.max(1, Math.round(seconds / every));
  const durationMs = String(last * every * 1000);
  return { formatId: idOf(format), startTimeMs: "0", durationMs, startSegmentIndex: 1, endSegmentIndex: last, timeRange: { startTicks: "0", durationTicks: durationMs, timescale: 1000 } };
}

function bodyOf(clip, { real, warm }) {
  const video = clip.formats.filter((f) => f.mimeType.startsWith("video/webm"));
  const audio = clip.formats.filter((f) => f.mimeType.startsWith("audio/webm"));
  const spoken = audio.find((f) => f.audioTrack?.audioIsDefault) ?? audio[0];
  const at = clip.seconds * 0.4;
  const own = playback(clip);
  // A player that has only just started knows its surroundings, but has no playback yet.
  if (!warm) Object.assign(own, { 0: { known: {}, unknown: {} }, 1: { known: { clientViewportWidth: 1283, clientViewportHeight: 722 }, unknown: {} }, 19: { known: {}, unknown: {} } });

  const state = encode(P.ClientAbrState, {
    ...own[1].known,
    playerTimeMs: warm ? Math.round(at * 1000) + 137 : 0,
    visibility: 1,
    clientViewportIsFlexible: true,
    mediaCapabilities: CAPABILITIES,
    audioTrackId: spoken.audioTrack?.id,
  });
  const cookie = Buffer.concat([encode(P.PlaybackCookie, { resolution: 1080, field2: 7, videoFmt: idOf(video[0]), audioFmt: idOf(spoken) }), field(5, 41), field(13, noise(12, "cookie", clip.videoId))]);
  const context = encode(P.StreamerContext, {
    ...own[19].known,
    poToken: tokensOf(clip)[real ? "real" : "startup"],
    ...(warm && { playbackCookie: cookie, sabrContexts: [{ type: 5, value: noise(44, "advert", clip.videoId) }], unsentSabrContexts: [2] }),
  });
  const rest = encode(P.VideoPlaybackAbrRequest, {
    ...own[0].known,
    selectedFormatIds: warm ? [idOf(video[0]), idOf(spoken)] : [],
    bufferedRanges: warm ? [range(video[0], at + 4, 2), range(spoken, at + 6, 5)] : [],
    videoPlaybackUstreamerConfig: clip.config,
    preferredAudioFormatIds: (audio.length > 1 ? audio : [audio[0], clip.formats.find((f) => f.itag === 140)]).map(idOf),
    preferredVideoFormatIds: video.map(idOf),
  });
  // 1.71 and 1.85 are switches the real player sets as well; the library has not heard of them.
  const abr = [state, field(71, 1), field(85, 1), ...raw(own[1].unknown)];
  const streamer = [field(1, clientOf(clip)), context, ...raw(own[19].unknown)];
  return new Uint8Array(Buffer.concat([field(1, Buffer.concat(abr)), rest, field(19, Buffer.concat(streamer)), ...raw(own[0].unknown)]));
}

/**
 * What the page's own player sends for a clip: { url, body }.
 * `real`: with the real token, or the start-up one; `warm`: in the middle of
 * the video, or its very first request; the rest is for addressOf().
 */
export function playerRequest(clip, { real = true, warm = true, ...address } = {}) {
  const url = new URL(addressOf(clip, address));
  const own = { cpn: cpnOf(clip), cver: CLIENT.clientVersion, rn: warm ? 7 : 1, alr: "yes" };
  for (const [name, value] of Object.entries(own)) url.searchParams.set(name, value);
  return { url: url.href, body: bodyOf(clip, { real, warm }) };
}
