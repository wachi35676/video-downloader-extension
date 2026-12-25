// Is the saved file really the video that was on screen? Takes a small grey
// picture of the player at a known moment and compares it with the same moment
// in the file.

import { execFileSync } from "node:child_process";
import fs from "node:fs";

const SIDE = 32;

// These three run in the page.

/** The <video> closest to a point, also inside open shadow roots. */
function videoAt({ x, y }) {
  const all = [];
  const visit = (root) => {
    for (const e of root.querySelectorAll("*")) {
      if (e.shadowRoot) visit(e.shadowRoot);
      if (e.localName === "video") all.push(e);
    }
  };
  visit(document);
  return all.map((e) => ({ e, r: e.getBoundingClientRect() })).sort((a, b) => Math.hypot(a.r.x - x, a.r.y - y) - Math.hypot(b.r.x - x, b.r.y - y))[0]?.e ?? null;
}

async function readFrame(v, side) {
  if (!v?.videoWidth) return null;
  const c = document.createElement("canvas");
  const [w, h] = [(c.width = v.videoWidth), (c.height = v.videoHeight)];
  const g = c.getContext("2d", { willReadFrequently: true });
  const time = await new Promise((done) => {
    const late = setTimeout(() => done(v.currentTime), 700);
    v.requestVideoFrameCallback?.((_, m) => (clearTimeout(late), done(m.mediaTime)));
  });
  g.drawImage(v, 0, 0, w, h); // its size may have changed meanwhile: players go up in quality
  try {
    // Averages, as ffmpeg makes them below. Drawn small at once, Edge
    // takes single pixels, which makes noise of thin lines and fine patterns.
    const d = g.getImageData(0, 0, w, h).data;
    const sums = new Float64Array(side * side);
    const count = new Uint32Array(side * side);
    for (let y = 0, i = 0; y < h; y++) {
      const row = Math.floor((y * side) / h) * side;
      for (let x = 0; x < w; x++, i += 4) {
        const field = row + Math.floor((x * side) / w);
        sums[field] += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        count[field]++;
      }
    }
    return { time, duration: v.duration, grey: Array.from(sums, (sum, field) => Math.round(sum / count[field])) };
  } catch {
    return { time, duration: v.duration, grey: null }; // another site's file: the page may not read it
  }
}

/** Where the whole picture lies, and what the boxes around it let through: [left, top, right, bottom]. */
function measure(v) {
  if (v.poster && !v.played.length && !v.currentTime) return null; // still shows a picture that is not from the video
  const box = v.getBoundingClientRect();
  const { objectFit, objectPosition } = getComputedStyle(v);
  const fits = [box.width / v.videoWidth, box.height / v.videoHeight];
  const scale = { cover: Math.max(...fits), none: 1, "scale-down": Math.min(1, ...fits) }[objectFit] ?? Math.min(...fits);
  const [w, h] = objectFit === "fill" ? [box.width, box.height] : [v.videoWidth * scale, v.videoHeight * scale];
  const [across, down] = objectPosition.split(" ").map((at) => (at.endsWith("%") ? parseFloat(at) / 100 : 0.5));
  const [left, top] = [box.left + (box.width - w) * across, box.top + (box.height - h) * down];
  const picture = [left, top, left + w, top + h];
  let seen = picture;
  for (let e = v; e && e !== document.body && e !== document.documentElement; e = e.parentElement ?? e.getRootNode().host) {
    if (e !== v && getComputedStyle(e).overflow === "visible") continue;
    const r = e.getBoundingClientRect();
    seen = [Math.max(seen[0], r.left), Math.max(seen[1], r.top), Math.min(seen[2], r.right), Math.min(seen[3], r.bottom)];
  }
  return { time: v.currentTime, picture, seen };
}

/**
 * Freezes nothing: the frame shown right now and its time, or null. `grey` is
 * null when there is nothing to compare: the video has not started yet, or
 * nearly nothing of it can be seen.
 */
