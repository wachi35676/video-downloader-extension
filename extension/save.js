// One click on a video's own button (src/button) saves that video.
//
// The click brings a Source from the site's own script (src/page/sites) when
// there is one: a list of options, best first. What the tab was seen loading
// is added after those. The options are tried in turn until one gives a file;
// only when the last one fails does the button say so.
//
// Everything in the message comes from a page and is not trusted: only
// http(s) addresses are used, and the file always gets a media extension.

import { enqueue, isStreamUrl } from "./background.js";

const KINDS = ["file", "stream", "media", "youtube"];
const isWeb = (url) => typeof url === "string" && /^https?:\/\//i.test(url);

function valid(option) {
  if (!option || !KINDS.includes(option.kind)) return false;
  if (option.kind === "media") return Array.isArray(option.candidates) && option.candidates.length > 0 && option.candidates.every(isWeb);
  return isWeb(option.url);
}

// What the tab was seen loading for this frame (background.js records it).
async function seen(video, tabId, frameId) {
  const { streams = {}, media = {} } = await chrome.storage.session.get(["streams", "media"]);
  const options = [];
  const add = (url) => isWeb(url) && options.push({ kind: isStreamUrl(url) ? "stream" : "file", url });
  add(video.src);
  if (video.src.startsWith("blob:")) {
    const manifests = (streams[tabId] ?? []).filter((s) => s.frameId === frameId).sort((a, b) => a.first - b.first);
    for (const m of manifests) options.push({ kind: "stream", url: m.url });
    const candidates = (media[tabId] ?? []).filter((m) => m.frameId === frameId).slice(0, 8).map((m) => m.url);
    if (candidates.length) options.push({ kind: "media", url: candidates[0], candidates, duration: video.duration });
  }
  return options;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type !== "save" || !sender.tab) return;
  start(message, sender).then(
    () => sendResponse({ ok: true }),
    (e) => {
      console.error(e);
      report({ save: { id: message.id, tabId: sender.tab.id, frameId: sender.frameId } }, "failed", { text: String(e?.message ?? e), record: message.canRecord && !message.record });
      sendResponse({ ok: false });
    }
  );
  return true;
});

async function start({ id, video, source, siteError, canRecord, record, look, quick }, sender) {
  if (siteError) console.warn(siteError);
  // Every other way has failed, and the person has agreed to have the page loaded again.
  // #if dev
  if (globalThis.recordCalmly) quick = false; // test/e2e/capture.mjs
  // #endif
  const options = record ? [{ kind: "capture", url: sender.url, look, quick }] : [...(source?.options ?? []).filter(valid), ...(await seen(video, sender.tab.id, sender.frameId))];
  const title = source?.title || video.title || video.pageTitle || "video";
  const save = { id, tabId: sender.tab.id, frameId: sender.frameId, title, documentUrl: video.frameUrl, pageUrl: sender.tab.url, options, canRecord };
  if (!(await next({ save }))) throw new Error("nothing to download");
}

// #if dev
// For tests on real sites, where the other ways would do: straight to the recording.
globalThis.recordVideo = (message, sender) => start({ ...message, record: true }, sender);
// #endif

/** Starts the save's next option. False when there is none left. */
export async function next({ save }) {
  const [option, ...rest] = save.options;
  if (!option) return false;
  const job = {
    kind: option.kind === "file" ? "direct" : option.kind,
    url: option.url,
    candidates: option.candidates,
    duration: option.duration,
    look: option.look,
    quick: option.quick,
    documentUrl: option.referrer ?? save.documentUrl,
    pageUrl: save.pageUrl,
    title: save.title,
    sourceTabId: save.tabId,
    save: { ...save, options: rest },
  };
  await enqueue([job]);
  return true;
}

/** Tells the button how its save is going. */
export function report(job, state, extra = {}) {
  if (!job?.save) return;
  const { id, tabId, frameId } = job.save;
  chrome.tabs.sendMessage(tabId, { type: "save-state", id, state, ...extra }, { frameId }).catch(() => {});
}
