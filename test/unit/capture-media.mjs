// Pieces of film for the capture tests, made with ffmpeg on first use, and a
// strict comparison: the very same frames, at the same times.

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const DIR = path.resolve(import.meta.dirname, "../../.test/media/capture-unit");
const ff = (...args) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { cwd: DIR });

/** 12 s, pieces of 2 s, a key frame every second, B-frames; three pictures and two sounds, and the same as WebM. */
export function media() {
  if (fs.existsSync(path.join(DIR, "done"))) return DIR;
  fs.mkdirSync(DIR, { recursive: true });
  const picture = ["-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=12"];
  const sound = ["-f", "lavfi", "-i", "sine=frequency=440:beep_factor=4:duration=12"];
  const x264 = ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "30", "-keyint_min", "30", "-sc_threshold", "0", "-bf", "2", "-preset", "veryfast"];
  ff(...picture, ...sound, "-filter_complex", "[0:v]split=3[a][b0][c0];[b0]scale=426:240[b];[c0]scale=256:144[c]", "-map", "[a]", "-map", "[b]", "-map", "[c]", "-map", "1:a", "-map", "1:a", ...x264, "-b:v:0", "900k", "-b:v:1", "300k", "-b:v:2", "120k", "-c:a", "aac", "-b:a:0", "128k", "-b:a:1", "64k", "-f", "dash", "-seg_duration", "2", "-use_template", "1", "-use_timeline", "0", "-init_seg_name", "init-$RepresentationID$.mp4", "-media_seg_name", "seg-$RepresentationID$-$Number%02d$.m4s", "all.mpd");
  ff(...picture, "-c:v", "libvpx-vp9", "-b:v", "300k", "-g", "30", "-deadline", "realtime", "-cpu-used", "8", "-f", "webm", "-cluster_time_limit", "2000", "-live", "1", "v.webm");
  ff(...sound, "-c:a", "libopus", "-b:a", "64k", "-f", "webm", "-cluster_time_limit", "1000", "a.webm");
  fs.writeFileSync(path.join(DIR, "done"), "");
  return DIR;
}

/** Sound in WebM, in pieces of a second. The last frame of each does not say how long it lasts. */
export function opus() {
  const names = ["init", ...Array.from({ length: 4 }, (_, i) => `piece-${i + 1}`)].map((n) => `opus-${n}`);
  if (!fs.existsSync(path.join(media(), names[4]))) ff("-f", "lavfi", "-i", "sine=frequency=440:beep_factor=4:duration=4", "-c:a", "libopus", "-f", "dash", "-dash_segment_type", "webm", "-seg_duration", "1", "-use_template", "1", "-use_timeline", "0", "-init_seg_name", "opus-init", "-media_seg_name", "opus-piece-$Number$", "opus.mpd");
  fs.writeFileSync(path.join(DIR, "opus.webm"), Buffer.concat(names.map((n) => fs.readFileSync(path.join(DIR, n)))));
  return names.map(bytes);
}

/** The best picture and the better sound together as MPEG-TS, in segments of 2 s. Its clock begins at 1.4 s (as ffmpeg has it) and the two frames that a B-frame waits. */
export function transport() {
  const names = Array.from({ length: 6 }, (_, i) => `transport-${i}.ts`);
  const all = (n) => {
    const file = path.join(media(), `transport-${n}.mp4`);
    fs.writeFileSync(file, Buffer.concat([init(n), ...[1, 2, 3, 4, 5, 6].map((i) => segment(n, i))]));
    return ["-i", file];
  };
  if (!fs.existsSync(path.join(DIR, names[5]))) ff(...all(0), ...all(3), "-map", "0", "-map", "1", "-c", "copy", "-f", "hls", "-hls_time", "2", "-hls_list_size", "0", "-hls_segment_filename", "transport-%d.ts", "transport.m3u8");
  return names.map(bytes);
}

export const bytes = (name) => new Uint8Array(fs.readFileSync(path.join(DIR, name)));
export const segment = (track, n) => bytes(`seg-${track}-${String(n).padStart(2, "0")}.m4s`);
export const init = (track) => bytes(`init-${track}.mp4`);

/** Every packet of a file: [time shown in ms, hash of its data]. */
export function packets(file, type) {
  const out = execFileSync("ffprobe", ["-v", "error", "-select_streams", type[0], "-show_packets", "-show_data_hash", "md5", "-show_entries", "packet=pts_time,data_hash,flags", "-of", "json", file], { encoding: "utf8", maxBuffer: 1 << 28 });
  return JSON.parse(out).packets.map((p) => [Math.round(p.pts_time * 1000), p.data_hash]);
}

/** Every picture as it is shown: [size, hash], and what the decoder complained about. A wrong set of decoder parameters shows here and nowhere else. */
export function pictures(file) {
  const run = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-map", "0:v", "-noautoscale", "-fps_mode", "passthrough", "-f", "framehash", "-hash", "md5", "-"], { encoding: "utf8", maxBuffer: 1 << 28 });
  const frames = run.stdout.split("\n").filter((line) => /^0,/.test(line)).map((line) => line.split(",").map((x) => x.trim()));
  return { frames: frames.map((f) => [Number(f[4]), f[5]]), complaints: run.stderr.trim() };
}

/** Keeps pieces in memory, the way the offscreen document keeps them in a file. */
export function memoryStore() {
  const kept = [];
  let size = 0;
  return {
    write(b) {
      const at = size;
      kept.push([at, b.slice()]);
      size += b.byteLength;
      return at;
    },
    read: async (at) => kept.find(([a]) => a === at)[1],
  };
}
