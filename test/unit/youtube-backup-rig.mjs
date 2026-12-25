// Saves by the player's own requests in Node, without a browser. YouTube's
// media server is the strict stand-in (test/fixtures/youtube-backup), and so
// are the page and the messages to the worker. The rest is the real thing,
// down to the file that comes out.

import { execFileSync } from "node:child_process";
import { resolveObjectURL } from "node:buffer";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { keep, requestFor, wholeRequest } from "../../extension/youtube-requests.js";
import { choose } from "../../src/offscreen/youtube-backup/formats.js";
import { readRequest } from "../../src/offscreen/youtube-backup/request.js";
import { Session, Track } from "../../src/offscreen/youtube-backup/session.js";
import { NotThisWay } from "../../src/offscreen/youtube-status.js";
import { clip } from "../fixtures/youtube-backup/clips.mjs";
import { addressOf, playerRequest, serveSabr } from "../fixtures/youtube-backup/sabr-server.mjs";
import { files, listeners, perform, revoke } from "./engine-rig.mjs";

const fetchAnywhere = globalThis.fetch;
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), "vdl-backup-"));
process.on("exit", () => fs.rmSync(OUT, { recursive: true, force: true }));

/** While `work(server)` runs, googlevideo is the stand-in, with `options` (OPTIONS and EVENTS in sabr-server.mjs). */
export async function withServer(options, work) {
  const server = await serveSabr(options);
  globalThis.fetch = (address, init) => server.fetch(address, init);
  try {
    return await work(server);
  } finally {
    globalThis.fetch = fetchAnywhere;
    await server.close();
  }
}

/**
 * One Session for a clip, from what its page's player sent. `sent` goes to
 * playerRequest(), `more` to the Session. Resolves to { error, session, bytes,
 * tracks, whole }; `whole`: every byte of the files is there, once, in order.
 */
export async function download(name, { sent, quality = {}, ...more } = {}) {
  const video = clip(name);
  const { url, body } = playerRequest(video, sent);
  let bytes = 0;
  const tracks = choose(video.formats, quality, video.seconds).map((file) => {
    const pieces = [];
    const out = { closed: 0, write: (piece) => pieces.push(piece), close: () => out.closed++ };
    return Object.assign(new Track({ ...file, out }), { data: () => Buffer.concat(pieces) });
  });
  const session = new Session({
    ...{ url, page: readRequest(body), real: sent?.real ?? true, videoId: video.videoId, seconds: video.seconds, tracks },
    ...{ signal: new AbortController().signal, onBytes: (n) => (bytes += n), retryAfter: 1, ...more },
  });
  const error = await session.run().then(() => null, (e) => e);
  const file = ({ id }) => video.formats.find((f) => f.itag === id.itag && (f.xtags ?? "") === id.xtags).file;
  const whole = tracks.every((t) => t.data().equals(fs.readFileSync(file(t))));
  return { error, session, tracks, bytes, whole, size: tracks.reduce((sum, t) => sum + t.size, 0) };
}

// --- The page and the worker ------------------------------------------------------------

/** What readPlayer() finds in the page of a clip, as a Short. */
export function playerOf(name, more = {}) {
  const video = clip(name);
  return { status: "OK", reason: "", seconds: Math.round(video.seconds), live: false, short: true, media: addressOf(video), formats: video.formats, advert: false, more: true, ...more };
}

/** A tab with that player in it, and what the worker has kept of its requests. `sent`: [when (ms), options for playerRequest()]. */
export function tabWith(name, { player = {}, sent = [[0, {}]] } = {}) {
  const from = Date.now();
  let kept = [];
  const due = [...sent];
  const tab = { videoId: clip(name).videoId, player: playerOf(name, player), questions: [] };
  tab.answer = async (message) => {
    while (due.length && Date.now() - from >= due[0][0]) {
      const { url, body } = playerRequest(clip(name), due.shift()[1]);
      kept = keep(kept, wholeRequest(url, body));
    }
    tab.questions.push(message.type);
    // As messages do: what goes through is a copy.
    if (message.type === "youtube-player") return structuredClone(message.id === clip(name).videoId ? tab.player : null);
    if (message.type === "youtube-request") return structuredClone(requestFor(kept, message));
  };
  return tab;
}

