// What is in a media file, told by ffmpeg.

import { execFile } from "node:child_process";
import fs from "node:fs";
import { promisify } from "node:util";

const run = async (command, args) => (await promisify(execFile)(command, args, { maxBuffer: 2 ** 28 })).stdout;

/** A checksum for every picture, in the order they are shown. */
export async function pictures(file, args = []) {
  const text = await run("ffmpeg", ["-v", "error", "-i", file, ...args, "-map", "0:v:0", "-fps_mode", "passthrough", "-f", "framemd5", "-"]);
  return text.split("\n").filter((l) => l && !l.startsWith("#")).map((l) => l.split(",").at(-1).trim());
}

/** Times of the pictures, seconds. */
export async function pictureTimes(file) {
  const text = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "frame=pts_time", "-of", "csv=p=0", file]);
  return text.split("\n").map((l) => parseFloat(l)).filter(Number.isFinite);
}

/** When the white pictures start, seconds. */
export async function flashes(file) {
  const text = await run("ffmpeg", ["-v", "error", "-i", file, "-map", "0:v:0", "-vf", "scale=32:18,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-", "-fps_mode", "passthrough", "-f", "null", "-"]);
  const out = [];
  let was = false;
  for (const [, time, light] of text.matchAll(/pts_time:([\d.]+)\s+lavfi\.signalstats\.YAVG=([\d.]+)/g)) {
    const white = Number(light) > 225 && Number(light) < 260;
    if (white && !was) out.push(Number(time));
    was = white;
  }
  return out;
}

const RATE = 8000;
async function samples(file) {
  const { stdout } = await promisify(execFile)("ffmpeg", ["-v", "error", "-i", file, "-map", "0:a:0", "-af", "aresample=async=1:first_pts=0", "-ac", "1", "-ar", String(RATE), "-f", "s16le", "-"], { maxBuffer: 2 ** 28, encoding: "buffer" });
  return new Int16Array(stdout.buffer, stdout.byteOffset, stdout.length >> 1);
}

/** When the beeps start, seconds. */
export async function beeps(file) {
  const pcm = await samples(file);
  const out = [];
  let quiet = Infinity;
  pcm.forEach((v, i) => {
    if (Math.abs(v) < 2500) return void quiet++;
    if (quiet > RATE / 5) out.push(i / RATE);
    quiet = 0;
  });
  return out;
}

/** The pitch of the sound in Hz, by counting waves, over [from, to) seconds. */
export async function pitch(file, from = 0.5, to = 3) {
  const pcm = (await samples(file)).subarray(from * RATE, to * RATE);
  let crossings = 0;
  for (let i = 1; i < pcm.length; i++) if (pcm[i - 1] < 0 !== pcm[i] < 0) crossings++;
  return Math.round(crossings / 2 / (pcm.length / RATE));
}

export async function probe(file) {
  const j = JSON.parse(await run("ffprobe", ["-v", "error", "-show_entries", "format=duration,size,start_time:stream=codec_type,codec_name,profile,width,height,duration,start_time,nb_frames,sample_rate,channels,color_space,color_transfer,color_primaries,color_range:stream_side_data=rotation", "-of", "json", file]));
  const of = (type) => j.streams.find((s) => s.codec_type === type) ?? null;
  return { seconds: Number(j.format.duration), size: Number(j.format.size), picture: of("video"), sound: of("audio"), tracks: j.streams.length };
}

/** The names of the file's outermost boxes, in order. */
export function boxes(file) {
  const b = fs.readFileSync(file);
  const names = [];
  for (let at = 0; at + 8 <= b.length; ) {
    let size = b.readUInt32BE(at);
    names.push(b.toString("latin1", at + 4, at + 8));
    if (size === 1) size = Number(b.readBigUInt64BE(at + 8));
    if (size < 8) break;
    at += size;
  }
  return names;
}
