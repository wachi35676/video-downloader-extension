// The site for test/e2e/capture.mjs: players whose addresses are of no use to
// anybody else, so that only a recording can save their videos.
//   node test/bench/capture.mjs [port]     or     import { serveCapture } from "./bench/capture.mjs"
//
//   /pages/capture-<name>.html
//   /capture/player.js                the player they share (capture-player.js)
//   /capture/film/<film>              what there is of a film, as JSON
//   /capture/ticket/<film>/<piece>    an address for one piece that works once
//   /capture/once/<ticket>            … and this is it
//   /capture/scrambled/<film>/<file>  AES-CTR; only the page's own script can read it
//   /capture/plain/<film>/<file>
//
// The films are made with ffmpeg on first use.

import { execFileSync } from "node:child_process";
import { createCipheriv, randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const here = import.meta.dirname;
const root = path.resolve(here, "../..");
export const FILMS = path.join(root, ".test", "media", "capture");
export const KEY = Buffer.from("000102030405060708090a0b0c0d0e0f", "hex");
const PIECE = 2; // s
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".json": "application/json" };

const pad = (n) => String(n).padStart(4, "0");
const ff = (cwd, ...args) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { cwd });

// Three pictures and two sounds in pieces of 2 s. A key frame every second.
const LADDER = [
  { width: 640, height: 360, rate: "900k" },
  { width: 426, height: 240, rate: "300k" },
  { width: 256, height: 144, rate: "120k" },
];

const RECIPES = {
  film: { seconds: 40, picture: "testsrc2=size=640x360:rate=30", tone: 440 },
  other: { seconds: 40, picture: "mandelbrot=size=640x360:rate=30", tone: 880 }, // as long as "film"
  uneven: { seconds: 21.3, picture: "testsrc2=size=640x360:rate=30", tone: 520 }, // its last piece is 1.3 s
  short: { seconds: 8.2, picture: "testsrc2=size=640x360:rate=30", tone: 610 }, // … 0.2 s
  advert: { seconds: 6, picture: "smptebars=size=640x360:rate=30", tone: 300 },
  webm: { seconds: 20, picture: "testsrc2=size=640x360:rate=30", tone: 440, webm: true },
  protected: { seconds: 12, picture: "testsrc2=size=640x360:rate=30", tone: 440, protected: true },
  clear: { seconds: 12, picture: "testsrc2=size=640x360:rate=30", tone: 440 }, // as long as "protected"
  long: { seconds: 1200, from: "film" },
};

