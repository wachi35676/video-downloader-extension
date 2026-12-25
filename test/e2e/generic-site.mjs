// The site behind test/bench/pages/generic-*.html: clips that can be told
// apart by colour and tone, and servers that behave as awkwardly as real ones.
//
//   /pages/<file>              test/bench/pages
//   /npm/<path>                node_modules
//   /m/<path>                  the clips below
//   /as/<type>/<path>          the same under another content type ("text~plain")
//   /once/<key>/<path>         good for one request per key, then 403
//   /newest/<n>/<path>         403 as soon as a higher n was asked for
//   /play/<clip>               the clip's HLS master, under an address that does not say so
//   /inside/<how>/<path>       the manifest inside JSON: how = text, base64, data
//   /live/<clip>/<file>        the clip in an endless loop, as a live HLS stream
//   /xor/<path>                every byte flipped, for the page to undo
//
// Every clip lasts exactly as long as its neighbours (10 s) unless a page needs
// it otherwise, so a mix-up cannot hide behind the length.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { start } from "../kit.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");
export const DIR = path.join(ROOT, ".test", "media-generic");
const VERSION = "6"; // raise when makeClips() changes

/** name -> { rgb, tone (Hz), seconds, width, height }. film comes in 720 and 360 lines. */
export const CLIPS = {
  film: { rgb: [255, 128, 0], tone: 900, seconds: 16, width: 1280, height: 720 },
  red: { rgb: [220, 20, 20], tone: 300, seconds: 10, width: 640, height: 360 },
  green: { rgb: [20, 200, 20], tone: 500, seconds: 10, width: 640, height: 360 },
  blue: { rgb: [30, 30, 230], tone: 700, seconds: 10, width: 640, height: 360 },
  advert: { rgb: [240, 240, 240], tone: 1100, seconds: 5, width: 640, height: 360 },
  tall: { rgb: [20, 200, 200], tone: 1300, seconds: 10, width: 360, height: 640 },
  tiny: { rgb: [200, 30, 200], tone: 1500, seconds: 3, width: 320, height: 180 },
};

