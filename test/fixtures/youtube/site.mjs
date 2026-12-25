// A stand-in for YouTube on this machine, for everything the real one makes
// slow, random or impolite to repeat: swiping fast, clicking in the first
// second, adverts, refusals, a slow line.
//
//   const site = await serve();
//   const t = await start("youtube-local", { args: site.browser });   // every address now leads here
//   site.log                       what was asked for, and by whom
//
// It keeps the rules that matter: a token is good for one video; the player's
// stand-in token is served one megabyte and then refused; signatures and `n`
// have to go through the player script (base.js).

import { execFileSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import { formatsOf } from "./formats.mjs";
import { playerRequest, REAL, STAND_IN } from "./request.mjs";

const here = import.meta.dirname;
const MEDIA = path.resolve(here, "../../../.test/media/youtube");
const MB = 1_000_000;
export const VISITOR = "CgtzdGFuZC1pbi1pZA%3D%3D";
export const PLAYER_ID = "0stand1n";

// Every video has a length of its own, so a file tells which one it is.
const video = (id, seconds, more = {}) => ({ id, seconds, tall: true, stamp: `17000000${String(Math.round(seconds * 100)).padStart(8, "0")}`, title: `Short of ${seconds} seconds`, author: "Stand-in Channel", ...more });
export const SHORTS = Array.from({ length: 14 }, (_, i) => video(`short-${String(i).padStart(2, "0")}aaa`, 9 + i * 1.5));
const LANDSCAPE = { tall: false };
export const WATCH = video("watch-video", 41, { ...LANDSCAPE, title: "A normal video" });
export const LONG = video("long--video", 640, { ...LANDSCAPE, title: "A long video" });
export const MINUTE = video("minutevideo", 75, { ...LANDSCAPE, title: "More than a minute", mbps: 0.8 });
export const LONG_SHORT = video("long--short", 77, { title: "A Short of more than a minute", mbps: 0.8 });
export const TINY = video("tiny--video", 5, { title: "#tags #only", mbps: 0.8 });
export const ADVERT = video("advert-vide", 6.4, { ...LANDSCAPE, title: "Buy this" });
export const DUBBED = video("dubbed-vide", 12, { ...LANDSCAPE, title: "A dubbed video", dubs: true });
export const LIVE = video("live--video", 30, { ...LANDSCAPE, title: "A live stream", mbps: 0.8, live: true });
const VIDEOS = new Map([...SHORTS, WATCH, LONG, MINUTE, LONG_SHORT, TINY, ADVERT, DUBBED, LIVE].map((v) => [v.id, v]));

// --- Media -------------------------------------------------------------------

const file = (kind, v) => path.join(MEDIA, `${kind}-${v.id}.mp4`);
function make() {
  fs.mkdirSync(MEDIA, { recursive: true });
  const ff = (...args) => execFileSync("ffmpeg", ["-v", "error", "-y", "-threads", "4", ...args], { cwd: MEDIA });
  // Like YouTube's own files: one track each, in fragments, with an index.
  const pieces = ["-movflags", "frag_keyframe+empty_moov+default_base_moof+global_sidx"];
  let hue = 0;
  for (const v of VIDEOS.values()) {
    hue += 47;
    if (fs.existsSync(file("small", v))) continue;
    const seconds = v === LONG ? 20 : v.seconds;
    // Smaller than YouTube's 1080p, which would take minutes to make, but noisy
    // enough to weigh the same.
    const [w, h] = v.tall ? [360, 640] : [640, 360];
    const colour = `0x${[0, 85, 170].map((shift) => Math.round(127 + 100 * Math.sin(((hue + shift) * Math.PI) / 128)).toString(16).padStart(2, "0")).join("")}`;
    const picture = `color=c=${colour}:size=${w}x${h}:rate=30:duration=${seconds},format=yuv420p,noise=alls=60:allf=t`;
    const rate = `${(v.mbps ?? 2.8) * 1000}k`;
    ff("-f", "lavfi", "-i", picture, "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-g", "60", "-b:v", rate, "-maxrate", rate, "-bufsize", "2M", ...pieces, "part-v.mp4");
    ff("-f", "lavfi", "-i", `sine=frequency=${200 + hue}:duration=${seconds}:sample_rate=44100`, "-c:a", "aac", "-b:a", "128k", ...pieces, "part-a.mp4");
    const again = v === LONG ? ["-stream_loop", String(v.seconds / seconds - 1)] : [];
    ff(...again, "-i", "part-v.mp4", "-c", "copy", ...pieces, file("video", v));
    ff(...again, "-i", "part-a.mp4", "-c", "copy", "-t", String(v.seconds), ...pieces, file("audio", v));
    ff("-i", file("video", v), "-i", file("audio", v), "-vf", "scale=iw/2:ih/2", "-c:v", "libx264", "-preset", "ultrafast", "-b:v", "150k", "-c:a", "copy", "-g", "60", "-movflags", "frag_keyframe+empty_moov+default_base_moof", file("shown", v));
    ff("-i", file("shown", v), "-c", "copy", "-movflags", "+faststart", file("small", v));
  }
  if (!fs.existsSync(path.join(MEDIA, "key.pem"))) execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "key.pem", "-out", "cert.pem", "-days", "30", "-subj", "/CN=stand-in"], { cwd: MEDIA, stdio: "ignore", env: { ...process.env, MSYS_NO_PATHCONV: "1" } });
}

