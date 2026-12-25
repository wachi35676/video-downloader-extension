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

import { fetchFile } from "./file.js";
import { saveMedia, saveStream } from "./finished.js";
import { answers, jobs, perform, revoke, send } from "./jobs.js";
import { record } from "./live.js";
// #if youtube
import { saveYouTube } from "./youtube.js";
import { youtubeLiveSource } from "./youtube-live.js";
// #endif

// #if dev
import { AUDIO_BLOB_TYPE } from "./output.js";
import { downloadBackup } from "./youtube-backup.js";

// Development bridge (see background.js): devLog() lines reach the bridge.
globalThis.devLog = (...parts) => send({ type: "dev-log", text: parts.map((p) => (typeof p === "string" ? p : JSON.stringify(p))).join(" ") });
// #endif

// `openSource`, if given, supplies a live stream in place of fetching `url`.
function run(key, url, { openSource, ...options } = {}) {
  return perform(key, options, async (job) => (openSource ? record(job, await openSource(), options) : saveStream(job, url, options)));
}

// #if youtube
function runYouTube({ key, url, page, tabId, frameId, quality, liveFrom }) {
  return perform(key, { init: { credentials: "omit" }, page }, async (job) => {
    const video = await saveYouTube(job, { url, tabId, frameId, quality });
    const { live } = video;
    // Live: the DASH segments give the best quality and can reach back to the
    // start of DVR streams; the HLS manifest is the fallback.
    if (live?.dash) {
      const from = liveFrom === "start" && live.dvr ? "start" : "now";
      return record(job, await youtubeLiveSource(live.dash, { from, quality }), { liveFrom: "start", quality });
    }
    return live ? saveStream(job, live.manifest, { quality }) : video;
  });
}
// #endif

// #if dev
// For tests: YouTube's second way alone, without a request of the first one's.
// chrome.storage.session.set({ secondWay: true }) in the worker switches to it.
function runSecondWay({ key, quality, ...request }) {
  return perform(key, { page: request.page }, async (job) => {
    const onProgress = (done, total) => Object.assign(job, { bytes: () => done, total: () => total, progress: () => done / total });
    const file = await downloadBackup(request, { quality, newFile: job.newFile, onProgress, signal: job.net.signal });
    return quality?.audioOnly ? { blob: new Blob([file], { type: AUDIO_BLOB_TYPE }), ext: ".m4a" } : { blob: new Blob([file], { type: "video/mp4" }), ext: ".mp4" };
  });
}
// #endif

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.target !== "offscreen") return;
  // #if dev
  if (message.type === "youtube" && message.secondWay) return void runSecondWay(message);
  // #endif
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
