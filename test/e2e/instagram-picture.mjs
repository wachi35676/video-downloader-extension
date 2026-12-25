// Is the picture in a saved file the one that was on the screen?

import { execFile } from "node:child_process";

const ffmpeg = (args) =>
  new Promise((resolve, reject) => execFile("ffmpeg", ["-nostdin", "-v", "error", ...args], { encoding: "buffer", maxBuffer: 1e8, timeout: 120_000 }, (error, out) => (error ? reject(error) : resolve(out))));

const N = 32; // both pictures become N by N grey fields

/**
 * 1 for the same picture. Eleven screenshots against their own files gave 0.926
 * to 0.999, against each other's files 0.646 at most.
 */
function correlation(a, b, fields) {
  const mean = (list) => fields.reduce((sum, i) => sum + list[i], 0) / fields.length;
  const [ma, mb] = [mean(a), mean(b)];
  let [ab, aa, bb] = [0, 0, 0];
  for (const i of fields) {
    ab += (a[i] - ma) * (b[i] - mb);
    aa += (a[i] - ma) ** 2;
    bb += (b[i] - mb) ** 2;
  }
  return ab / Math.sqrt(aa * bb || 1);
}

const inside = (x, y, r) => x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height;

/**
 * @param {object} picture
 * @param {string} picture.shot a screenshot of the window
 * @param {{x, y, width, height}} picture.box where the player was in it
 * @param {{x, y, width, height}[]} picture.skip what lay over the player
 * @param {number} picture.time where the player stood
 * @param {[number, number]} picture.window the window's size
 * @param {{ path: string, width: number, height: number, seconds: number }} file
 * @returns {Promise<number | null>} null when too little of the player could be seen
 */
export async function likeness({ shot, box, skip, time, window: [width, height] }, file) {
  const from = Math.max(0, Math.min(time, file.seconds - 0.5) - 0.25); // the player's clock and the file's differ by a frame or two
  let best = null;
  for (const fit of [Math.max, Math.min]) {
    // The picture fills the player and loses its edges, or it is all there between bars.
    const scale = fit(box.width / file.width, box.height / file.height);
    const x = box.x + (box.width - file.width * scale) / 2;
    const y = box.y + (box.height - file.height * scale) / 2;
    const left = Math.max(x, box.x, 0);
    const top = Math.max(y, box.y, 0);
    const wide = Math.min(x + file.width * scale, box.x + box.width, width) - left;
    const high = Math.min(y + file.height * scale, box.y + box.height, height) - top;
    if (wide < 60 || high < 60) continue;
    const fields = [...Array(N * N).keys()].filter((i) => !skip.some((r) => inside(left + ((i % N) + 0.5) * (wide / N), top + (Math.floor(i / N) + 0.5) * (high / N), r)));
    if (fields.length < (N * N) / 8) continue;

    const grey = (crop) => ["-vf", `crop=${crop.map((n) => Math.max(0, Math.floor(n))).join(":")},scale=${N}:${N}:flags=area`, "-f", "rawvideo", "-pix_fmt", "gray", "-"];
    const screen = await ffmpeg(["-i", shot, "-frames:v", "1", ...grey([wide, high, left, top])]);
    const frames = await ffmpeg(["-ss", from.toFixed(3), "-i", file.path, "-t", "0.6", ...grey([wide / scale, high / scale, (left - x) / scale, (top - y) / scale])]);
    for (let at = 0; at + N * N <= frames.length; at += N * N) best = Math.max(best ?? -1, correlation(screen, frames.subarray(at, at + N * N), fields));
  }
  return best;
}