/** What the page's player shows, as it gets it: the first 20 seconds (`part` 1), or the rest. */
function shown(v, part) {
  const data = fs.readFileSync(file("shown", v));
  let cut = data.length; // after ten fragments of 2 seconds
  for (let at = 0, n = 0; at < data.length; at += data.readUInt32BE(at)) if (data.toString("latin1", at + 4, at + 8) === "moof" && ++n > 10) cut = Math.min(cut, at);
  return part === 1 ? data.subarray(0, cut) : data.subarray(cut);
}

// --- What the real site knows ------------------------------------------------------

const tokenOf = (v, real) => Buffer.from(`${real ? "real" : "cold"}:${v.id}:`.padEnd(real ? REAL : STAND_IN, "."));
const reversed = (s) => [...s].reverse().join("");
const N = "aBcD1234";
const MOVED = `x${reversed(N)}`;
const signature = (v, itag) => `sig-${itag}-${v.id}`;
const VERSION = 20444; // base.js's own number; signatures are made for the number a request names

const KINDS = { 137: "video", 140: "audio", 18: "small" }; // the formats there are files for

/**
 * The formats as the page's own player gets them (no addresses), or, given
 * `forVersion`, as the MWEB client does: an address for the small file alone,
 * or (`every`), as it was until 2026, for all of them.
 */
function formats(v, base, forVersion, every) {
  return formatsOf({ seconds: v.seconds, stamp: v.stamp, tall: v.tall, dubs: v.dubs }).map(({ signatureCipher, ...f }) => {
    const kind = KINDS[f.itag];
    const size = kind ? fs.statSync(file(kind, v)).size : Number(f.contentLength);
    const url = `${base}/videoplayback?expire=1&id=o-${v.id}&itag=${f.itag}&lmt=${f.lastModified}&c=MWEB&n=${N}&clen=${size}&video=${v.id}&track=${encodeURIComponent(f.audioTrack?.displayName.split(" ").at(-1) ?? "")}`;
    // What base.js turns back into the signature: reversed, and three letters too many.
    const s = reversed(`${forVersion === VERSION ? "abc" : "other"}${signature(v, f.itag)}`);
    const cipher = { contentLength: String(size), signatureCipher: new URLSearchParams({ s, sp: "sig", url }).toString() };
    // The small file comes signed, and often without its size.
    const small = { contentLength: v.tall ? String(size) : undefined, url: `${url}&sig=${signature(v, f.itag)}` };
    return { ...f, contentLength: String(size), ...(forVersion && (f.itag === 18 ? small : every && cipher)) };
  });
}

const details = (v) => ({ videoId: v.id, title: v.title, author: v.author, lengthSeconds: v.live ? "0" : String(Math.round(v.seconds)), ...(v.live && { isLive: true }), isLiveContent: !!v.live });

