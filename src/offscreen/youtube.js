// YouTube, the way yt-dlp does it (via youtubei.js):
//   YouTube's player reply for the MWEB client -> H.264 picture and AAC sound
//   (youtube-formats.js) -> their addresses made valid by YouTube's own player
//   script (in the sandbox) and the page player's token -> both files fetched
//   side by side, in pieces (youtube-remote.js) -> joined while they arrive
//   into one MP4 (finished.js, join.js).
// Live streams use the player reply's HLS manifest instead, recorded like any
// other live HLS stream; recording from the start goes through youtube-live.js.
//
// The page has everything a session needs (visitor id, player version), and
// its player has the token for this video (extension/youtube-token.js). So a
// save takes one request to YouTube before the download itself. None of these
// requests carries the person's cookies: a video that only they may see is left
// to the second way (backup()), which goes by their own player's requests.

import { CustomSource, Input, MP4, WEBM } from "mediabunny";
import { Innertube, Platform, Player } from "youtubei.js/web";
import { fileName } from "../../extension/youtube-token.js";
import { UserError } from "./errors.js";
import { writeVideo } from "./finished.js";
import { joinTracks } from "./join.js";
import { AUDIO_BLOB_TYPE } from "./output.js";
import { callSandbox } from "./sandbox-bridge.js";
import { allProtected, chooseFormats } from "./youtube-formats.js";
import { Gate, RemoteFile, sizeOf } from "./youtube-remote.js";
import { BotCheck, problemOf, Unplayable } from "./youtube-status.js";

// youtubei.js ships no evaluator for browsers; the sandbox page may eval.
Platform.shim.eval = (data) => callSandbox("eval", { code: data.output });

const CLIENT = "MWEB";
const LIVE_CLIENT = "ANDROID";
const CONNECTIONS = 4;
// The player shows its real token when it asks for more: after 5 seconds of
// play, as its first answer holds 20 seconds and it keeps 15 in reserve. Until
// then it uses a stand-in, which googlevideo serves only this much for.
const TOKEN_WAIT = 10_000;
const STAND_IN_BYTES = 1_000_000;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const askWorker = (message) => chrome.runtime.sendMessage(message);

// --- YouTube's player script --------------------------------------------------
// 2-3 MB, and slow to take apart, but it changes only every few days: kept in
// memory, and what was taken out of it in the cache for the next start.

const STORE = "youtube-player";
const address = (id) => `https://www.youtube.com/s/player/${id}`;
const stored = async (id) => (await (await caches.open(STORE)).match(address(id)))?.arrayBuffer();
async function store(id, value) {
  const cache = await caches.open(STORE);
  for (const old of await cache.keys()) await cache.delete(old);
  await cache.put(address(id), new Response(value));
}
// On a busy disk the cache can take seconds. It must never cost more than it
// saves: no long wait for an answer, none at all for writing.
const cache = {
  cache_dir: "",
  get: (id) => Promise.race([stored(id).catch(() => undefined), wait(200)]),
  set: async (id, value) => void store(id, value).catch(() => {}),
  remove: async () => {},
};

const scripts = new Map(); // player id -> promise of a youtubei.js Player

function playerScript(id) {
  let script = scripts.get(id);
  if (!script) {
    script = Player.create(cache, (input) => fetch(input, { credentials: "omit" }), undefined, id ?? undefined);
    if (id) scripts.set(id, script);
    script.catch(() => scripts.delete(id)); // whoever waits for it hears of the error
  }
  return script;
}

// --- The player reply -----------------------------------------------------------

