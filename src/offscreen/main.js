// Offscreen document: turns streams and files into one good MP4 (best picture
// and sound, copied without re-encoding). It is written into an OPFS file, so
// long videos never sit in memory. Requests come from the extension's origin:
// host_permissions bypass CORS, and a DNR session rule set by the service
// worker supplies the page's Referer/Origin.
//
//   message   jobs.js      what the worker asks for, and hears
//   stream    plan.js      a manifest (hls.js, dash.js, choose.js) -> segments
//             segments.js  fetches them ahead (net.js)
//             join.js      picture and sound on one clock -> output.js
//             live.js      live streams, recorded until the worker says stop
//   media     finished.js  picture and sound in plain files (remote.js)
//   file      file.js      one plain file, as it is
//   youtube   youtube.js   youtubei.js, like yt-dlp

import { UserError, errorPayload } from "./errors.js";
import { fetchFile } from "./file.js";
import { saveMedia, saveStream } from "./finished.js";
import { answers, cleanup, jobs, opfs, perform, revoke, send } from "./jobs.js";
import { record } from "./live.js";
import { AUDIO_BLOB_TYPE } from "./output.js";
// #if youtube
import { saveYouTube } from "./youtube.js";
import { youtubeLiveSource } from "./youtube-live.js";
// #endif

// #if dev
// Development bridge (see background.js): devLog() lines reach the bridge.
globalThis.devLog = (...parts) => send({ type: "dev-log", text: parts.map((p) => (typeof p === "string" ? p : JSON.stringify(p))).join(" ") });
// #endif

// `openSource`, if given, supplies a live stream in place of fetching `url`.
function run(key, url, { openSource, ...options } = {}) {
  return perform(key, options, async (job) => (openSource ? record(job, await openSource(), options) : saveStream(job, url, options)));
}

// #if youtube
async function runYouTube(request) {
  const { key, liveFrom, quality } = request;
  const abort = new AbortController();
  const fileNames = [];
  jobs.set(key, { stop: () => abort.abort(new UserError("errAborted")), fileNames });
  let progress = 0;
  let bytes = 0;
  let told = -1;
  const startedAt = Date.now();
  // Short videos take a second or two: often enough to be seen moving.
  const reporter = setInterval(() => {
    if (bytes === told) return;
    told = bytes;
    send({ type: "stream-progress", key, live: false, progress, seconds: (Date.now() - startedAt) / 1000, bytes });
  }, 150);
  try {
    const { live, file } = await saveYouTube(request, {
      quality,
      newFile: async () => {
        const name = `${crypto.randomUUID()}.part`;
        fileNames.push(name);
        return (await opfs).getFileHandle(name, { create: true });
      },
      onProgress: (done, total) => ((bytes = done), (progress = done / total)),
      signal: abort.signal,
    });
    // Live: the DASH segments give the best quality and can reach back to the
    // start of DVR streams; the HLS manifest is the fallback.
    if (live?.dash) {
      const from = liveFrom === "start" && live.dvr ? "start" : "now";
      return run(key, null, { liveFrom: "start", quality, openSource: () => youtubeLiveSource(live.dash, { from, quality }) });
    }
    if (live) return run(key, live.manifest, { quality });
    if (!file.size) throw new UserError("errNoData");
    const audioOnly = !!quality?.audioOnly;
    const blobUrl = URL.createObjectURL(new Blob([file], { type: audioOnly ? AUDIO_BLOB_TYPE : "video/mp4" }));
    jobs.get(key).url = blobUrl;
    send({ type: "stream-done", key, files: [{ url: blobUrl, suffix: "", ext: audioOnly ? ".m4a" : ".mp4" }] });
  } catch (e) {
    console.error(e);
    await cleanup(key);
    send({ type: "stream-failed", key, error: errorPayload(new UserError("yt_errYouTube", e instanceof UserError ? e : String(e?.message ?? e))) });
  } finally {
    clearInterval(reporter);
  }
}
// #endif

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.target !== "offscreen") return;
  if (message.type === "stream") run(message.key, message.url, message);
  // #if youtube
  if (message.type === "youtube") runYouTube(message);
  // #endif
  if (message.type === "media") perform(message.key, message, (job) => saveMedia(job, message));
  if (message.type === "file") perform(message.key, message, (job) => fetchFile(job, message));
  if (message.type === "stop") jobs.get(message.key)?.stop();
  if (message.type === "revoke") revoke(message.key);
  if (message.type === "jobs") sendResponse(answers());
});