const { downloadBackup } = await import("../../src/offscreen/youtube-backup.js");
let count = 0;

/**
 * Saves the video of a tab as the engine does (perform() in jobs.js). Resolves
 * to { file, error, elsewhere, steps, left }: the finished file's path, or the
 * message key (or text) of what went wrong, and whether another way may be
 * tried then; the progress that was told; the temporary files that were left.
 * `during(progress, cancel)` hears of the progress as it goes.
 */
export async function save(tab, { quality, during } = {}) {
  const { sendMessage } = chrome.runtime;
  const { error: complain, warn } = console;
  const key = `backup-${++count}`;
  const steps = [];
  let done;
  let error = null;
  let elsewhere = false;
  const hear = (m) => m.key === key && m.type === "stream-done" && (done = m.files[0]);
  listeners.add(hear);
  chrome.runtime.sendMessage = async (message) => (message.type.startsWith("youtube-") ? tab.answer(message) : sendMessage(message));
  console.error = console.warn = () => {};
  try {
    await perform(key, { page: "https://www.youtube.com/" }, async (job) => {
      const { videoId } = tab;
      const onProgress = (got, total) => {
        steps.push([got, total]);
        during?.(got / total, job.cancel);
      };
      try {
        return await downloadBackup({ url: `https://www.youtube.com/watch?v=${videoId}`, tabId: 1, frameId: 0 }, { quality, newFile: job.newFile, onProgress, signal: job.net.signal });
      } catch (e) {
        error = e.key ?? e.message;
        elsewhere = e instanceof NotThisWay;
        throw e;
      }
    });
    const file = done && `${OUT}/${key}.mp4`;
    if (done) await fs.promises.writeFile(file, resolveObjectURL(done.url).stream());
    await revoke(key);
    return { file, error, elsewhere, steps, left: files() };
  } finally {
    listeners.delete(hear);
    chrome.runtime.sendMessage = sendMessage;
    Object.assign(console, { error: complain, warn });
  }
}

// --- Looking at what came out --------------------------------------------------------------

const ff = (program, ...args) => execFileSync(program, ["-v", "error", ...args], { maxBuffer: 2 ** 28 });

/** { video, audio, seconds, frames, hz }: codecs, length, whether every picture can be decoded, and how high the tone is. */
export function look(file) {
  const { streams, format } = JSON.parse(ff("ffprobe", "-show_streams", "-show_format", "-of", "json", file));
  const of = (type) => streams.find((s) => s.codec_type === type);
  const [video, audio] = [of("video"), of("audio")];
  const frames = video ? ff("ffmpeg", "-xerror", "-i", file, "-map", "0:v", "-f", "framecrc", "-").toString().split("\n").filter((l) => /^\d/.test(l)).length : 0;
  let hz = null;
  if (audio) {
    // Five seconds from the first on: each rise through zero is one wave.
    const sound = ff("ffmpeg", "-ss", "1", "-t", "5", "-i", file, "-map", "0:a", "-ac", "1", "-ar", "44100", "-f", "s16le", "-");
    const samples = new Int16Array(sound.buffer.slice(sound.byteOffset, sound.byteOffset + (sound.length & ~1)));
    let rises = 0;
    for (let i = 1; i < samples.length; i++) if (samples[i - 1] < 0 && samples[i] >= 0) rises++;
    hz = Math.round((rises * 44100) / samples.length / 10) * 10;
  }
  return { video: video && `${video.codec_name} ${video.width}x${video.height}`, audio: audio?.codec_name, seconds: Number(format.duration), frames, hz };
}

/** The packets of a kind, as they are in the file: to see that nothing was changed or left out. */
export const packets = (file, kind) => ff("ffmpeg", "-i", file, "-map", `0:${kind[0]}`, "-c", "copy", "-f", "framecrc", "-").toString().split("\n").filter((l) => /^\d/.test(l)).map((l) => l.split(",").slice(-2).join().replace(/\s/g, ""));
