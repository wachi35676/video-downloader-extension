// Live streams, recorded until the worker says stop. Here Mediabunny follows
// the playlists (HLS; DASH through dash.js). It only gets to see the version
// that plan.js has chosen.

import {
  ALL_FORMATS,
  BufferSource,
  Conversion,
  ConversionCanceledError,
  CustomPathedSource,
  Input,
  Logging,
  LogLevel,
  UrlSource,
} from "mediabunny";
import { linesOf } from "./choose.js";
import { dashSource } from "./dash.js";
import { UserError } from "./errors.js";
import { tagged } from "./net.js";
import { newVideo } from "./output.js";

// Mediabunny warns about tracks it skips, e.g. ID3 timed metadata in MPEG-TS
// (stream_type 0x15). Harmless, but Chrome lists extension warnings as errors.
Logging.level = LogLevel.Errors;

// Stopping a recording disposes the input while segment reads may still be in
// flight; those reads then reject with this. Nothing is lost.
globalThis.addEventListener?.("unhandledrejection", (e) => {
  if (/ref has already been freed/.test(e.reason?.message)) e.preventDefault();
});

const RETRY_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const REQUEST_MS = 60_000; // a live segment that takes longer is lost anyway
const MASTER = "https://bvdl.invalid/master.m3u8";

// Mediabunny retries only network errors, and none at all for cross-origin
// requests (it suspects CORS). Retry flaky servers too: network errors and
// the statuses above, a few times with backoff.
const sourceOptions = ({ tag, init }) => ({
  requestInit: init,
  fetchFn: async (url, request) => {
    const signal = AbortSignal.any([request?.signal, AbortSignal.timeout(REQUEST_MS)].filter(Boolean));
    const res = await fetch(tagged(String(url), tag), { ...request, signal });
    if (RETRY_STATUS.has(res.status)) throw new Error(`HTTP ${res.status}`);
    return res;
  },
  getRetryDelay: (attempts) => (attempts <= 5 ? Math.min(2 ** (attempts - 1), 16) : null),
});

/** The Mediabunny source of a live stream, `live` being the plan's (plan.js). */
export function liveSource(net, { picture, sound, mpd }, quality) {
  const options = sourceOptions(net);
  if (mpd) return dashSource(net, mpd.url, mpd.text, options, quality);
  if (!sound) return new UrlSource(picture, options);
  const master = [
    "#EXTM3U",
    `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="sound",NAME="sound",DEFAULT=YES,AUTOSELECT=YES,URI="${sound}"`,
    `#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="sound"`,
    picture,
  ].join("\n");
  return new CustomPathedSource(MASTER, ({ path }) => (path === MASTER ? new BufferSource(new TextEncoder().encode(master)) : new UrlSource(path, options)));
}

const lines = async (track) => linesOf({ width: await track.getDisplayWidth(), height: await track.getDisplayHeight() });

// The tracks to save: the best video of at most `maxLines` (else the
// smallest), and an audio track that plays with it. `audioOnly` skips video.
async function pickTracks(input, { maxLines = Infinity, audioOnly = false } = {}) {
  let video = null;
  if (!audioOnly) {
    const fits = async (t) => (await lines(t)) <= maxLines;
    video = (await input.getPrimaryVideoTrack({ filter: fits })) ?? (await input.getVideoTracks({ sortBy: lines }))[0] ?? null;
  }
  // Audio only: a track that comes without video (e.g. Twitch's audio_only
  // variant) avoids downloading video it would throw away.
  const audio = audioOnly
    ? ((await input.getAudioTracks({ sortBy: async (t) => ((await t.getPairableVideoTracks()).length ? 1 : 0) }))[0] ?? null)
    : await input.getPrimaryAudioTrack({ filter: (t) => !video || video.canBePairedWith(t) });
  return { video, audio };
}

/**
 * Records `source` for `job` until job.stop(). `liveFrom`: "now", "start"
 * (everything the server still has) or a number of seconds to reach back.
 */
export async function record(job, source, { liveFrom = "now", quality } = {}) {
  const pause = new AbortController();
  let conversion = null;
  let stopped = false;
  // Pausing suspends the track pumps at their next checkpoint, but a pump
  // waiting on the live edge may never reach one; cancel() wakes it. A
  // composable conversion's cancel leaves the output intact for finish().
  job.stop = () => {
    stopped = true;
    pause.abort();
    setTimeout(() => conversion?.cancel(), 2000);
  };
  const { cancel } = job;
  job.cancel = () => {
    cancel();
    conversion?.cancel();
  };

  const video = await newVideo(job);
  const { writer } = video;
  job.bytes = () => writer.bytes;
  const input = new Input({ source, formats: ALL_FORMATS });
  try {
    const picked = await pickTracks(input, quality);
    const primary = [picked.video, picked.audio].filter(Boolean);
    if (!primary.length || (quality?.audioOnly && !picked.audio)) throw new UserError(quality?.audioOnly ? "errNoAudio" : "errNoTracks");
    // Every track must say live: before hydration an HLS VOD's audio track can
    // report live, which would trim a VOD down to its last seconds.
    const live = (await Promise.all(primary.map((t) => t.isLive()))).every(Boolean);
    // By default record from the live edge (when the user pressed record).
    // Copying starts at the preceding key frame.
    let trim;
    if (live && liveFrom !== "start") {
      const edge = await input.computeDuration(primary, { skipLiveWait: true });
      trim = { start: Math.max(0, edge - (Number(liveFrom) || 0)) };
    }

    // Composable: we own the output's lifecycle, so a paused (stopped) live
    // recording can still be finalized into a valid file.
    const only = (track) => (track === picked.video || track === picked.audio ? {} : { discard: true });
    conversion = await Conversion.init({ input, output: writer.output, composable: true, showWarnings: false, trim, tracks: "all", video: only, audio: only });
    if (!conversion.isValid || !conversion.utilizedTracks.length) {
      throw conversion.discardedTracks.length ? new Error(conversion.discardedTracks.map((d) => d.reason).join(", ")) : new UserError("errNoTracks");
    }

    if (live) job.goLive();
    else conversion.onProgress = (p) => (job.progress = () => p);

    await writer.start();
    try {
      await conversion.execute({ pauseSignal: pause.signal });
    } catch (e) {
      // What was recorded until something broke is worth keeping.
      if (!(stopped && e instanceof ConversionCanceledError) && !(live && writer.bytes > 0 && !job.net.signal.aborted)) throw e;
      if (!stopped) console.warn("the live stream broke off", e);
    }
    return await video.finish({ picture: picked.video, sound: picked.audio });
  } catch (e) {
    await writer.cancel();
    throw e;
  } finally {
    input.dispose();
  }
}
