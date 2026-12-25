// What the button says and shows for each state of a save. The words are in
// extension/_locales (keys starting with "button").

import { running } from "./saves.js";

// Once the extension is gone its words are, too: what has to be said then.
const kept = { buttonPreparing: "", buttonStopped: "", buttonReload: "" };

function say(key, ...values) {
  try {
    return chrome.i18n.getMessage(key, values);
  } catch {
    return kept[key] ?? "";
  }
}

function count(value, options) {
  let language; // the browser's own will do when the extension is gone
  try {
    language = chrome.i18n.getUILanguage();
  } catch {}
  return new Intl.NumberFormat(language, options).format(value);
}
const percent = (part) => count(Math.min(99, Math.floor(part * 100)) / 100, { style: "percent" }); // 100 % is only said by "Downloaded"

/** "40 sec", "3 min", "1.5 hr": rounded up. */
function lasting(seconds) {
  const [value, unit] = seconds < 55 ? [Math.ceil(seconds / 10) * 10, "second"] : seconds < 5400 ? [Math.ceil(seconds / 60), "minute"] : [Math.ceil(seconds / 1800) / 2, "hour"];
  return count(value, { style: "unit", unit });
}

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

/** The words that take turns on the button while a video is downloaded. */
export const usual = () => [...["buttonDownload", "buttonPreparing", "buttonDownloading", "buttonDownloaded"].map((key) => say(key)), percent(1)];

/**
 * The button's face: { state, icon, label, action?, note?, name, progress?, does?, full? }
 *   label   what it says; with `action`, what happened and what a click does; `note`: what that costs
 *   name    the same for a screen reader, complete also when only the icon shows
 *   does    what a click does: "save" (when left out), "record", "stop", "reload" or "nothing"
 *   full    has to be read: not to be cut down to the icon on a small player
 * @param save the save of the video it is on, if any
 */
export function face(save) {
  for (const key in kept) kept[key] ||= say(key);
  const { state } = save ?? {};
  const lines = (label, action, note) => ({ label, action, ...(note && { note }), name: [label, action, note].filter(Boolean).join(". "), full: true });
  const line = (label, name = label) => ({ label, name });

  if (running(save)) {
    const busy = { state, icon: "ring", does: "nothing", progress: null };
    if (save.stopping) return { ...busy, ...line(say(save.live ? "statusSaving" : "buttonStopping")) };
    // One line: it is there for as long as the stream is recorded.
    if (save.live) return { state, icon: "live", does: "stop", ...line(say("btnStopSave"), `${say("statusRecording")}. ${say("btnStopSave")}`) };
    // Recorded while the page plays it: that takes the person's help, and can be called off.
    if (save.waiting) return { ...busy, icon: "live", ...lines(say("buttonWaiting"), say(save.waiting === "advert" ? "buttonAfterAdvert" : "buttonPressPlay")) };
    if (state === "recording") {
      const label = save.progress == null ? say("statusRecording") : say("buttonRecording", percent(save.progress));
      return { ...busy, does: "stop", progress: save.progress, ...lines(label, say("buttonKeepOpen")) };
    }
    const doing = say(state === "preparing" ? "buttonPreparing" : "buttonDownloading");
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
    const but = save.silent ? say("buttonNoSound") : save.lesser ? say("buttonLesser", String(save.lesser)) : "";
    if (!but) return { state, icon: "check", ...line(label, `${label}. ${again}`) };
    return { state, icon: "check", ...lines(label, but), name: `${label}. ${but}. ${again}` };
  }
  if (state === "failed") {
    if (save.reason === "stopped") return { state, icon: "again", does: "reload", ...lines(say("buttonStopped"), say("buttonReload")) };
    const what = save.text || say(REASONS[save.reason] ?? "buttonFailed");
    if (save.reason === "protected") return { state, icon: "alert", does: "nothing", ...lines(what, say("buttonCannot")) };
    // Nobody shall load a page again without knowing it, nor what it takes.
    if (save.record && save.takes) return { state, icon: "alert", does: "record", ...lines(what, say("buttonRecord", lasting(save.takes)), save.typed && say("buttonTyped")) };
    const next = { notFound: "buttonPlayFirst", notVideo: "buttonPlayFirst" }[save.reason] ?? "buttonTryAgain";
    return { state, icon: "alert", does: "save", ...lines(what, say(next)) };
  }
  return { state: "idle", icon: "arrow", ...line(say("buttonDownload"), say("buttonDownloadThis")) };
}
