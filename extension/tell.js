// What the person gets to see of a save: the state of the button it was asked
// from, a Windows notification when there is no button to see any more, and the
// number on the toolbar icon.

import { running, titleOf } from "./store.js";

// A message from the offscreen document: { key, substitutions } (which may
// nest) or plain text.
const t = (m) => (typeof m === "string" ? m : chrome.i18n.getMessage(m.key, (m.substitutions ?? []).map(t)) || m.key);

const TEXTS = {
  offline: "errOffline",
  network: "errNetwork",
  refused: "errRefused",
  gone: "errGone",
  notVideo: "errNotVideo",
  protected: "errDrm",
  disk: "errNotWritten",
  diskFull: "errDisk",
  blocked: "errBlocked",
  notFound: "errNotFound",
  other: "errOther",
};

// Of several failures, the one that says most about what to do.
const TELLING = ["offline", "diskFull", "disk", "blocked", "protected", "refused", "gone", "notVideo", "network", "other", "wrong", "silent", "lost"];

/**
 * Why none of the options gave the video: { reason, text, record, takes }.
 * `text` only when it says more than the reason does: "This video is private".
 * `record`: the button may offer to record it, and it takes about so many seconds.
 */
export function verdict(save) {
  const why = reasonOf(save);
  return { ...why, ...(save.canRecord && RECORDABLE.includes(why.reason) && { record: true, takes: save.takes }) };
}

// With these, playing the video through can still work.
const RECORDABLE = ["network", "refused", "gone", "notVideo", "notFound", "other"];

function reasonOf({ failures, why }) {
  const [worst] = failures.toSorted((a, b) => TELLING.indexOf(a.reason) - TELLING.indexOf(b.reason));
  if (!worst) return why === "seenProtected" ? { reason: "protected" } : { reason: "notFound", text: why && why !== "seenNothing" ? chrome.i18n.getMessage(why) : null };
  const special = failures.find(({ text }) => /^(yt|rec)_/.test(text?.key));
  if (special) return { reason: special.reason, text: t(special.text) };
  return { reason: { wrong: "notFound", silent: "notFound", lost: "other" }[worst.reason] ?? (worst.reason in TEXTS ? worst.reason : "other") };
}

/**
 * What a button may know of a save. `lesser`: the lines of what was saved, when
 * the site has better. `typed`: to be recorded, the page is loaded again, and
 * something the person has typed is lost. `path` and `waiting` are of a
 * recording: which player, and what it waits for, the person or an advert.
 */
export const view = ({ show: { state, progress = null, paused = false, live = false, silent = false, lesser, reason = null, text = null, record, takes, typed, path, waiting } }) => ({ state, progress, paused, live, silent, lesser, reason, text, record, takes, typed, path, waiting });

const SOON = 3000;

/** To every button that waits for this save: "shown", "hidden" or "gone" for each. */
export function tell(save) {
  const message = { type: "save-state", ...view(save) };
  return Promise.all(
    save.asked.map(({ id, tabId, documentId }) =>
      // The button answers false when the person cannot see it now. For a
      // recording the page is loaded again: its frame is another document then.
      Promise.race([
        chrome.tabs.sendMessage(tabId, { ...message, id }, save.record ? { frameId: save.frameId } : { documentId }).then((shown) => (shown === false ? "hidden" : "shown"), () => "gone"),
        // Edge has put the tab to sleep: it hears the message when it wakes up.
        new Promise((resolve) => setTimeout(resolve, SOON, "hidden")),
      ])
    )
  );
}

// --- Notifications -------------------------------------------------------------------

// They reach the person on any page. A "saved" notification is named after its
// download, so a click can show the file.
function notify(id, message) {
  chrome.notifications.create(id, { type: "basic", iconUrl: "icons/icon128.png", title: chrome.i18n.getMessage("extName"), message });
}

chrome.notifications.onClicked.addListener((id) => {
  const downloadId = Number(id.match(/^saved:(\d+)$/)?.[1]);
  if (downloadId) chrome.downloads.show(downloadId);
  chrome.notifications.clear(id);
});

const shortTitle = (title) => (title.length > 60 ? `${title.slice(0, 59)}…`.toWellFormed() : title);

/** The end of a save: on its button or, when nobody can see that, as a notification. */
export async function announce(save) {
  const { state, reason, text } = save.show;
  const answers = await tell(save);
  if (state === "cancelled") return;
  const title = shortTitle(titleOf(save) || "video");
  if (state === "done") {
    // Edge shows the finished download as well: only when the page is gone.
    if (answers.every((answer) => answer === "gone")) notify(`saved:${save.now.downloadId}`, chrome.i18n.getMessage("notifySaved", title));
  } else if (!answers.includes("shown")) notify(`failed:${save.key}`, chrome.i18n.getMessage("notifyFailed", [title, text ?? chrome.i18n.getMessage(TEXTS[reason])]));
}

/** A stream without an end, asked for from the popup: say how to end it. */
export const announceRecording = (save) => save.asked.length || notify(`live:${save.key}`, chrome.i18n.getMessage("notifyRecording"));

// --- Toolbar icon ----------------------------------------------------------------------

let badge = null;

/** How many are on their way; a percentage when it is one; REC while only a live stream is recorded. */
export function showBadge() {
  const saves = running();
  const live = saves.some((save) => save.live);
  const finite = saves.filter((save) => !save.live);
  const { progress } = finite[0]?.show ?? {};
  const text = finite.length === 1 && progress > 0 ? `${Math.floor(progress * 100)}%` : finite.length ? String(finite.length) : live ? "REC" : "";
  if (badge === `${text} ${live}`) return;
  badge = `${text} ${live}`;
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color: live ? "#d32f2f" : "#555" });
  chrome.action.setTitle({ title: chrome.i18n.getMessage(live ? "actionTitleRecording" : "extName") });
}
