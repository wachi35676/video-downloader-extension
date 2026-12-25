// Looks into a saved file: streams, sound, and whether its picture is the one
// the page was showing.

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** ffmpeg on two threads and out of the way: somebody is using this computer. */
export function ffmpeg(args, timeout = 90_000) {
  return new Promise((resolve) => {
    const child = spawn("ffmpeg", ["-hide_banner", "-nostats", "-threads", "2", ...args], { stdio: ["ignore", "pipe", "pipe"], timeout });
    try {
      os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {}
    const [out, said] = [[], []];
    child.stdout.on("data", (d) => out.push(d));
    child.stderr.on("data", (d) => said.push(d));
    child.on("error", () => resolve({ out: Buffer.alloc(0), said: "ffmpeg did not start" }));
    child.on("close", () => resolve({ out: Buffer.concat(out), said: Buffer.concat(said).toString("utf8") }));
  });
}

/** What ffprobe says about a file, and whether its start and end can be decoded. */
export async function look(file) {
  const name = path.basename(file);
  const mb = +(fs.statSync(file).size / 1048576).toFixed(2);
  let j;
  try {
    j = JSON.parse(
      execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration,format_name:stream=codec_type,codec_name,profile,width,height,duration,start_time,avg_frame_rate:stream_disposition=attached_pic", "-of", "json", file], { encoding: "utf8", timeout: 30_000 })
    );
  } catch (e) {
    return { name, mb, error: String(e.stderr || e.message).trim().split("\n")[0].slice(0, 200), head: fs.readFileSync(file).subarray(0, 80).toString("latin1") };
  }
  const v = j.streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const a = j.streams.find((s) => s.codec_type === "audio");
  const seconds = (s) => (s?.duration ? +(+s.duration).toFixed(2) : null);
  const out = {
    name,
    mb,
    seconds: seconds(j.format),
    video: v ? { codec: v.codec_name, width: v.width, height: v.height, seconds: seconds(v) } : null,
    audio: a ? { codec: a.codec_name, seconds: seconds(a) } : null,
    tracks: j.streams.length,
  };
  // A file can have the right length and still be broken inside.
  const what = ["-map", "0:v:0?", "-map", "0:a:0?", ...(out.audio ? ["-af", "volumedetect"] : []), "-f", "null", "-"];
  const begin = await ffmpeg(["-t", "30", "-i", file, ...what]);
  const end = out.seconds > 30 ? await ffmpeg(["-sseof", "-4", "-i", file, ...what]) : null;
  const said = `${begin.said}\n${end?.said ?? ""}`;
  if (out.audio) out.audio.meanVolume = Number(begin.said.match(/mean_volume: (-?[\d.]+) dB/)?.[1] ?? NaN) || null;
  const frames = (t) => Number([...(t ?? "").matchAll(/frame=\s*(\d+)/g)].at(-1)?.[1] ?? 0);
  if (v && end && !frames(end.said)) out.decodeErrors = { count: 1, first: "no picture in the last 4 seconds" };
  const bad = said.split("\n").filter((l) => /error|invalid|corrupt|non.?monoton|missing|truncat/i.test(l) && !/^\s*(Stream|Input|Output|Metadata)/.test(l));
  if (bad.length) out.decodeErrors = { count: bad.length, first: bad[0].trim().slice(0, 160) };
  return out;
}

const W = 48;
const H = 27;

async function grey(args) {
  const { out } = await ffmpeg(["-v", "error", ...args, "-f", "rawvideo", "-pix_fmt", "gray", "-"]);
  return Array.from({ length: Math.floor(out.length / (W * H)) }, (_, i) => out.subarray(i * W * H, (i + 1) * W * H));
}

/** Correlation of two pictures' brightness: 1 the same, around 0 nothing in common. Null when one is flat. */
function alike(a, b) {
  const n = a.length;
  let [sa, sb] = [0, 0];
  for (let i = 0; i < n; i++) (sa += a[i]), (sb += b[i]);
  const [ma, mb] = [sa / n, sb / n];
  let [ab, aa, bb] = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const [x, y] = [a[i] - ma, b[i] - mb];
    (ab += x * y), (aa += x * x), (bb += y * y);
  }
  if (aa / n < 9 || bb / n < 9) return null;
  return ab / Math.sqrt(aa * bb);
}

/**
 * Finds the page's picture in the file.
 * @param shot a screenshot of (part of) the video: { file, from, to, part }, taken while
 *   the player's clock went from `from` to `to`; `part` is the part of the whole picture
 *   it shows, as fractions { x, y, width, height }.
 * @returns {Promise<{ score: number|null, at: number|null }>} the best match near that time
 */
export async function findPicture(shot, film, pair) {
  const { x, y, width, height } = shot.part;
  const crop = `crop=iw*${width.toFixed(4)}:ih*${height.toFixed(4)}:iw*${x.toFixed(4)}:ih*${y.toFixed(4)}`;
  const [seen] = await grey(["-i", shot.file, "-vf", `scale=${W}:${H}`, "-frames:v", "1"]);
  if (!seen) return { score: null, at: null };
  const start = Math.max(0, shot.from - 1);
  const fps = 8;
  const frames = await grey(["-ss", String(start), "-i", film, "-t", String(shot.to - start + 1.5), "-map", "0:v:0", "-vf", `fps=${fps},${crop},scale=${W}:${H}`]);
  let best = { score: null, at: null };
  frames.forEach((f, i) => {
    const score = alike(seen, f);
    if (score != null && (best.score == null || score > best.score)) best = { score: +score.toFixed(3), at: +(start + i / fps).toFixed(2) };
  });
  if (pair) {
    const side = "scale=480:270:force_original_aspect_ratio=decrease,pad=480:270:(ow-iw)/2:(oh-ih)/2,setsar=1";
    await ffmpeg(["-v", "error", "-y", "-i", shot.file, "-ss", String(best.at ?? shot.from), "-i", film, "-filter_complex", `[0:v]${side}[a];[1:v]${crop},${side}[b];[a][b]hstack`, "-frames:v", "1", "-q:v", "4", pair]);
  }
  return best;
}
