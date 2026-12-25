// Runs the engine (src/offscreen) in Node, without a browser: the worker's
// messages and the browser's file store are stand-ins, the rest is the real
// thing.

import { resolveObjectURL } from "node:buffer";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DOMParser } from "@xmldom/xmldom";

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "vdl-engine-"));
process.on("exit", () => fs.rmSync(folder, { recursive: true, force: true }));

// --- The browser's part

// Like FileSystemWritableFileStream: a stream with a write() of its own.
class Writable extends WritableStream {
  constructor(file) {
    const fd = fs.openSync(file, "w");
    super({
      write: ({ position, data }) => void fs.writeSync(fd, data, 0, data.length, position),
      close: () => fs.closeSync(fd),
      abort: () => fs.closeSync(fd),
    });
  }
  async #with(work) {
    const writer = this.getWriter();
    try {
      return await work(writer);
    } finally {
      writer.releaseLock();
    }
  }
  write = (chunk) => this.#with((w) => w.write(chunk));
  close = () => this.#with((w) => w.close());
  abort = () => this.#with((w) => w.abort());
}

export const files = () => fs.readdirSync(folder).filter((f) => f.endsWith(".part"));
const directory = {
  async *keys() {
    yield* files();
  },
  removeEntry: async (name) => fs.rmSync(path.join(folder, name)),
  getFileHandle: async (name) => {
    const file = path.join(folder, name);
    fs.writeFileSync(file, "");
    return { createWritable: async () => new Writable(file), getFile: () => fs.openAsBlob(file) };
  },
};
Object.defineProperty(globalThis, "navigator", { value: { onLine: true, storage: { getDirectory: async () => directory } }, configurable: true });

globalThis.DOMParser ??= DOMParser;

/** Functions that hear every message to the worker. */
export const listeners = new Set();
globalThis.chrome = { runtime: { sendMessage: async (message) => listeners.forEach((hear) => hear(message)) } };

const { perform, answers, revoke } = await import("../../src/offscreen/jobs.js");
const { saveStream, saveMedia } = await import("../../src/offscreen/finished.js");
const { fetchFile } = await import("../../src/offscreen/file.js");
export { answers, perform, revoke };

let count = 0;

/**
 * Sends one of the worker's messages ({ type: "stream" | "media" | "file", … })
 * and waits for the end. Resolves to { done, file, ms } or { failed, ms }, both
 * with all `messages` and the one that was `kept`. `during(message, key)` hears
 * them as they come.
 */
export async function ask(message, { during } = {}) {
  message = { page: "http://localhost/", ...message };
  const key = `job-${++count}`;
  const messages = [];
  const startedAt = performance.now();
  const hear = (m) => {
    if (m.key !== key) return;
    messages.push(m);
    during?.(m, key);
  };
  listeners.add(hear);
  const error = console.error;
  console.error = () => {};
  try {
    const work = { stream: (job) => saveStream(job, message.url, message), media: (job) => saveMedia(job, message), file: (job) => fetchFile(job, message) };
    await perform(key, message, work[message.type]);
  } finally {
    console.error = error;
    listeners.delete(hear);
  }
  const ms = Math.round(performance.now() - startedAt);
  const find = (type) => messages.find((m) => m.type === type);
  const done = find("stream-done");
  let file = null;
  if (done) {
    const [{ url, ext }] = done.files;
    file = path.join(folder, `${key}${ext}`);
    await fs.promises.writeFile(file, resolveObjectURL(url).stream());
  }
  const kept = answers().find((m) => m.key === key);
  await revoke(key);
  return { kept, done, failed: find("stream-failed"), file, ms, messages };
}
