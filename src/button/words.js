// What the button says and shows for each state of a save. The words are in
// extension/_locales (keys starting with "button").

import { running } from "./saves.js";

function say(key, ...values) {
  try {
    return chrome.i18n.getMessage(key, values);
  } catch {
    return ""; // the extension was updated under the open page
  }
}

const percent = (part) => {
  const whole = Math.min(99, Math.floor(part * 100)); // 100 % is only said by "Downloaded"
  try {
    return new Intl.NumberFormat(chrome.i18n.getUILanguage(), { style: "percent" }).format(whole / 100);
  } catch {
    return `${whole}%`;
  }
};

// Why it failed, for a person: message keys. The worker names the reason, and
// sends a text when that says more ("This video is private").
const REASONS = {
  offline: "buttonOffline",
  network: "buttonSilent",
  refused: "buttonRefused",
  gone: "buttonGone",
  notVideo: "buttonNotFound",
  notFound: "buttonNotFound",
  protected: "buttonProtected",
  diskFull: "buttonNoSpace",
  disk: "buttonNotWritten",
  blocked: "buttonBlocked",
  silence: "buttonSilence", // the button's own: the worker does not answer
};

// The browser's reasons for a broken download, https://developer.chrome.com/docs/extensions/reference/api/downloads#type-InterruptReason
const CODES = [
  [/^USER_CANCELED$/, "cancelled"],
  [/^(NETWORK_DISCONNECTED|NETWORK_FAILED)$/, "offline"],
  [/^(NETWORK_\w+|SERVER_UNREACHABLE|SERVER_FAILED)$/, "network"],
  [/^SERVER_\w+$/, "refused"],
  [/^(FILE_NO_SPACE|FILE_TOO_LARGE)$/, "diskFull"],
  [/^FILE_(BLOCKED|SECURITY_CHECK_FAILED|VIRUS_INFECTED)$/, "blocked"],
  [/^FILE_\w+$/, "disk"],
];

/**
 * The reason in a text that came without one.
 * @param text a code of the browser's, a sentence in the person's language, or a raw error
 */
export function reasonFor(text) {
  text = String(text ?? "").trim();
  for (const [code, reason] of CODES) if (code.test(text)) return reason;
  const is = (...keys) => keys.some((key) => text && text === say(key));
  if (is("errAborted")) return "cancelled";
  if (is("errDrm") || /\bDRM\b/.test(text)) return "protected";
  if (is("errNoTracks", "errMpdNoTracks", "errNoData") || text === "nothing to download") return "notFound";
  const status = Number(text.match(/\bHTTP (\d{3})\b/)?.[1]);
  if (status) return status >= 500 ? "network" : status === 404 || status === 410 ? "gone" : "refused";
  if (/^(TypeError: )?Failed to fetch$/.test(text)) return navigator.onLine ? "network" : "offline";
  return "other";
}

/**
 * The button's face: { state, icon, label, action?, name, progress?, does?, full? }
 *   label   what it says; with `action`, what happened and what a click does
 *   name    the same for a screen reader, complete also when only the icon shows
 *   does    what a click does: "save" (when left out), "record", "stop", "reload" or "nothing"
 *   full    has to be read: not to be cut down to the icon on a small player
 * @param save the save of the video it is on, if any
 * @param alive false once the extension was updated or removed under the page
 */
export function face(save, alive = true) {
  if (!alive) {
    const label = say("buttonReload") || "Reload to download";
    return { state: "failed", icon: "again", does: "reload", full: true, label, name: `${say("buttonUpdated") || "The extension was updated"}. ${label}` };
  }
  const { state } = save ?? {};
  const lines = (label, action) => ({ label, action, name: `${label}. ${action}`, full: true });
  const line = (label, name = label) => ({ label, name });

  if (running(save)) {
    const busy = { state, icon: "ring", does: "nothing", progress: null };
    if (save.stopping) return { ...busy, ...line(say("statusSaving")) };
    // One line: it is there for as long as the stream is recorded.
    if (save.live) return { state, icon: "live", does: "stop", ...line(say("btnStopSave"), `${say("statusRecording")}. ${say("btnStopSave")}`) };
    // Recorded while the page plays it: that takes the person's help.
    if (save.waiting) return { ...busy, icon: "live", ...lines(say("buttonWaiting"), say("buttonPressPlay")) };
    if (state === "recording" && save.progress != null) return { ...busy, progress: save.progress, ...lines(say("buttonRecording", percent(save.progress)), say("buttonLetPlay")) };
    const doing = say(state === "preparing" ? "buttonPreparing" : state === "recording" ? "statusRecording" : "buttonDownloading");
    if (state === "preparing" || save.progress == null) {
      if (save.paused) return { ...busy, icon: "pause", ...(save.text ? lines(say("buttonPaused"), save.text) : line(say("buttonPaused"))) };
      return { ...busy, ...line(doing) };
    }
    const part = percent(save.progress);
    if (save.paused) return { ...busy, icon: "pause", ...(save.text ? lines(say("buttonPaused"), save.text) : line(say("buttonPaused"), `${say("buttonPaused")}, ${part}`)) };
    return { ...busy, progress: save.progress, ...line(part, `${doing}, ${part}`) };
  }
  if (state === "done") {
    const label = say("buttonDownloaded");
    const again = say("buttonDownloadAgain");
    if (!save.silent) return { state, icon: "check", ...line(label, `${label}. ${again}`) };
    return { state, icon: "check", ...lines(label, say("buttonNoSound")), name: `${label}. ${say("buttonNoSound")}. ${again}` };
  }
  if (state === "failed") {
    const what = save.text || say(REASONS[save.reason] ?? "buttonFailed");
    if (save.reason === "protected") return { state, icon: "alert", does: "nothing", ...lines(what, say("buttonCannot")) };
    if (save.record) return { state, icon: "alert", does: "record", ...lines(what, say("buttonRecord")) };
    const next = { notFound: "buttonPlayFirst", notVideo: "buttonPlayFirst" }[save.reason] ?? "buttonTryAgain";
    return { state, icon: "alert", does: "save", ...lines(what, say(next)) };
  }
  return { state: "idle", icon: "arrow", ...line(say("buttonDownload"), say("buttonDownloadThis")) };
}
