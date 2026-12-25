// What the offscreen document does for the worker (src/offscreen): it makes one
// file of a stream, or fetches a file that chrome.downloads cannot get.
//
// The document lives on when the worker is stopped. It keeps the last message
// of every job until the job is revoked, so a message that got lost with the
// worker is asked for again.

import { Failure } from "./failure.js";

const SILENCE = 10_000; // it reports at least once a second
const jobs = new Map(); // key -> { resolve, reject, hear, heard }

const exists = async () => (await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length > 0;
const send = (message) => chrome.runtime.sendMessage({ target: "offscreen", ...message }).catch(() => {});

// One after another: a second document cannot be created, and one that is
// being closed must not be given work.
let doors = Promise.resolve();
const inTurn = (fn) => (doors = doors.then(fn, fn));

const open = () =>
  inTurn(async () => {
    if (await exists()) return;
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["BLOBS"],
      justification: "Convert HLS/DASH streams to MP4 and hand them to chrome.downloads as blob URLs",
    });
  });

/** The document's jobs: key -> last message. Null when there is no document. */
async function ask() {
  if (!(await exists())) return null;
  const answer = (await send({ type: "jobs" })) ?? [];
  return new Map(answer.map((m) => (typeof m === "string" ? [m, { key: m }] : [m.key, m])));
}

/** The document is gone, and the job with it (it crashed, or ran out of memory). */
export class Lost extends Error {}

/**
 * Has the document do `job`, or goes on waiting when it is at it already.
 * Gives { url, ext, size, silent }. `hear` gets the messages on the way.
 */
export async function doJob(job, hear, { again = false } = {}) {
  const result = new Promise((resolve, reject) => jobs.set(job.key, { resolve, reject, hear, heard: Date.now() }));
  result.catch(() => {});
  try {
    const known = again && (await ask())?.get(job.key);
    if (known) route(known);
    else {
      await open();
      send(job);
    }
    const { files, silent = false } = await result;
    return { ...files[0], silent };
  } finally {
    jobs.delete(job.key);
  }
}

function route(m) {
  const job = jobs.get(m.key);
  if (!job) return;
  job.heard = Date.now();
  if (m.type === "stream-done") job.resolve(m);
  else if (m.type === "stream-failed") job.reject(new Failure(m.reason === "disk" ? "diskFull" : m.reason ?? "other", JSON.stringify(m.error), m.error));
  else if (m.type) job.hear(m);
}

chrome.runtime.onMessage.addListener((m, sender) => {
  if (!sender.tab && /^stream-/.test(m?.type)) route(m);
});

/** Now and then: is the document still there? `slept`: ms this PC was asleep. */
export async function checkJobs(slept) {
  for (const [key, job] of jobs) {
    job.heard += slept;
    if (Date.now() - job.heard < SILENCE) continue;
    job.heard = Date.now();
    const known = (await ask())?.get(key);
    if (known) route(known);
    else jobs.get(key)?.reject(new Lost());
  }
}

/** Ends a recording; its file is kept. Any other job is given up. */
export const stopJob = (key) => send({ type: "stop", key });

/** Forgets a job, its file, and its requests if it still has any. */
export const revokeJob = (key) => send({ type: "revoke", key });

/** Nobody waits for any other job than these: what a stopped worker left behind. */
export async function keepJobs(keys) {
  for (const key of (await ask())?.keys() ?? []) if (!keys.includes(key)) await revokeJob(key);
}

/** Files of a document that was closed together with the browser. (A new document clears them away as well.) */
export const sweep = () =>
  inTurn(async () => {
    if (await exists()) return;
    const folder = await navigator.storage.getDirectory();
    for await (const name of folder.keys()) await folder.removeEntry(name).catch(() => {});
  });

/** The document takes tens of MB. */
export const close = () =>
  inTurn(async () => {
    if (!jobs.size && (await exists())) await chrome.offscreen.closeDocument().catch(() => {});
  });