export function makeClips() {
  if (fs.existsSync(path.join(DIR, "done")) && fs.readFileSync(path.join(DIR, "done"), "utf8") === VERSION) return;
  fs.rmSync(DIR, { recursive: true, force: true });
  fs.mkdirSync(DIR, { recursive: true });
  const ff = (...args) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { cwd: DIR, env: { ...process.env, SVT_LOG: "0" } });
  const H264 = ["-c:v", "libx264", "-preset", "ultrafast", "-threads", "2", "-pix_fmt", "yuv420p", "-g", "50", "-keyint_min", "50", "-sc_threshold", "0", "-b:v", "500k"];
  const hls = (mp4, dir) => {
    fs.mkdirSync(path.join(DIR, dir), { recursive: true });
    ff("-i", mp4, "-c", "copy", "-f", "hls", "-hls_time", "2", "-hls_playlist_type", "vod", "-hls_segment_filename", `${dir}/s%03d.ts`, `${dir}/index.m3u8`);
  };
  for (const [name, { rgb, tone, seconds, width, height }] of Object.entries(CLIPS)) {
    const colour = `0x${rgb.map((n) => n.toString(16).padStart(2, "0")).join("")}`;
    const h = Math.min(width, height);
    ff("-f", "lavfi", "-i", `color=c=${colour}:size=${width}x${height}:rate=25:duration=${seconds},noise=alls=24:allf=t`, "-f", "lavfi", "-i", `sine=frequency=${tone}:sample_rate=48000:duration=${seconds}`, ...H264, "-c:a", "aac", "-b:a", "64k", "-movflags", "+faststart", `${name}.mp4`);
    hls(`${name}.mp4`, `${name}/${h}`);
    const streams = [[width, height, h]];
    if (name === "film") {
      ff("-i", "film.mp4", "-vf", "scale=640:360", ...H264, "-b:v", "250k", "-c:a", "copy", "-movflags", "+faststart", "film-360.mp4");
      hls("film-360.mp4", "film/360");
      streams.unshift([640, 360, 360]);
    }
    fs.writeFileSync(path.join(DIR, name, "master.m3u8"), `#EXTM3U\n#EXT-X-VERSION:3\n${streams.map(([x, y, lines]) => `#EXT-X-STREAM-INF:BANDWIDTH=${lines * 900},RESOLUTION=${x}x${y},CODECS="avc1.64001f,mp4a.40.2"\n${lines}/index.m3u8\n`).join("")}`);
    // Fragmented, picture and sound apart: for DASH and for players without a manifest.
    ff("-i", `${name}.mp4`, "-map", "0:v", "-map", "0:a", "-c", "copy", "-f", "dash", "-seg_duration", "2", "-use_template", "1", "-use_timeline", "0", "-adaptation_sets", "id=0,streams=v id=1,streams=a", `${name}/stream.mpd`);
    ff("-i", `${name}.mp4`, "-map", "0:v", "-c", "copy", "-movflags", "frag_keyframe+empty_moov+default_base_moof", `${name}/picture.mp4`);
    ff("-i", `${name}.mp4`, "-map", "0:a", "-c", "copy", "-movflags", "frag_keyframe+empty_moov+default_base_moof", "-frag_duration", "2000000", `${name}/sound.m4a`);
  }
  // What chat apps do not play.
  ff("-i", "film-360.mp4", "-c:v", "libvpx-vp9", "-b:v", "250k", "-deadline", "realtime", "-cpu-used", "8", "-c:a", "libopus", "film-360-vp9.webm");
  ff("-i", "film-360.mp4", "-c:v", "libsvtav1", "-preset", "12", "-crf", "40", "-c:a", "libopus", "-movflags", "+faststart", "film-360-av1.mp4");
  fs.mkdirSync(path.join(DIR, "film", "av1"), { recursive: true });
  ff("-i", "film-360-av1.mp4", "-i", "film-360.mp4", "-map", "0:v", "-map", "1:a", "-c", "copy", "-f", "hls", "-hls_time", "2", "-hls_playlist_type", "vod", "-hls_segment_type", "fmp4", "-hls_segment_filename", "film/av1/s%03d.m4s", "film/av1/index.m3u8");
  fs.writeFileSync(path.join(DIR, "film", "master-av1.m3u8"), '#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-STREAM-INF:BANDWIDTH=300000,RESOLUTION=640x360,CODECS="av01.0.01M.08,mp4a.40.2"\nav1/index.m3u8\n');
  // Encrypted; the key is on the page (ClearKey), which is as protected as a test gets.
  ff("-i", "red.mp4", "-c", "copy", "-encryption_scheme", "cenc-aes-ctr", "-encryption_key", "00112233445566778899aabbccddeeff", "-encryption_kid", "a7e61c373e219033c21091fa607bf3b8", "-movflags", "+faststart", "locked.mp4");
  fs.writeFileSync(
    path.join(DIR, "locked.mpd"),
    `<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT10S"><Period><AdaptationSet mimeType="video/mp4"><ContentProtection schemeIdUri="urn:mpeg:dash:mp4protection:2011" value="cenc"/><Representation id="1" width="640" height="360" bandwidth="500000"><BaseURL>locked.mp4</BaseURL><SegmentBase/></Representation></AdaptationSet></Period></MPD>`
  );
  fs.writeFileSync(path.join(DIR, "done"), VERSION);
}

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".mp4": "video/mp4", ".m4a": "audio/mp4", ".m4s": "video/iso.segment", ".webm": "video/webm", ".m3u8": "application/vnd.apple.mpegurl", ".mpd": "application/dash+xml", ".ts": "video/mp2t" };

