// The jobs of this document. Each has its requests, its files, and tells the
// worker how it goes until it is done or has failed. The result stays, for
// chrome.downloads to read, until the worker revokes it. So does the last
// message: the worker may have been stopped just when it came, and asks for
// what it missed when it starts again.

import { UserError, failure } from "./errors.js";
import { Net } from "./net.js";

export const jobs = new Map(); // key -> { stop(), fileNames, url? }
const last = new Map(); // key -> the job's last message

export function send(message) {
  if (message.key != null) last.set(message.key, message);
  return chrome.runtime.sendMessage(message).catch(() => {});
}

const progress = (key, state) => ({ type: "stream-progress", key, live: false, progress: 0, seconds: 0, bytes: 0, total: null, ...state });

/** The last message of every job that has not been revoked. */
export const answers = () => [...new Set([...jobs.keys(), ...last.keys()])].map((key) => last.get(key) ?? progress(key));

// The folder for the files. What an earlier document left there (a crash, a
// browser restart) goes first.
export const opfs = navigator.storage.getDirectory().then(async (dir) => {
  const names = [];
  for await (const name of dir.keys()) names.push(name);
  await Promise.all(names.map((name) => dir.removeEntry(name).catch(() => {})));
  return dir;
});

async function removeFiles({ fileNames }) {
  const dir = await opfs;
  await Promise.all(fileNames.map((name) => dir.removeEntry(name).catch(() => {})));
}

/** The worker has no more use for a job, running or not. */
export function revoke(key) {
  const done = cleanup(key);
  last.delete(key);
  return done;
}

/** Ends a job and frees all it holds. */
export async function cleanup(key) {
  const job = jobs.get(key);
  if (!job) return;
  jobs.delete(key);
  if (job.url) URL.revokeObjectURL(job.url);
  else (job.cancel ?? job.stop)();
  await removeFiles(job);
}

// Often while something moves, and once a second in any case: silence means to
// the worker that this document is gone.
function tellProgress(key, job) {
  const startedAt = Date.now();
  let told = { at: 0 };
  const tell = () => {
    if (jobs.get(key) !== job) return;
    const now = Date.now();
    const done = Math.max(told.done ?? 0, Math.min(1, job.progress() || 0));
    const bytes = job.bytes();
    const state = JSON.stringify(job.state);
    if (done === told.done && bytes === told.bytes && state === told.state && now - told.at < 950) return;
    told = { done, bytes, state, at: now };
    send(progress(key, { live: job.live, progress: done, seconds: (now - startedAt) / 1000, bytes, total: job.total(), ...job.state }));
  };
  tell();
  return setInterval(tell, 250);
}

/**
 * Does a job from start to end. `work(job)` returns { blob, ext, silent,
 * lesser }; `lesser` is how many lines the picture has, if there is a better
 * one that could not be had. It uses job.net for its requests and job.newFile()
 * for its files, and may call job.goLive(). It may set job.stop() (what the
 * worker's "stop" does; otherwise it cancels), job.cancel(), the functions
 * progress(), bytes() and total(), and job.state, more fields for the progress
 * messages.
 */
export async function perform(key, { tag, init, texts, page }, work) {
  const net = new Net({ tag, init, texts, page });
  const cancel = () => net.abort(new UserError("errAborted"));
  const job = {
    net,
    startedAt: Date.now(),
    fileNames: [],
    live: false,
    goLive() {
      job.live = true;
      send({ type: "stream-live", key });
    },
    stop: cancel,
    cancel,
    progress: () => 0,
    bytes: () => net.received,
    total: () => null,
    state: {},
    async newFile() {
      const name = `${crypto.randomUUID()}.part`;
      job.fileNames.push(name);
      return (await opfs).getFileHandle(name, { create: true });
    },
  };
  jobs.set(key, job);
  const reporter = tellProgress(key, job);
  try {
    const { blob, ext, silent, lesser } = await work(job);
    net.signal.throwIfAborted();
    if (!blob.size) throw new UserError("errNoData");
    job.url = URL.createObjectURL(blob);
    send({ type: "stream-done", key, files: [{ url: job.url, suffix: "", ext, size: blob.size }], ...(silent && { silent }), ...(lesser && { lesser }) });
  } catch (e) {
    // Once everything was stopped, errors are only its echo.
    const cause = net.signal.aborted ? net.signal.reason : e;
    if (jobs.get(key) !== job) {
      await removeFiles(job); // revoked meanwhile: now they are closed
      return;
    }
    console.error(cause);
    await cleanup(key);
    send({ type: "stream-failed", key, ...failure(cause) });
  } finally {
    clearInterval(reporter);
    cancel(); // whatever still waits for something
  }
}