/** What a page's own player knows about a video, and the requests it will send for it. */
const known = (v) => ({ ...v, response: { videoDetails: details(v), playabilityStatus: { status: "OK" }, streamingData: { adaptiveFormats: formats(v) } }, requests: Object.fromEntries([false, true].map((real) => [real ? "real" : "cold", playerRequest({ stamp: v.stamp, token: tokenOf(v, real), video: v.tall ? 136 : 137, buffered: real })])) });

function page(kind, id, options) {
  const config = { INNERTUBE_CONTEXT: { client: { clientName: "WEB", clientVersion: "2.0", hl: "en", gl: "PK", visitorData: VISITOR } }, STS: "build" in options ? 20444001 : VERSION, PLAYER_JS_URL: `/s/player/${"build" in options ? "0dd8a11d" : PLAYER_ID}/player_ias.vflset/en_US/base.js`, LOGGED_IN: false };
  const at = SHORTS.findIndex((v) => v.id === id);
  const list = kind === "shorts" && at >= 0 ? SHORTS : [VIDEOS.get(id) ?? WATCH];
  const site = { kind, at: Math.max(at, 0), options, videos: list.map(known), advert: known(ADVERT), other: known(TINY) };
  return `<!doctype html><meta charset="utf-8"><title>${list[site.at]?.title ?? "Home"} - YouTube</title>
<style>body{margin:0;background:#111;color:#eee;font:14px sans-serif;overflow:hidden}.html5-video-player{position:relative;background:#000}video{width:100%;height:100%;display:block}
#shorts-player{width:450px;height:800px;margin:20px auto}#movie_player{width:960px;height:540px;margin:20px}body.embed #movie_player{width:100vw;height:100vh;margin:0}.small #movie_player{position:fixed;right:20px;bottom:20px;width:400px;height:225px}#inline-preview-player{width:480px;height:270px;margin:20px}</style>
<body class="${kind}"><script>window.ytcfg={data_:${JSON.stringify(config)},get(k){return this.data_[k]}};const SITE=${JSON.stringify(site).replace(/</g, "\\u003c")}</script><script>${fs.readFileSync(path.join(here, "page.js"), "utf8")}</script>`;
}

function reply(body, base, every) {
  const v = VIDEOS.get(body.videoId);
  if (!v) return { playabilityStatus: { status: "ERROR", reason: "Video unavailable" } };
  const version = body.playbackContext?.contentPlaybackContext?.signatureTimestamp ?? -1;
  const list = formats(v, base, version, every);
  return { responseContext: {}, playabilityStatus: { status: "OK", playableInEmbed: true }, videoDetails: details(v), streamingData: { expiresInSeconds: "21540", serverAbrStreamingUrl: `${base}/videoplayback?expire=4102444800&id=o-${v.id}&sabr=1&c=MWEB`, formats: list.filter((f) => f.itag === 18), adaptiveFormats: list.filter((f) => f.itag !== 18) } };
}

// --- The server --------------------------------------------------------------------

/**
 * `delay`: ms before any answer; `mbps`: the line's speed, shared by all;
 * `every`: all formats have an address; `answer(request)`: may answer something
 * else (return true when it did), or keep it waiting (return a promise).
 *
 * The page's own way of getting media (SABR) is not to be had here: whoever
 * tries it gets something that is no media. test/fixtures/youtube-backup has
 * that way.
 */