/** The addresses in a playlist, resolved against where it really is. */
const absolute = (text, base) => text.replace(/^(?!#)(.+)$/gm, (line) => new URL(line, base).href);

/** Starts the site; resolves to { url, close, hits }. A second one is another origin. */
export async function serve(port = 0) {
  makeClips();
  const hits = [];
  const used = new Map(); // key -> what it was used for
  let newest = 0;

  const server = http.createServer((req, res) => {
    const address = new URL(req.url, `http://${req.headers.host}`);
    const here = address.origin;
    const [, area, ...rest] = decodeURIComponent(address.pathname).split("/");
    hits.push({ path: address.pathname + address.search, range: req.headers.range ?? null, time: Date.now(), from: req.headers.origin ?? null });
    const answer = (status, type, body = "", more = {}) => res.writeHead(status, { "content-type": type, "access-control-allow-origin": "*", "access-control-expose-headers": "content-range", "cache-control": "no-cache", ...more }).end(body);
    if (req.method === "OPTIONS") return res.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-headers": "*" }).end();
    if (rest.some((part) => part === "..")) return answer(400, "text/plain");

    const send = (file, type = TYPES[path.extname(file)] ?? "application/octet-stream", more = {}) => {
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return answer(404, "text/plain", "not found");
      const size = fs.statSync(file).size;
      const range = req.headers.range?.match(/bytes=(\d+)-(\d*)/);
      const from = Number(range?.[1] ?? 0);
      const to = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (from >= size) return answer(416, "text/plain", "", { "content-range": `bytes */${size}` });
      res.writeHead(range ? 206 : 200, { "content-type": type, "content-length": to - from + 1, "accept-ranges": "bytes", "access-control-allow-origin": "*", "access-control-expose-headers": "content-range", "cache-control": /mpegurl|dash/.test(type) ? "no-cache" : "max-age=60", ...(range && { "content-range": `bytes ${from}-${to}/${size}` }), ...more });
      if (req.method === "HEAD") return res.end();
      fs.createReadStream(file, { start: from, end: to }).pipe(res);
    };
    const clip = (parts) => path.join(DIR, ...parts);
    const text = (parts) => fs.readFileSync(clip(parts), "utf8");

    switch (area) {
      case "pages":
        return send(path.join(ROOT, "test/bench/pages", ...rest), undefined, { "service-worker-allowed": "/" });
      case "npm":
        return send(path.join(ROOT, "node_modules", ...rest));
      case "m":
        return send(clip(rest));
      case "as":
        return send(clip(rest.slice(1)), rest[0].replace("~", "/"));
      case "once": {
        const [key, ...parts] = rest;
        const id = `${key}/${parts.join("/")}`;
        if (used.has(id) && !req.headers.range) return answer(403, "text/plain", "this link was used already");
        used.set(id, true);
        return send(clip(parts));
      }
      case "newest": {
        const n = Number(rest[0]);
        if (n < newest) return answer(403, "text/plain", "expired");
        newest = n;
        return answer(200, TYPES[".m3u8"], absolute(text(rest.slice(1)), `${here}/m/${rest.slice(1).join("/")}`));
      }
      case "play":
        return answer(200, address.searchParams.get("type") ?? TYPES[".m3u8"], absolute(text([rest[0], "master.m3u8"]), `${here}/m/${rest[0]}/master.m3u8`));
      case "inside": {
        const [how, ...parts] = rest;
        const type = TYPES[path.extname(parts.at(-1))];
        const base = `${here}/m/${parts.join("/")}`;
        const body = type === TYPES[".mpd"] ? text(parts).replace(/<Period/, `<BaseURL>${new URL(".", base).href}</BaseURL><Period`) : absolute(text(parts), base);
        const packed = Buffer.from(body).toString("base64");
        return answer(200, "application/json", JSON.stringify({ ok: true, video: { id: 7, streams: [{ kind: "main", manifest: how === "text" ? body : how === "base64" ? packed : `data:${type};base64,${packed}` }] } }));
      }
      case "live": {
        const [name, file] = rest;
        const lines = Math.min(CLIPS[name].width, CLIPS[name].height);
        if (file === "master.m3u8") return answer(200, TYPES[".m3u8"], `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=${CLIPS[name].width}x${CLIPS[name].height}\nindex.m3u8\n`);
        const count = Math.round(CLIPS[name].seconds / 2);
        const now = Math.floor(Date.now() / 2000);
        const list = Array.from({ length: 6 }, (_, i) => now - 6 + i);
        return answer(200, TYPES[".m3u8"], `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:${list[0]}\n${list.map((n) => `#EXT-X-DISCONTINUITY\n#EXTINF:2.000,\n/m/${name}/${lines}/s${String(n % count).padStart(3, "0")}.ts?n=${n}\n`).join("")}`);
      }
      case "xor":
        return answer(200, "application/octet-stream", Buffer.from(fs.readFileSync(clip(rest)), (b) => b).map((b) => b ^ 0x5a));
      case "":
        return answer(200, TYPES[".html"], fs.readdirSync(path.join(ROOT, "test/bench/pages")).filter((f) => /^generic-.*html$/.test(f)).map((f) => `<p><a href="/pages/${f}">${f}</a>`).join(""));
    }
    answer(404, "text/plain", "not found");
  });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, hits, close: () => new Promise((r) => (server.closeAllConnections(), server.close(r))) };
}

// --- For the tests ---------------------------------------------------------------------

export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(ask, ms, step = 100) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(step)) {
    const answer = await ask();
    if (answer) return answer;
  }
  return null;
}

