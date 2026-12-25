// Is the saved file really the video that was on screen? Takes a small grey
// picture of the player at a known moment and compares it with the same moment
// in the file.

import { execFileSync } from "node:child_process";
import fs from "node:fs";

const SIDE = 32;

/** Freezes nothing: reads the frame shown right now and its time. null when it cannot be read. */
export async function frameNow(t, video) {
  const fromCanvas = await video.frame
    .evaluate(
      async ({ x, y, side }) => {
        const all = [];
        const visit = (root) => {
          for (const e of root.querySelectorAll("*")) {
            if (e.shadowRoot) visit(e.shadowRoot);
            if (e.localName === "video") all.push(e);
          }
        };
        visit(document);
        const v = all.map((e) => ({ e, r: e.getBoundingClientRect() })).sort((a, b) => Math.hypot(a.r.x - x, a.r.y - y) - Math.hypot(b.r.x - x, b.r.y - y))[0]?.e;
        if (!v || !v.videoWidth) return null;
        const c = document.createElement("canvas");
        const [w, h] = [(c.width = v.videoWidth), (c.height = v.videoHeight)];
        const g = c.getContext("2d", { willReadFrequently: true });
        const time = await new Promise((done) => {
          const late = setTimeout(() => done(v.currentTime), 700);
          v.requestVideoFrameCallback?.((_, m) => (clearTimeout(late), done(m.mediaTime)));
        });
        g.drawImage(v, 0, 0);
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
          return { time, duration: v.duration, grey: null }; // another site's file: not readable
        }
      },
      { x: video.x - video.off.x, y: video.y - video.off.y, side: SIDE }
    )
    .catch(() => null);
  return fromCanvas;
}

function greyAt(file, time) {
  try {
    const raw = execFileSync("ffmpeg", ["-v", "error", "-ss", String(Math.max(0, time).toFixed(3)), "-i", file, "-frames:v", "1", "-vf", `scale=${SIDE}:${SIDE}:flags=area,format=gray`, "-f", "rawvideo", "-"], { maxBuffer: 1e7 });
    return raw.length >= SIDE * SIDE ? [...raw.subarray(0, SIDE * SIDE)] : null;
  } catch {
    return null;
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
  let best = -1;
  for (const d of [0, 0.1, -0.1, 0.2, -0.2, 0.35, -0.35, 0.5, -0.5, 0.75, -0.75, 1, -1]) {
    const grey = greyAt(file, seen.time + d);
    if (grey) best = Math.max(best, likeness(seen.grey, grey));
    if (best > 0.97) break;
  }
  return +best.toFixed(3);
}
