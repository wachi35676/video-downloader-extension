// One click on a video's own button (src/button) saves that video.
//
// The click brings a Source from the site's own script (src/page/sites) when
// there is one: a list of options, best first. What the tab was seen loading
// is added after those. The options are tried in turn until one gives a file;
// only when the last one fails does the button say so.
//
// Everything in the message comes from a page and is not trusted: only
// http(s) addresses are used (seen.js also gives blob: addresses it has
// checked), and the file always gets a media extension.

import { enqueue } from "./background.js";
import { readInPage, seen } from "./seen.js";

const KINDS = ["file", "stream", "media", "youtube"];
const isWeb = (url) => typeof url === "string" && /^https?:\/\//i.test(url);

function valid(option) {
  if (!option || !KINDS.includes(option.kind)) return false;
  if (option.kind === "media") return Array.isArray(option.candidates) && option.candidates.length > 0 && option.candidates.every(isWeb);
  return isWeb(option.url);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type !== "save" || !sender.tab) return;
  start(message, sender).then(
    () => sendResponse({ ok: true }),
    (e) => {
      console.error(e);
      report({ save: { id: message.id, tabId: sender.tab.id, frameId: sender.frameId } }, "failed", { text: String(e?.message ?? e) });
      sendResponse({ ok: false });
    }
  );
  return true;
});

async function start({ id, video, source, siteError }, sender) {
  if (siteError) console.warn(siteError);
  const found = await seen(video, sender.tab.id, sender.frameId, sender.documentId);
  const options = [...(source?.options ?? []).filter(valid), ...found.options];
  const title = source?.title || found.title || video.title || video.pageTitle || "video";
  const save = { id, tabId: sender.tab.id, frameId: sender.frameId, title, documentUrl: video.frameUrl, pageUrl: sender.tab.url, options };
  if (!(await next({ save }))) throw new Error(chrome.i18n.getMessage(found.why));
}

/** Starts the save's next option. False when there is none left. */
export async function next({ save }) {
  let [option, ...rest] = save.options;
  if (!option) return false;
  if (option.kind === "page") {
    // Only the page can load this one; it hands over what it read.
    try {
      const read = await readInPage(save, option.url, (progress) => report({ save }, "downloading", { progress }));
      option = { ...option, ...read, kind: "file" };
    } catch (e) {
      console.warn(e);
      return next({ save: { ...save, options: rest } });
    }
  }
  const job = {
    kind: option.kind === "file" ? "direct" : option.kind,
    url: option.url,
    ext: option.ext,
    texts: option.texts,
    candidates: option.candidates,
    duration: option.duration,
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