/** The kit's browser with an empty profile: a used one can go on with the worker's old code. */
export async function browser(profile) {
  const t = await start(profile, { size: "1360,1300", fresh: true });
  // On a busy PC the extension's worker starts late.
  t.worker ??= await until(() => t.ctx.serviceWorkers()[0], 120_000);
  if (t.worker) return t;
  await t.close();
  throw new Error("the extension did not start");
}

/** The film a file shows and the one it sounds like. */
export function recognise(file) {
  const ff = (args) => execFileSync("ffmpeg", ["-v", "error", "-i", file, ...args], { maxBuffer: 1e8, stdio: ["ignore", "pipe", "ignore"] });
  const nearest = (distance) => Object.entries(CLIPS).sort((a, b) => distance(a[1]) - distance(b[1]))[0];
  const rgb = [...ff(["-ss", "1", "-frames:v", "1", "-vf", "scale=1:1:flags=area", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"])];
  const samples = new Int16Array(new Uint8Array(ff(["-ss", "1", "-t", "1", "-ac", "1", "-ar", "8000", "-f", "s16le", "-"])).buffer);
  let turns = 0;
  for (let i = 1; i < samples.length; i++) if (samples[i - 1] < 0 !== samples[i] < 0) turns++;
  const tone = (turns / 2 / samples.length) * 8000;
  return { looks: nearest((c) => c.rgb.reduce((n, x, i) => n + (x - rgb[i]) ** 2, 0))[0], sounds: samples.length ? nearest((c) => Math.abs(c.tone - tone))[0] : null, rgb, tone: Math.round(tone) };
}

/** What is wrong with a saved file (from probe() and recognise()) that should be `clip`. */
export function compare(file, clip, lines = Math.min(CLIPS[clip].width, CLIPS[clip].height)) {
  const wrong = [];
  const { seconds } = CLIPS[clip];
  if (file.looks !== clip) wrong.push(`shows ${file.looks} [${file.rgb}]`);
  if (file.sounds !== clip) wrong.push(`sounds like ${file.sounds} (${file.tone} Hz)`);
  if (!(Math.abs(file.seconds - seconds) < 0.35)) wrong.push(`${file.seconds} s, not ${seconds}`);
  const [, codec, w, h] = file.video?.match(/^(\w+) (\d+)x(\d+)$/) ?? [];
  if (codec !== "h264" || Math.min(w, h) !== lines) wrong.push(`${file.video}, not h264 with ${lines} lines`);
  if (file.audio !== "aac") wrong.push(`sound: ${file.audio}`);
  return wrong;
}

/** Opens test/bench/pages/generic-<page>.html and waits until its players play. "page?variant"; ?other brings in the second site. */
export async function openPage(t, site, other, name) {
  const [page, variant] = name.split("?");
  const query = variant === "other" ? `?other=${encodeURIComponent(other.url)}` : variant ? `?${variant}` : "";
  await t.page.goto(`${site.url}/pages/generic-${page}.html${query}`, { waitUntil: "domcontentloaded" });
  const isReady = async () => (await Promise.all(t.page.frames().map((f) => f.evaluate(() => document.documentElement.dataset.ready === "yes" || !!document.querySelector("iframe")).catch(() => false)))).every(Boolean);
  if (!(await until(isReady, 60_000))) throw new Error("the page never got ready");
  await wait(500);
}
