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
//   capture   capture.js   what the page's own player is given, recorded

import { recordPage } from "./capture.js";
import { fetchFile } from "./file.js";
import { saveMedia, saveStream } from "./finished.js";
import { answers, jobs, perform, revoke, send } from "./jobs.js";
import { record } from "./live.js";
// #if youtube
import { saveYouTube } from "./youtube.js";
import { youtubeLiveSource } from "./youtube-live.js";
// #endif

// #if dev
// What a test wants to hear from in here; it listens in the worker (test/e2e).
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

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.target !== "offscreen" || sender.tab) return; // only the worker's; no page has business here
  if (message.type === "stream") run(message.key, message.url, message);
  // #if youtube
  if (message.type === "youtube") runYouTube(message);
  // #endif
  if (message.type === "media") perform(message.key, message, (job) => saveMedia(job, message));
  if (message.type === "file") perform(message.key, message, (job) => fetchFile(job, message));
  if (message.type === "capture") perform(message.key, message, (job) => recordPage(job, message));
  if (message.type === "stop") jobs.get(message.key)?.stop();
  if (message.type === "revoke") revoke(message.key);
  if (message.type === "jobs") sendResponse(answers());
});
