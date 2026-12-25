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
//   youtube   youtube.js   a video of YouTube's, by its page's player
//   capture   capture.js   what the page's own player is given, recorded

import { recordPage } from "./capture.js";
import { fetchFile } from "./file.js";
import { saveMedia, saveStream } from "./finished.js";
import { answers, jobs, perform, revoke, send } from "./jobs.js";
// #if youtube
import { saveYouTube } from "./youtube.js";
// #endif

// #if dev
// What a test wants to hear from in here; it listens in the worker (test/e2e).
globalThis.devLog = (...parts) => send({ type: "dev-log", text: parts.map((p) => (typeof p === "string" ? p : JSON.stringify(p))).join(" ") });
// #endif

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.target !== "offscreen" || sender.tab) return; // only the worker's; no page has business here
  if (message.type === "stream") perform(message.key, message, (job) => saveStream(job, message.url, message));
  // #if youtube
  if (message.type === "youtube") perform(message.key, message, (job) => saveYouTube(job, message));
  // #endif
  if (message.type === "media") perform(message.key, message, (job) => saveMedia(job, message));
  if (message.type === "file") perform(message.key, message, (job) => fetchFile(job, message));
  if (message.type === "capture") perform(message.key, message, (job) => recordPage(job, message));
  if (message.type === "stop") jobs.get(message.key)?.stop();
  if (message.type === "revoke") revoke(message.key);
  if (message.type === "jobs") sendResponse(answers());
});
