// A small local site for the cases real sites make hard to repeat.
//   node test/bench/server.mjs [port]     or     import { serve } from "./bench/server.mjs"
//
//   /pages/<name>.html      the pages in ./pages
//   /media/<file>           test clips, made with ffmpeg on first use (a = 8 s, b = 12 s, tall = 9 s, 9:16)
//   /guarded/<file>         the same, but 403 without a Referer from this site
//   /slow/<file>            the same, about 200 KB/s
//   /page-instead/<file>    answers 200 with an HTML page
//   /broken/<file>          sends half of the file, then cuts the connection
//   /npm/<path>             files from node_modules (hls.js, dashjs)
//   /delay/<ms>/<file> …    more servers that behave badly, and streams of every
//                           kind in /media/streams: see streams.mjs
//   /cookie/<file> …        servers of plain files that make trouble: see files.mjs

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileAreas } from "./files.mjs";
import { areas as streamAreas, makeStreams } from "./streams.mjs";

const areas = { ...streamAreas, ...fileAreas };
const here = import.meta.dirname;
const root = path.resolve(here, "../..");
export const MEDIA = path.join(root, ".test", "media");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".mp4": "video/mp4", ".m4s": "video/iso.segment", ".webm": "video/webm", ".m3u8": "application/vnd.apple.mpegurl", ".mpd": "application/dash+xml", ".ts": "video/mp2t", ".jpg": "image/jpeg", ".key": "application/octet-stream" };

export function makeMedia() {
  if (fs.existsSync(path.join(MEDIA, "done"))) return;
  fs.mkdirSync(MEDIA, { recursive: true });
  const ff = (...args) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { cwd: MEDIA });
  const clip = (name, seconds, size, tone, extra = []) =>
    ff("-f", "lavfi", "-i", `testsrc2=size=${size}:rate=30:duration=${seconds}`, "-f", "lavfi", "-i", `sine=frequency=${tone}:duration=${seconds}`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "30", "-b:v", "900k", "-c:a", "aac", "-shortest", ...extra, name);
  clip("a.mp4", 8, "1280x720", 440, ["-movflags", "+faststart"]);
  clip("b.mp4", 12, "854x480", 660, ["-movflags", "+faststart"]);
  clip("tall.mp4", 9, "720x1280", 550, ["-movflags", "+faststart"]);
  clip("frag.mp4", 10, "640x360", 330, ["-movflags", "frag_keyframe+empty_moov+default_base_moof"]);
  for (const d of ["hls", "hls-aes", "dash"]) fs.mkdirSync(path.join(MEDIA, d), { recursive: true });
  ff("-i", "b.mp4", "-map", "0:v", "-map", "0:v", "-map", "0:a", "-map", "0:a", "-s:v:0", "854x480", "-s:v:1", "426x240", "-c:v", "libx264", "-g", "60", "-c:a", "aac", "-f", "hls", "-hls_time", "2", "-hls_playlist_type", "vod", "-master_pl_name", "master.m3u8", "-var_stream_map", "v:0,a:0 v:1,a:1", "-hls_segment_filename", "hls/v%v_%03d.ts", "hls/v%v.m3u8");
  fs.renameSync(path.join(MEDIA, "hls", "master.m3u8"), path.join(MEDIA, "hls", "master.m3u8.tmp"));
  fs.renameSync(path.join(MEDIA, "hls", "master.m3u8.tmp"), path.join(MEDIA, "hls", "master.m3u8"));
  fs.writeFileSync(path.join(MEDIA, "hls-aes", "enc.key"), Buffer.from("00112233445566778899aabbccddeeff", "hex"));
  fs.writeFileSync(path.join(MEDIA, "keyinfo"), "enc.key\nhls-aes/enc.key\n");
  ff("-i", "a.mp4", "-c", "copy", "-f", "hls", "-hls_time", "2", "-hls_playlist_type", "vod", "-hls_key_info_file", "keyinfo", "-hls_segment_filename", "hls-aes/s%03d.ts", "hls-aes/index.m3u8");
  ff("-i", "a.mp4", "-map", "0:v", "-map", "0:v", "-map", "0:a", "-s:v:0", "1280x720", "-s:v:1", "640x360", "-c:v", "libx264", "-g", "60", "-c:a", "aac", "-f", "dash", "-seg_duration", "2", "-adaptation_sets", "id=0,streams=v id=1,streams=a", "dash/index.mpd");
  fs.writeFileSync(path.join(MEDIA, "done"), "");
}

function send(req, res, file, { slow = 0, cut = false, ranges = true } = {}) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return res.writeHead(404).end("not found");
  const size = fs.statSync(file).size;
  const range = req.headers.range?.match(/bytes=(\d*)-(\d*)/);
  const from = range?.[1] ? Number(range[1]) : 0;
  const to = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  res.writeHead(range ? 206 : 200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream", "content-length": to - from + 1, ...(ranges && { "accept-ranges": "bytes" }), "access-control-allow-origin": "*", "cache-control": "no-store", ...(range && { "content-range": `bytes ${from}-${to}/${size}` }) });
  if (req.method === "HEAD") return res.end();
  if (!slow && !cut) return fs.createReadStream(file, { start: from, end: to }).pipe(res);
  const data = fs.readFileSync(file).subarray(from, to + 1);
  const stop = cut ? Math.floor(data.length / 2) : data.length;
  let at = 0;
  const step = () => {
    if (res.destroyed) return;
    if (at >= stop) return cut ? res.destroy() : res.end();
    res.write(data.subarray(at, (at = Math.min(at + 20_000, stop))));
    setTimeout(step, slow ? 100 : 5);
  };
  step();
}

/**
 * Starts the site; resolves to { url, close, hits }. Pages from a second port are
 * another origin. `streams`: also make /media/streams, which takes a minute once.
 */
export async function serve(port = 0, { streams = false } = {}) {
  makeMedia();
  if (streams) makeStreams(MEDIA);
  const hits = [];
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, "http://x");
    hits.push({ path: pathname, referer: req.headers.referer ?? null, range: req.headers.range ?? null, cookie: req.headers.cookie ?? null, host: req.headers.host, time: Date.now() });
    const [, area, ...rest] = decodeURIComponent(pathname).split("/");
    const name = rest.join("/");
    if (name.includes("..")) return res.writeHead(400).end();
    if (area === "pages") return send(req, res, path.join(here, "pages", name));
    if (area === "npm") return send(req, res, path.join(root, "node_modules", name));
    const file = path.join(MEDIA, name);
    if (area === "media") return send(req, res, file);
    if (Object.hasOwn(areas, area)) return areas[area](req, res, rest, { media: MEDIA, send });
    if (area === "slow") return send(req, res, file, { slow: 1 });
    if (area === "broken") return send(req, res, file, { cut: true });
    if (area === "page-instead") return res.writeHead(200, { "content-type": TYPES[".html"] }).end("<h1>Please sign in</h1>");
    if (area === "guarded") return req.headers.referer?.startsWith(`http://${req.headers.host}/`) ? send(req, res, file) : res.writeHead(403).end("no referer");
    if (pathname === "/") return res.writeHead(200, { "content-type": TYPES[".html"] }).end(fs.readdirSync(path.join(here, "pages")).map((f) => `<p><a href="/pages/${f}">${f}</a>`).join(""));
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, hits, close: () => new Promise((r) => (server.closeAllConnections(), server.close(r))) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.join(here, "server.mjs")) console.log((await serve(Number(process.argv[2]) || 8099, { streams: true })).url);