export async function frameNow(t, video) {
  try {
    const player = await video.frame.evaluateHandle(videoAt, { x: video.x - video.off.x, y: video.y - video.off.y });
    const seen = await player.evaluate(readFrame, SIDE);
    // On X, for example, the player plays a file from another address.
    return seen && !seen.grey ? { ...seen, ...(await frameOnScreen(t, video, player).catch(() => null)) } : seen;
  } catch {
    return null;
  }
}

/**
 * The same from a picture of the window. `part` says what of the video could
 * be seen there: a feed cuts it off, a player crops it. compare() takes the
 * same part of the file. What lies on the video is in the picture, too; a few
 * controls do no harm.
 */
async function frameOnScreen(t, video, player) {
  const [width, height] = await t.page.evaluate(() => [innerWidth, innerHeight]);
  for (let i = 0; i < 3; i++) {
    const at = await player.evaluate(measure);
    if (!at) return null;
    const { x, y } = video.off;
    const [left, top] = [Math.ceil(Math.max(0, at.seen[0] + x)), Math.ceil(Math.max(0, at.seen[1] + y))];
    const [right, bottom] = [Math.floor(Math.min(width, at.seen[2] + x)), Math.floor(Math.min(height, at.seen[3] + y))];
    if (right - left < 60 || bottom - top < 60) return null;
    const shot = await t.page.screenshot({ clip: { x: left, y: top, width: right - left, height: bottom - top } });
    const after = await player.evaluate((v) => v.currentTime);
    if (after < at.time) continue; // it started over meanwhile
    const [w, h] = [at.picture[2] - at.picture[0], at.picture[3] - at.picture[1]];
    const part = { x: (left - x - at.picture[0]) / w, y: (top - y - at.picture[1]) / h, width: (right - left) / w, height: (bottom - top) / h };
    const grey = execFileSync("ffmpeg", ["-v", "error", "-i", "-", "-vf", `scale=${SIDE}:${SIDE}:flags=area,format=gray`, "-f", "rawvideo", "-"], { input: shot });
    return { time: (at.time + after) / 2, within: 1 + (after - at.time) / 2, part, grey: [...grey.subarray(0, SIDE * SIDE)] };
  }
  return null;
}

/** Small grey pictures of the file, of one part of it if need be, from a second before `time` to a second after. One run of ffmpeg: starting it is what takes long on a busy PC. */
function greysAround(file, { time, within = 1, part }) {
  try {
    const from = Math.max(0, time - within);
    const crop = part ? `crop=iw*${part.width}:ih*${part.height}:iw*${part.x}:ih*${part.y},` : "";
    const filter = `fps=20,${crop}scale=${SIDE}:${SIDE}:flags=area,format=gray`;
    const raw = execFileSync("ffmpeg", ["-v", "error", "-ss", from.toFixed(3), "-t", (time + within + 0.1 - from).toFixed(3), "-i", file, "-an", "-vf", filter, "-f", "rawvideo", "-"], { maxBuffer: 1e7 });
    return Array.from({ length: Math.floor(raw.length / SIDE ** 2) }, (_, i) => [...raw.subarray(i * SIDE ** 2, (i + 1) * SIDE ** 2)]);
  } catch {
    return [];
  }
}

function likeness(a, b) {
  const mean = (x) => x.reduce((s, v) => s + v, 0) / x.length;
  const ma = mean(a);
  const mb = mean(b);
  let ab = 0, aa = 0, bb = 0, diff = 0;
  for (let i = 0; i < a.length; i++) {
    ab += (a[i] - ma) * (b[i] - mb);
    aa += (a[i] - ma) ** 2;
    bb += (b[i] - mb) ** 2;
    diff += Math.abs(a[i] - b[i]);
  }
  // Flat pictures (black, white) have nothing to correlate: compare brightness.
  if (aa < 400 || bb < 400) return diff / a.length < 12 ? 1 : 0;
  return ab / Math.sqrt(aa * bb);
}

/** 1 = the same picture, about 0 = unrelated. null when there was nothing to compare. */
export function compare(seen, file) {
  if (!seen?.grey || !fs.existsSync(file)) return null;
  const best = greysAround(file, seen).reduce((most, grey) => Math.max(most, likeness(seen.grey, grey)), -1);
  return +best.toFixed(3);
}
