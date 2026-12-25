// The browser's own downloads, as far as this extension asked for them.

import { Cancelled, Failure } from "./failure.js";

const calls = new Set(); // download() calls without an answer yet
const watched = new Map(); // download id -> { resolve, reject, hear, patience, bytes, moved }
const NO_ANSWER = 30_000; // until the server answers, a download is not in the list and cannot be cancelled

export const isOurs = (item) => item.byExtensionId === chrome.runtime.id;

/** Resolves to the id of the new download. */
export async function download(url, filename) {
  const call = chrome.downloads.download({ url, filename, conflictAction: "uniquify", saveAs: false });
  calls.add(call);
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

/** Until every download() call has its id; a moment at most. */
export const settled = () => Promise.race([Promise.allSettled([...calls]), new Promise((r) => setTimeout(r, 2000))]);

/** A download that was asked for before the worker was stopped, if the browser has it. */
export async function findDownload(url, since) {
  const items = await chrome.downloads.search({ url, orderBy: ["-startTime"], limit: 10 });
  return items.filter((item) => isOurs(item) && Date.parse(item.startTime) >= since - 1000).map((item) => item.id);
}

const naming = new Set(); // ids of downloads the browser has asked this worker to name

export const noteNaming = (id) => naming.add(id);

/**
 * Was a worker asked for this download's name that has been stopped since? The
 * browser does not ask again; after 15 s it takes the name from the address.
 */
export async function isNameless(id) {
  for (let i = 0; i < 4; i++) {
    const [item] = await chrome.downloads.search({ id });
    if (item?.state !== "in_progress" || item.filename || naming.has(id)) return false;
    await new Promise((r) => setTimeout(r, 250));
  }
  return true;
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
