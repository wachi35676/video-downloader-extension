// The browser's own downloads, as far as this extension asked for them.

import { Cancelled, Failure } from "./failure.js";

const calls = new Map(); // download() call without an answer yet -> its address
const watched = new Map(); // download id -> { resolve, reject, hear, patience, bytes, moved }
const NO_ANSWER = 30_000; // until the server answers, a download is not in the list and cannot be cancelled

export const isOurs = (item) => item.byExtensionId === chrome.runtime.id;

/** An address the way the browser's list has it. */
export function listed(address) {
  const url = new URL(address);
  url.hash = "";
  return url.href;
}

/**
 * Resolves to the id of the new download. `url` as listed() gives it. `known(id)`
 * is called at once: who waits for settled() finds the id in its place.
 */
export async function download(url, filename, known) {
  const call = chrome.downloads.download({ url, filename, conflictAction: "uniquify", saveAs: false });
  call.then(known, () => {});
  calls.set(call, url);
  let timer;
  const late = new Promise((_, reject) => (timer = setTimeout(reject, NO_ANSWER, new Failure("network", "no answer to the download"))));
  try {
    return await Promise.race([call, late]);
  } catch (e) {
    if (e instanceof Failure) call.then(drop, () => {}); // it comes after all: nobody waits for it now
    throw e;
  } finally {
    clearTimeout(timer);
    calls.delete(call);
  }
}

/** Until the download() calls for this address have their ids; a moment at most. */
export const settled = (url) => Promise.race([Promise.allSettled([...calls].filter(([, at]) => at === url).map(([call]) => call)), new Promise((r) => setTimeout(r, 2000))]);

/**
 * Looks for a download that was asked for at `since`, before the worker was
 * stopped, and offers the ids it finds to `take(ids)` until that says true. The
 * browser lists a download only when the server has answered, so it may take a
 * while; asking again meanwhile would save the file twice.
 */
export async function findDownload(url, since, take) {
  const patience = url.startsWith("blob:") ? 2000 : NO_ANSWER;
  for (;; await new Promise((r) => setTimeout(r, 500))) {
    const items = await chrome.downloads.search({ url, orderBy: ["-startTime"], limit: 10 });
    await settled(url); // it may be what another save has just asked for
    if (take(items.filter((item) => isOurs(item) && Date.parse(item.startTime) >= since - 1000).map(({ id }) => id))) return;
    if (Date.now() - since > patience) return;
  }
}

const naming = new Set(); // ids of downloads the browser has asked this worker to name

export const noteNaming = (id) => naming.add(id);

/**
 * Did this download not get its `name`? The browser asks for it once. When that
 * worker was stopped before it answered, the download waits 15 s, and then gets
 * a name from the address, "9f86d081-884c.mp4".
 */
export async function isMisnamed(id, name) {
  for (let i = 0; i < 4; i++) {
    const [item] = await chrome.downloads.search({ id });
    if (!item || naming.has(id)) return false;
    if (item.filename) return !isNamed(item.filename, name);
    if (item.state !== "in_progress") return false;
    await new Promise((r) => setTimeout(r, 250));
  }
  return true;
}

// The browser adds " (1)", and cuts a name that is too long for its folder.
function isNamed(path, name) {
  const [is, wanted] = [path.split(/[\\/]/).pop(), name].map((text) => text.replace(/( \(\d+\))?\.\w+$/, "").replaceAll("%", "_"));
  return is === wanted || (is.length > 20 && wanted.startsWith(is));
}

/** Leaves neither a file nor an entry in the list. */
export async function drop(id) {
  if (id == null) return;
  const [item] = await chrome.downloads.search({ id });
  if (!item) return;
  if (item.state === "complete") await chrome.downloads.removeFile(id).catch(() => {});
  else await chrome.downloads.cancel(id).catch(() => {});
  await chrome.downloads.erase({ id }).catch(() => {});
}