/** Makes a film once: init-<track>, <track>-0001 …; tracks v0 v1 v2 a0 a1. Returns its folder. */
export function film(name) {
  const dir = path.join(FILMS, name);
  if (fs.existsSync(path.join(dir, "done"))) return dir;
  const recipe = RECIPES[name];
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const dash = (kind, options = []) => ["-f", "dash", "-seg_duration", String(PIECE), "-use_template", "1", "-use_timeline", "0", "-dash_segment_type", kind, "-init_seg_name", "init-$RepresentationID$", "-media_seg_name", "$RepresentationID$-$Number%04d$", ...options, "all.mpd"];
  if (recipe.from) {
    // Long ones are not encoded, but the same again and again.
    const source = film(recipe.from);
    const track = (n) => {
      const files = fs.readdirSync(source).filter((f) => f.startsWith(`${n}-`)).sort();
      const whole = path.join(dir, `whole-${n}.mp4`);
      fs.writeFileSync(whole, Buffer.concat([`init-${n}`, ...files].map((f) => fs.readFileSync(path.join(source, f)))));
      return ["-stream_loop", "-1", "-i", whole];
    };
    ff(dir, ...[0, 1, 2, 3, 4].flatMap(track), ...[0, 1, 2, 3, 4].flatMap((n) => ["-map", String(n)]), "-t", String(recipe.seconds), "-c", "copy", ...dash("mp4"));
    for (const n of [0, 1, 2, 3, 4]) fs.rmSync(path.join(dir, `whole-${n}.mp4`));
  } else {
    const inputs = ["-f", "lavfi", "-t", String(recipe.seconds), "-i", recipe.picture, "-f", "lavfi", "-t", String(recipe.seconds), "-i", `sine=frequency=${recipe.tone}:beep_factor=4:sample_rate=48000`];
    const split = `[0:v]split=3[p0][q1][q2];[q1]scale=${LADDER[1].width}:${LADDER[1].height}[p1];[q2]scale=${LADDER[2].width}:${LADDER[2].height}[p2]`;
    const maps = ["-filter_complex", split, "-map", "[p0]", "-map", "[p1]", "-map", "[p2]", "-map", "1:a", "-map", "1:a"];
    const rates = [...LADDER.flatMap(({ rate }, i) => [`-b:v:${i}`, rate]), "-b:a:0", "128k", "-b:a:1", "64k"];
    if (recipe.webm) ff(dir, ...inputs, ...maps, "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8", "-g", "30", "-keyint_min", "30", "-c:a", "libopus", ...rates, ...dash("webm"));
    else {
      const lock = recipe.protected ? ["-format_options", `encryption_scheme=cenc-aes-ctr:encryption_key=${KEY.toString("hex")}:encryption_kid=${KEY.toString("hex")}`] : [];
      ff(dir, ...inputs, ...maps, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast", "-g", "30", "-keyint_min", "30", "-sc_threshold", "0", "-bf", "2", "-c:a", "aac", ...rates, ...dash("mp4", lock));
    }
  }
  const tracks = ["v0", "v1", "v2", "a0", "a1"];
  for (const f of fs.readdirSync(dir)) {
    const m = f.match(/^(init-)?(\d)(-\d+)?$/);
    if (m) fs.renameSync(path.join(dir, f), path.join(dir, `${m[1] ?? ""}${tracks[m[2]]}${m[3] ?? ""}`));
  }
  fs.writeFileSync(path.join(dir, "done"), "");
  return dir;
}

/** One track of a film as one file, to compare with. */
export function whole(name, track) {
  const dir = film(name);
  const file = path.join(dir, `whole-${track}${RECIPES[name].webm ? ".webm" : ".mp4"}`);
  if (!fs.existsSync(file)) {
    const pieces = fs.readdirSync(dir).filter((f) => f.startsWith(`${track}-`)).sort();
    fs.writeFileSync(file, Buffer.concat([`init-${track}`, ...pieces].map((f) => fs.readFileSync(path.join(dir, f)))));
  }
  return file;
}

function describe(name) {
  const { seconds, webm = false } = RECIPES[name];
  const dir = film(name);
  const codecs = /codecs="([^"]+)"/g;
  const [...found] = fs.readFileSync(path.join(dir, "all.mpd"), "utf8").matchAll(codecs);
  const type = (kind, i) => `${kind}/${webm ? "webm" : "mp4"}; codecs="${found[i][1]}"`;
  const pieces = fs.readdirSync(dir).filter((f) => f.startsWith("v0-")).length;
  return { name, seconds, piece: PIECE, pieces, video: LADDER.map((size, i) => ({ id: `v${i}`, type: type("video", i), ...size })), audio: [0, 1].map((i) => ({ id: `a${i}`, type: type("audio", i + 3) })) };
}

export async function serveCapture(port = 0) {
  const tickets = new Map();
  const hits = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const parts = decodeURIComponent(url.pathname).split("/").slice(1);
    hits.push({ path: url.pathname, time: Date.now(), frame: req.headers["sec-fetch-dest"] === "iframe" });
    const send = (status, type, body, more = {}) => res.writeHead(status, { "content-type": type, "cache-control": "no-store", "access-control-allow-origin": "*", ...more }).end(body);
    const file = (...names) => {
      const at = path.join(...names);
      return names.slice(1).some((n) => n.includes("..")) || !fs.existsSync(at) || !fs.statSync(at).isFile() ? null : fs.readFileSync(at);
    };
    try {
      if (parts[0] === "pages") {
        const body = file(here, "pages", ...parts.slice(1));
        return body ? send(200, TYPES[".html"], body, { "x-frame-options": url.searchParams.has("deny") ? "DENY" : "ALLOWALL" }) : send(404, "text/plain", "");
      }
      if (parts[0] !== "capture") return send(404, "text/plain", "");
      const [, area, name, piece] = parts;
      if (area === "player.js") return send(200, TYPES[".js"], fs.readFileSync(path.join(here, "capture-player.js")));
      if (area === "film") return send(200, TYPES[".json"], JSON.stringify(describe(name)));
      if (area === "ticket") {
        const id = randomUUID();
        tickets.set(id, [name, piece]);
        return send(200, "text/plain", id);
      }
      if (area === "once") {
        const what = tickets.get(name);
        tickets.delete(name);
        return what ? send(200, "application/octet-stream", file(film(what[0]), what[1])) : send(403, "text/plain", "used");
      }
      const body = file(film(name), piece);
      if (!body) return send(404, "text/plain", "");
      if (area === "plain") return send(200, "application/octet-stream", body);
      if (area === "scrambled") {
        const cipher = createCipheriv("aes-128-ctr", KEY, Buffer.alloc(16));
        return send(200, "application/octet-stream", Buffer.concat([cipher.update(body), cipher.final()]));
      }
      send(404, "text/plain", "");
    } catch (e) {
      send(500, "text/plain", String(e));
    }
  });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, hits, close: () => new Promise((r) => (server.closeAllConnections(), server.close(r))) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.join(here, "capture.mjs")) console.log((await serveCapture(Number(process.argv[2]) || 8098)).url);