export async function serve({ delay = 30, mbps = 300 } = {}) {
  make();
  const site = { log: [], delay, mbps, every: false, answer: null };
  let free = 0; // when the line is free again

  async function send(res, data) {
    const gone = new AbortController();
    res.once("close", () => gone.abort());
    for (let at = 0; at < data.length && !res.destroyed; ) {
      const part = data.subarray(at, at + 65536);
      const now = performance.now();
      free = Math.max(free, now) + (part.length * 8) / (site.mbps * 1000);
      if (free - now > 4) await new Promise((r) => setTimeout(r, free - now));
      if (!res.write(part)) await once(res, "drain", { signal: gone.signal }).catch(() => {});
      at += part.length;
    }
    res.end();
  }

  async function handle(req, res) {
    const host = req.headers.host.replace(/:\d+$/, "");
    const url = new URL(req.url, `https://${host}`);
    const entry = { host, path: url.pathname, method: req.method, cookies: req.headers.cookie ?? null, origin: req.headers.origin ?? null, referer: req.headers.referer ?? null, rn: url.searchParams.get("rn"), at: Date.now(), status: 0 };
    if (/youtube|googlevideo/.test(host)) site.log.push(entry);
    res.on("finish", () => Object.assign(entry, { status: res.statusCode, took: Date.now() - entry.at }));
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    await new Promise((r) => setTimeout(r, site.delay));
    const html = (text) => res.writeHead(200, { "content-type": "text/html; charset=utf-8", "set-cookie": ["VISITOR_INFO1_LIVE=secret; Path=/; Domain=youtube.com; Secure; SameSite=None", "SID=secret; Path=/; Domain=youtube.com; Secure"] }).end(text);
    const open = { "access-control-allow-origin": "*" };
    if (await site.answer?.({ url, host, req, res, body, entry })) return;

    if (host.endsWith(".googlevideo.com")) {
      if (req.method === "POST") return res.writeHead(200, open).end("media"); // the page's own player
      const q = url.searchParams;
      const v = VIDEOS.get(q.get("video"));
      const [from, to] = (req.headers.range?.match(/(\d+)-(\d+)/) ?? [0, 0, Number(q.get("clen")) - 1]).slice(1).map(Number);
      const token = Buffer.from(q.get("pot") ?? "", "base64url").toString();
      const good = token.startsWith(`real:${v.id}:`) || (token.startsWith(`cold:${v.id}:`) && to < MB);
      Object.assign(entry, { video: v.id, itag: Number(q.get("itag")), track: q.get("track"), from, to, token: token.replace(/\.+$/, "") });
      if (!good || q.get("sig") !== signature(v, q.get("itag")) || q.get("n") !== MOVED) return res.writeHead(403, open).end();
      const data = fs.readFileSync(file(KINDS[q.get("itag")], v));
      const part = data.subarray(from, to + 1);
      res.writeHead(206, { ...open, "content-type": "video/mp4", "content-length": part.length, "content-range": `bytes ${from}-${to}/${data.length}` });
      return send(res, part);
    }
    if (url.pathname === "/youtubei/v1/player") {
      entry.body = JSON.parse(body);
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply(entry.body, "https://rr1---sn-stand-in.googlevideo.com", site.every)));
    }
    if (url.pathname.startsWith("/s/player/")) return res.writeHead(200, { "content-type": "text/javascript" }).end(fs.readFileSync(path.join(here, "base.js")));
    if (url.pathname.startsWith("/play/")) return res.writeHead(200, { "content-type": "video/mp4", ...open }).end(shown(VIDEOS.get(url.pathname.slice(6)), Number(url.searchParams.get("part"))));
    const options = Object.fromEntries(url.searchParams);
    const [, kind, id] = url.pathname.split("/");
    if (/(^|\.)youtube(-nocookie)?\.com$/.test(host)) {
      if (kind === "watch") return html(page("watch", url.searchParams.get("v"), options));
      if (["shorts", "embed"].includes(kind)) return html(page(kind, id, options));
      if (url.pathname === "/") return html(page("home", WATCH.id, options));
    }
    if (host === "other-site.test") return html(`<!doctype html><title>Some article</title><body style="margin:0"><iframe src="https://www.${options.host ?? "youtube.com"}/embed/${options.id ?? WATCH.id}" width="800" height="450" allow="autoplay"></iframe>`);
    res.writeHead(404).end();
  }

  const server = https.createServer({ key: fs.readFileSync(path.join(MEDIA, "key.pem")), cert: fs.readFileSync(path.join(MEDIA, "cert.pem")) }, (req, res) => handle(req, res).catch((e) => (console.error("stand-in:", e), res.destroy())));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  return Object.assign(site, {
    browser: [`--host-resolver-rules=MAP * 127.0.0.1:${port}`, "--ignore-certificate-errors"],
    close: () => (server.closeAllConnections(), server.close()),
  });
}