/** Copies that broke off when the browser was closed. What they were copied from is gone. */
export async function dropBroken() {
  const items = await chrome.downloads.search({ state: "interrupted" });
  for (const item of items) if (isOurs(item) && item.url.startsWith("blob:")) await drop(item.id);
}

// --- Watching ----------------------------------------------------------------------

/**
 * Resolves to the finished item. `hear({ progress, paused, asking })` on the
 * way; `asking`: what the browser wants to know from the person, "keep" or
 * "where"; `patience`: ms without a single byte.
 */
export function watch(id, hear, patience) {
  return new Promise((resolve, reject) => {
    watched.set(id, { resolve, reject, hear, patience, bytes: -1, moved: Date.now(), since: Date.now(), resumed: 0 });
    look(id);
  }).finally(() => watched.delete(id));
}

const REASONS = [
  [/^FILE_NO_SPACE$/, "diskFull"],
  [/^FILE_(VIRUS_INFECTED|BLOCKED|SECURITY_CHECK_FAILED)$/, "blocked"],
  [/^FILE_/, "disk"],
  [/^SERVER_(UNAUTHORIZED|FORBIDDEN|CERT_PROBLEM)$/, "refused"],
  [/^SERVER_BAD_CONTENT$/, "gone"],
];
const FINE = new Set(["safe", "accepted", "allowlistedByPolicy", "deepScannedSafe", "asyncScanning"]);

async function look(id) {
  const [item] = await chrome.downloads.search({ id });
  const watcher = watched.get(id);
  if (!watcher) return;
  if (!item) return watcher.reject(new Cancelled("removed from the list"));
  if (item.state === "complete") return watcher.resolve(item);
  if (item.state === "interrupted") return interrupted(item, watcher);

  // "Ask me where to save each file": it has no name until that is answered.
  const asking = !FINE.has(item.danger) ? "keep" : !item.filename && Date.now() - watcher.since > 2000 ? "where" : null;
  if (item.bytesReceived !== watcher.bytes || item.paused || asking || !item.filename) {
    watcher.bytes = item.bytesReceived;
    watcher.moved = Date.now();
  } else if (item.totalBytes > 0 && item.bytesReceived >= item.totalBytes) {
    watcher.moved = Date.now(); // all here: being checked, or waiting for "Save as"
  } else if (Date.now() - watcher.moved > watcher.patience) {
    return watcher.reject(new Failure("network", "the download stands still"));
  }
  watcher.hear({ progress: item.totalBytes > 0 ? item.bytesReceived / item.totalBytes : null, bytes: item.bytesReceived, paused: item.paused, asking });
}

function interrupted(item, watcher) {
  if (item.error === "USER_CANCELED") return watcher.reject(new Cancelled("cancelled in the list"));
  // The connection of this PC is gone: it goes on when that is back, unless it takes too long.
  if (/^NETWORK_/.test(item.error) && !navigator.onLine && Date.now() - watcher.moved < 60_000) return watcher.hear({ progress: null, bytes: item.bytesReceived, paused: true, asking: null });
  if (/^NETWORK_/.test(item.error) && item.canResume && watcher.resumed++ < 3 && navigator.onLine) return void chrome.downloads.resume(item.id).catch(() => {});
  watcher.reject(new Failure(REASONS.find(([error]) => error.test(item.error))?.[1] ?? "network", item.error));
}

/** Ends the watching with `failure`; what the browser does with the download then does not count. */
export const giveUp = (id, failure) => watched.get(id)?.reject(failure);

const again = (id) => watched.has(id) && look(id).catch(() => {});
chrome.downloads.onChanged.addListener(({ id }) => again(id));
chrome.downloads.onErased.addListener(again);

/** Now and then: how far are they? `slept`: ms this PC was asleep. */
export function checkDownloads(slept) {
  for (const [id, watcher] of watched) {
    watcher.moved += slept;
    again(id);
  }
}