// The signatures in a reply are made for one version of the player script; the
// request names it by this number.
async function askPlayer(id, { page, token, version, client = CLIENT, signal }) {
  const own = page?.client ?? {};
  const yt = await Innertube.create({
    lang: "en", // youtube-status.js reads its reasons
    location: own.gl,
    visitor_data: own.visitorData,
    user_agent: navigator.userAgent,
    generate_session_locally: !!own.visitorData,
    retrieve_innertube_config: false,
    retrieve_player: false,
    enable_session_cache: false,
    fetch: (input, init) => fetch(input, { ...init, signal, credentials: "omit" }),
  });
  yt.session.player = { signature_timestamp: version ?? (await playerScript(page?.playerId)).signature_timestamp };
  try {
    return await yt.getBasicInfo(id, { client, po_token: token });
  } catch (e) {
    if (/status code 429/.test(e.message) || /unusual traffic|\/sorry\//i.test(String(e.info))) throw new BotCheck();
    throw e;
  }
}

// --- One video --------------------------------------------------------------------

/**
 * What the page's own player knows about the video (background.js), or null.
 * A page that is too busy to answer is not waited for.
 */
const pageOf = ({ tabId, frameId }, id) => Promise.race([askWorker({ type: "youtube-page", tabId, frameId, id }), wait(2000)]).catch(() => null);

/**
 * Looks up a video. For a live stream, `live` has its HLS `manifest`, `dash()`
 * (if the stream has one) for a fresh DASH manifest address, and `dvr`: can it
 * be recorded from its start?
 */
async function open(id, page, { tabId, signal, look }) {
  // The page knows the script's number, so the first save after YouTube changed
  // its player need not wait for the script to be loaded and taken apart.
  const version = (await Promise.race([playerScript(page?.playerId).catch(() => null), wait(250)]))?.signature_timestamp || page?.signatureTimestamp;

  const tokenFor = (files) => askWorker({ type: "youtube-token", tabId, files }).catch(() => null);
  const known = await tokenFor(page?.files ?? []);
  const ask = (options) => askPlayer(id, { page, token: known?.token, version, signal, ...options });
  const info = await ask();
  const problem = problemOf(info.playability_status);
  if (problem) throw problem;
  const live = info.basic_info.is_live ? await openLive(info, ask, known?.token) : null;
  return { page, look, info, tokenFor, live, version, ask };
}

async function openLive(info, ask, token) {
  // The MWEB/WEB live manifests' segments are refused (403) or missing;
  // ANDROID's are served.
  const reply = async () => (await ask({ client: LIVE_CLIENT, token: undefined })).streaming_data;
  const first = await reply();
  if (!first?.hls_manifest_url) throw new UserError("yt_errNoLiveManifest");
  let dash = null;
  if (first.dash_manifest_url) {
    let next = first.dash_manifest_url;
    dash = async () => {
      const url = next ?? (await reply())?.dash_manifest_url;
      next = null;
      if (!url) throw new UserError("yt_errNoLiveManifest");
      return url;
    };
  }
  return {
    // Like yt-dlp: the PO token goes into the manifest address's path.
    manifest: token ? `${first.hls_manifest_url.replace(/\/$/, "")}/pot/${token}` : first.hls_manifest_url,
    dash,
    dvr: !!info.page[0].video_details?.is_live_dvr_enabled,
  };
}

/**
 * The token googlevideo wants for `parts`, as soon as the page's player shows
 * it. A player that is paused, or that has the whole video (a Short under 20
 * seconds), asks for no more: nothing to wait for then, only the second way is
 * left (backup()). While an advert runs, the video's turn is still to come.
 */
async function waitForToken({ page, look, tokenFor }, all, parts, signal) {
  const files = [...(page?.files ?? []), ...all.map((f) => fileName(f.itag, f.last_modified_ms))];
  const small = parts.every((f) => f.content_length <= STAND_IN_BYTES);
  let now = page;
  let looked = Date.now();
  for (let until = looked + TOKEN_WAIT; ; await wait(150)) {
    signal.throwIfAborted();
    const found = await tokenFor(files);
    if (found?.real || (found && small)) return found.token;
    if (now?.more === false || Date.now() > until) throw new UserError("yt_errNoToken");
    if (now?.advert) until = Date.now() + TOKEN_WAIT;
    if (Date.now() - looked < 1000) continue;
    now = await look();
    looked = Date.now();
  }
}

/** Downloads an open()ed video (not live) for `job` and returns the finished file. */
async function download(job, video, quality) {
  const { signal } = job.net;
  const script = await playerScript(video.page?.playerId);
  let { info } = video;
  // The page may run another build of the script than the one taken apart here.
  if (script.signature_timestamp && script.signature_timestamp !== video.version) info = await video.ask({ version: script.signature_timestamp });
  const { formats = [], adaptive_formats = [] } = info.streaming_data ?? {};
  const all = [...formats, ...adaptive_formats];
  const chosen = chooseFormats(all, quality, info.basic_info.duration);
  if (!chosen) throw allProtected(all) ? new Unplayable("errDrm") : new UserError(quality?.audioOnly ? "errNoAudio" : "errNoTracks");
  const parts = [chosen.video, chosen.audio].filter(Boolean);

  const token = await waitForToken(video, all, parts, signal);
  const files = await Promise.all(
    parts.map(async (f) => {
      const url = new URL(await f.decipher(script));
      url.searchParams.set("pot", token);
      // Some (mostly older) formats don't say how big they are.
      return { url: url.href, size: f.content_length || (await sizeOf(url.href, signal)) };
    })
  );
  return join(job, files, { quality, promised: parts.some((f) => f.has_audio) });
}

/** What the job says of itself from now on. */
const tell = (job, done, total) => Object.assign(job, { bytes: () => done, total: () => total, progress: () => done / total });

/** Joins `files` (one with the picture, one with the sound; or one with both) while they arrive. */
async function join(job, files, options) {
  const over = new AbortController(); // one file failing stops the other
  const signal = AbortSignal.any([job.net.signal, over.signal]);
  const gate = new Gate(CONNECTIONS);
  const total = files.reduce((sum, f) => sum + f.size, 0);
  let done = 0;
  tell(job, done, total);
  const inputs = files.map(({ url, size }) => {
    const file = new RemoteFile(url, size, { gate, signal, onBytes: (n) => tell(job, (done += n), total) });
    return new Input({ formats: [MP4, WEBM], source: new CustomSource({ getSize: () => size, read: (start, end) => file.read(start, end) }) });
  });
  try {
    const tracks = (await Promise.all(inputs.map((input) => input.getTracks()))).flat();
    const picture = options.quality?.audioOnly ? null : tracks.find((track) => track.isVideoTrack());
    const sound = tracks.findLast((track) => track.isAudioTrack());
    return await writeVideo(job, options, (writer, hooks) => joinTracks({ picture, sound }, writer, hooks));
  } finally {
    over.abort();
    inputs.forEach((input) => input.dispose());
  }
}

// --- Entry point --------------------------------------------------------------------

/**
 * A second, independent way to the same file, for when this one breaks (a new
 * player script, a refusal). Optional: the module exports
 * `downloadBackup(request, { quality, newFile, onProgress, signal })`,
 * returning a Blob or File. `request` is saveYouTube()'s, `newFile()` gives the
 * handle of a temporary file, `onProgress(done, total)` hears of bytes. A
 * UserError it throws is what the person gets to read.
 */
async function backup() {
  try {
    return await import("./youtube-backup.js");
  } catch {
    return null;
  }
}

// Is this the end of it? A bot check and protection always are. So is YouTube's
// own "no", unless the person's own player is playing the video all the same.
const final = (e, page) => e instanceof BotCheck || e.key === "errDrm" || (e instanceof Unplayable && !page?.playable);

/**
 * Saves the video of `request` ({ url, tabId, frameId, quality } from the
 * worker). Returns what perform() (jobs.js) wants to hear of a finished file,
 * or { live } for a live stream (see open()).
 */
export async function saveYouTube(job, request) {
  const { url, tabId, quality } = request;
  const { signal } = job.net;
  const id = new URL(url).searchParams.get("v");
  if (!id) throw new UserError("yt_errNoId");
  const look = () => pageOf(request, id);
  const page = await look();
  try {
    const video = await open(id, page, { tabId, signal, look });
    return video.live ? { live: video.live } : await download(job, video, quality);
  } catch (e) {
    signal.throwIfAborted();
    const other = final(e, page) ? null : await backup();
    if (!other) throw e;
    console.warn("YouTube: trying the other way", e);
    const onProgress = (done, total) => tell(job, done, total);
    onProgress(0, null);
    try {
      const file = await other.downloadBackup(request, { quality, newFile: job.newFile, onProgress, signal });
      return quality?.audioOnly ? { blob: new Blob([file], { type: AUDIO_BLOB_TYPE }), ext: ".m4a" } : { blob: new Blob([file], { type: "video/mp4" }), ext: ".mp4" };
    } catch (e2) {
      signal.throwIfAborted();
      throw e2 instanceof UserError ? e2 : e; // the one that says more
    }
  }
}
