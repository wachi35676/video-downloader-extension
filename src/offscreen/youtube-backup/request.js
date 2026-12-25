// What is said between us and YouTube's media server.
//
// The page's player asks for its video in small steps (YouTube calls this
// SABR): it says which files it wants, what it has of them and where it is,
// and the server decides what comes next. A save is a playback of its own:
// same video, same page, same permission (the token YouTube's player got), but
// from the beginning, and with the two files we choose.
//
// The numbers of the fields are those of googlevideo's VideoPlaybackAbrRequest,
// as seen in the player's own requests.

import { bytes, concat, int, numbers, read } from "./wire.js";

// --- Files -------------------------------------------------------------------------

/** One name for a file. Two ids mean the same one only if all three are the same: a compressed sound track differs in `xtags` alone. */
export const keyOf = ({ itag, lastModified, xtags }) => `${itag}/${lastModified}/${xtags}`;

const readId = (message) => idOf(read(message), 1, 2, 3);
const idOf = (m, itag, lastModified, xtags) => ({ itag: Number(m[itag]), lastModified: String(m[lastModified]), xtags: text(m[xtags]) ?? "" });
const writeId = ({ itag, lastModified, xtags }) => [int(1, itag), int(2, lastModified), xtags && bytes(3, xtags)];

const number = (value) => (value === undefined ? undefined : Number(value));
const text = (value) => (value === undefined ? undefined : new TextDecoder().decode(value));

// --- Asking ------------------------------------------------------------------------

/**
 * What a request of the player's says that holds for the whole page:
 * `config` belongs to the address, `client` says which browser is asking,
 * `token` is the player's (or null). All that is about its own playback (where
 * it is, what it has, its screen, its cookie) stays out of ours. null if this
 * is no such request.
 */
export function readRequest(body) {
  try {
    const { 5: config, 19: context } = read(body);
    const { 1: client, 2: token } = read(context);
    return config?.length && client?.length ? { config, client, token: token ?? null } : null;
  } catch {
    return null;
  }
}

// All that is there of a file: always from its first segment on, without a gap.
const range = ({ id, next, haveMs }) => [bytes(1, writeId(id)), int(2, 0), int(3, haveMs), int(4, 1), int(5, next - 1), bytes(6, [int(1, 0), int(2, haveMs), int(3, 1000)])];

/**
 * The next request. `page` is from readRequest(), `tracks` are the files we
 * want (see session.js). `cookie` and `contexts` (type -> bytes) are the
 * server's, to be sent back; `unsent` are contexts it does not want now.
 */
export function writeRequest({ config, client, token }, { playerMs, tracks, cookie, contexts, unsent }) {
  const [video, audio] = ["video", "audio"].map((kind) => tracks.find((t) => t.kind === kind));
  return concat([
    bytes(1, [
      int(28, playerMs),
      !video && int(40, 1), // sound only
      audio?.trackId && bytes(69, audio.trackId),
    ]),
    // A file whose beginning is there. The server sends that only once.
    tracks.filter((t) => t.started).map((t) => bytes(2, writeId(t.id))),
    tracks.filter((t) => t.next > 1).map((t) => bytes(3, range(t))),
    bytes(5, config),
    audio && bytes(16, writeId(audio.id)),
    video && bytes(17, writeId(video.id)),
    bytes(19, [
      bytes(1, client),
      token && bytes(2, token),
      cookie && bytes(3, cookie),
      Array.from(contexts, ([type, value]) => bytes(5, [int(1, type), bytes(2, value)])),
      unsent.map((type) => int(6, type)),
    ]),
  ]);
}

// --- Listening ---------------------------------------------------------------------

/** The parts of a reply that matter here, by their numbers. */
export const PART = { HEADER: 20, MEDIA: 21, MEDIA_END: 22, LIVE: 31, POLICY: 35, FORMAT: 42, REDIRECT: 43, ERROR: 44, SEEK: 45, RELOAD: 46, CONTEXT: 57, PROTECTION: 58, CONTEXT_POLICY: 59 };

/** What such a part says. */
export const say = {
  /** Before the bytes of a segment. The beginning of a file (`init`) is a segment without a number. */
  [PART.HEADER](part) {
    const m = read(part);
    const time = m[15] ? read(m[15]) : {};
    const ms = (ticks) => (time[3] ? Math.round((Number(ticks ?? 0) * 1000) / Number(time[3])) : 0);
    return {
      header: Number(m[1] ?? 0),
      videoId: text(m[2]),
      id: m[13] ? readId(m[13]) : idOf(m, 3, 4, 5),
      start: number(m[6]), // where in the file
      compression: Number(m[7] ?? 0),
      init: !!m[8],
      number: Number(m[9] ?? 0),
      startMs: number(m[11]) ?? ms(time[1]),
      durationMs: number(m[12]) ?? ms(time[2]),
      size: number(m[14]),
    };
  },
  /** Once per file: how long it is, and the number of its last segment. */
  [PART.FORMAT](part) {
    const m = read(part);
    return { videoId: text(m[1]), id: readId(m[2]), endMs: number(m[3]), last: number(m[4]) };
  },
  [PART.POLICY](part) {
    const m = read(part);
    return { waitMs: Number(m[4] ?? 0), cookie: m[7] };
  },
  [PART.REDIRECT]: (part) => ({ url: text(read(part)[1]) ?? "" }),
  [PART.ERROR]: (part) => ({ type: text(read(part)[1]), code: number(read(part)[2]) }),
  [PART.PROTECTION]: (part) => ({ status: number(read(part)[1]) }),
  [PART.CONTEXT](part) {
    const m = read(part);
    return { type: number(m[1]), value: m[3], send: !!m[4], keepOld: m[5] === 2n };
  },
  [PART.CONTEXT_POLICY]: (part) => ({ start: numbers(part, 1), stop: numbers(part, 2), discard: numbers(part, 3) }),
};
