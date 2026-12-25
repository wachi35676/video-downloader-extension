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
import { onOneClock } from "./live-clock.js";
import { StalledError } from "./net.js";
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
const QUIET_MS = 60_000; // nothing new for this long: the stream is over, though nobody said so
const MASTER = "https://bvdl.invalid/master.m3u8";

// Mediabunny retries only network errors, and none at all for cross-origin
// requests (it suspects CORS). Retry flaky servers too: network errors and
// the statuses above, a few times with backoff.
const sourceOptions = (net) => ({
  fetchFn: async (url, request) => {
    const signal = AbortSignal.any([request?.signal, AbortSignal.timeout(REQUEST_MS)].filter(Boolean));
    const res = await net.fetch(String(url), { ...request, signal });
    if (RETRY_STATUS.has(res.status)) throw new Error(`HTTP ${res.status}`);
    return res;
  },
  getRetryDelay: (attempts) => (attempts <= 5 && !net.signal.aborted ? Math.min(2 ** (attempts - 1), 16) : null),
});

/** The Mediabunny source of a live stream, `live` being the plan's (plan.js). */
export function liveSource(net, { picture, sound, variables = new Map(), mpd }, quality) {
  const options = sourceOptions(net);
  if (mpd) return dashSource(net, mpd, { sourceOptions: options, quality });
  if (!sound) return new UrlSource(picture.url, options);
  const master = [
    "#EXTM3U",
    ...[...variables].map(([name, value]) => `#EXT-X-DEFINE:NAME="${name}",VALUE="${value}"`),
    `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="sound",DEFAULT=YES,AUTOSELECT=YES,URI="${sound.url}"`,
    `#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="sound"`,
    picture.url,
  ].join("\n");
  const playlist = onOneClock(net, { picture, sound }, variables);
  const texts = new Map([
    [MASTER, () => master],
    [picture.url, () => playlist("picture")],
    [sound.url, () => playlist("sound")],
  ]);
  return new CustomPathedSource(MASTER, async ({ path }) =>
    texts.has(path) ? new BufferSource(new TextEncoder().encode(await texts.get(path)())) : new UrlSource(path, options)
  );
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
  let conversion = null;
  let stopped = false;
  // Neither a pause nor cancel() reaches a track that waits for its next
  // segment, and a stream that has gone silent never has one. So such a track
  // is left waiting: what it had is written. Its requests end with the job.
  let leave;
  const left = new Promise((resolve) => (leave = resolve));
  const { cancel } = job;
  job.cancel = () => {
    cancel();
    conversion?.cancel();
    leave();
  };
  job.stop = job.cancel; // until there is a recording

  const video = await newVideo(job);
  const { writer } = video;
  job.bytes = () => writer.bytes;
  const pause = new AbortController();
  let empty = Infinity; // the size of the file before any picture
  // Stopped in the first moment, it waits for something to keep. The tracks
  // pause at their next packet. A composable conversion's cancel leaves the
  // output intact for finish().
  const stopRecording = async () => {
    if (stopped) return;
    stopped = true;
    for (const until = Date.now() + 10_000; writer.bytes <= empty && Date.now() < until; ) await sleep(100);
    pause.abort();
    await sleep(500);
    conversion.cancel();
    leave();
  };
  const input = new Input({ source, formats: ALL_FORMATS });
  let watch;
  try {
    const picked = await pickTracks(input, quality);
    const primary = [picked.video, picked.audio].filter(Boolean);
    if (!primary.length || (quality?.audioOnly && !picked.audio)) throw new UserError(quality?.audioOnly ? "errNoAudio" : "errNoTracks");
    // Every track must say live: before hydration an HLS VOD's audio track can
    // report live, which would trim a VOD down to its last seconds.
    const live = (await Promise.all(primary.map((t) => t.isLive()))).every(Boolean);
    // By default record from where the live edge was when the user pressed
    // record, which finding out about the stream took a while from. Copying
    // starts at the preceding key frame.
    let trim;
    if (live && liveFrom !== "start") {
      const edge = await input.computeDuration(primary, { skipLiveWait: true });
      const since = (Date.now() - job.startedAt) / 1000;
      trim = { start: Math.max(0, edge - since - (Number(liveFrom) || 0)) };
    }

    // Composable: we own the output's lifecycle, so a paused (stopped) live
    // recording can still be finalized into a valid file.
    const [videoCodec, audioCodec] = await Promise.all([picked.video?.getCodec(), picked.audio?.getCodec()]);
    writer.open({ video: videoCodec ?? null, audio: audioCodec ?? null });
    const only = (track) => (track === picked.video || track === picked.audio ? {} : { discard: true });
    conversion = await Conversion.init({ input, output: writer.output, composable: true, showWarnings: false, trim, tracks: "all", video: only, audio: only });
    if (!conversion.isValid || !conversion.utilizedTracks.length) {
      throw conversion.discardedTracks.length ? new Error(conversion.discardedTracks.map((d) => d.reason).join(", ")) : new UserError("errNoTracks");
    }

    await writer.start();
    empty = writer.bytes;
    if (live) {
      job.stop = stopRecording;
      job.goLive();
    } else conversion.onProgress = (p) => (job.progress = () => p);
    let heard = { bytes: empty, at: Date.now() };
    watch = setInterval(() => {
      const { bytes } = writer;
      if (bytes !== heard.bytes) heard = { bytes, at: Date.now() };
      else if (Date.now() - heard.at < QUIET_MS) return;
      else if (live && bytes > empty) job.stop();
      else job.net.abort(new StalledError()), job.cancel();
    }, 1000);
    try {
      await Promise.race([conversion.execute({ pauseSignal: pause.signal }), left]);
      job.net.signal.throwIfAborted();
    } catch (e) {
      // What was recorded until something broke is worth keeping.
      if (!(stopped && e instanceof ConversionCanceledError) && !(live && writer.bytes > empty && !job.net.signal.aborted)) throw e;
      if (!stopped) console.warn("the live stream broke off", e);
    }
    return await video.finish({ picture: picked.video, sound: picked.audio });
  } catch (e) {
    await writer.cancel();
    throw e;
  } finally {
    clearInterval(watch);
    input.dispose();
  }
}
