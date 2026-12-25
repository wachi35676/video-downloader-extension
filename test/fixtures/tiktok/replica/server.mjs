// TikTok on this PC: its pages (page.js) and its file servers, with the rules
// these had in December 2026. The test browser is told that *.tiktok.com is
// here, so everything runs under the real names, and nothing goes out.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { ROOT } from "../../../kit.mjs";
import { inReact } from "../../../react/versions.mjs";
import { embedded } from "../embedded.mjs";

const home = path.join(ROOT, ".test", "tiktok-replica");
const DAY = 86400;

/** The posts of posts.json, with addresses that are good for two more days. */
function loadPosts() {
  const until = Math.floor(Date.now() / 1000) + 2 * DAY;
  const text = fs.readFileSync(new URL("../posts.json", import.meta.url), "utf8");
  return JSON.parse(text.replace(/([?&]expire=)\d+/g, `$1${until}`).replace(/(\/0{32}\/)[0-9a-f]{8}(\/)/g, `$1${until.toString(16)}$2`));
}

/** One clip per post, as long as the post, in its own colour and with its own tone. */
function clipOf({ id, video }, n) {
  const file = path.join(home, `${id}.mp4`);
  if (!fs.existsSync(file)) {
    const seconds = video.duration + 0.4; // TikTok's JSON rounds down
    const input = (source) => ["-f", "lavfi", "-i", `${source}:duration=${seconds}`];
    execFileSync("ffmpeg", ["-v", "error", "-y", ...input(`testsrc2=size=${video.width}x${video.height}:rate=${seconds > 60 ? 2 : 10}`), ...input(`sine=frequency=${220 + 40 * n}`), "-vf", `hue=h=${n * 28}`, "-c:v", "libx264", "-preset", "ultrafast", "-crf", "42", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "32k", "-movflags", "+faststart", file]);
  }
  return file;
}

// Each quality of a post is that clip with a note at its end, in a box that
// players skip: a saved file says itself which post and which quality it is.
const NOTE = "free";
function withNote({ clip, note }) {
  const box = Buffer.from(`....${NOTE}${JSON.stringify(note)}`);
  box.writeUInt32BE(box.length);
  return Buffer.concat([fs.readFileSync(clip), box]);
}
export function noteIn(file) {
  const bytes = fs.readFileSync(file);
  const at = bytes.lastIndexOf(NOTE);
  try {
    return JSON.parse(bytes.subarray(at + NOTE.length).toString());
  } catch {
    return null;
  }
}

// Files are told apart by their path, the ones of the play address by their file_id.
const keyOf = (url) => (url.pathname === "/aweme/v1/play/" ? url.searchParams.get("file_id") : url.pathname);

function certificate() {
  const [key, cert] = ["key.pem", "cert.pem"].map((f) => path.join(home, f));
  if (!fs.existsSync(cert)) {
    const openssl = ["C:/Program Files/Git/usr/bin/openssl.exe"].find((f) => fs.existsSync(f)) ?? "openssl";
    execFileSync(openssl, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "3650", "-subj", "/CN=replica", "-addext", "subjectAltName=DNS:*.tiktok.com,DNS:blog.example", "-keyout", key, "-out", cert], { stdio: "ignore" });
  }
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}

export async function serveTikTok() {
  fs.mkdirSync(home, { recursive: true });
  const posts = loadPosts();
  const files = new Map();
  Object.values(posts).forEach((post, n) => {
    if (!post.video.playAddr) return;
    const clip = clipOf(post, n);
    const add = (urls, note) => {
      const file = { clip, note: { id: post.id, ...note } };
      for (const url of urls) if (url && !files.has(keyOf(new URL(url)))) files.set(keyOf(new URL(url)), file);
    };
    for (const b of post.video.bitrateInfo) add(b.PlayAddr.UrlList, { codec: b.CodecType, width: b.PlayAddr.Width, bitrate: b.Bitrate, format: b.Format });
    const { PlayAddrStruct: play, codecType, bitrate, format, playAddr, downloadAddr } = post.video;
    add([playAddr, ...play.UrlList], { codec: codecType, width: play.Width, bitrate, format });
    add([downloadAddr], { watermark: true });
  });

  let script; // built when the page first asks for it
  const pageScript = () => (script ??= build({ entryPoints: [fileURLToPath(new URL("page.js", import.meta.url))], bundle: true, format: "esm", write: false, logLevel: "error", ...inReact("18.3.1") }).then((r) => r.outputFiles[0].text));
  const page = (data) =>
    `<!doctype html><meta charset="utf-8"><title>TikTok - Make Your Day</title><div id="app"></div><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({ __DEFAULT_SCOPE__: data }).replaceAll("<", "\\u003C")}</script><script type="module" src="/page.js"></script>`;

  const hits = [];
  const slow = new Map(); // post id -> ms that a download of it takes (the page's own requests stay fast)
  const server = https.createServer(certificate(), (req, res) => {
    const url = new URL(req.url, `https://${req.headers.host}`);
    const cookie = /tt_chain_token=/.test(req.headers.cookie ?? "");
    const referer = /^https:\/\/www\.tiktok\.com\//.test(req.headers.referer ?? "");
    const host = url.hostname.split(".")[0];
    const hit = { host, path: url.pathname, dest: req.headers["sec-fetch-dest"] ?? "none", cookie, referer: req.headers.referer };
    hits.push(hit);
    const send = (status, type, body, headers = {}) => {
      hit.status = status;
      res.writeHead(status, { "content-type": type, "content-length": Buffer.byteLength(body), ...headers }).end(body);
    };

    const asksFile = host !== "www" || url.pathname === "/aweme/v1/play/";
    if (url.hostname.endsWith(".tiktok.com") && asksFile) {
      const allowed = { "v19-webapp-prime": cookie, "v16-webapp-prime": cookie && referer, "v16-webapp": true, www: referer }[host];
      const file = files.get(keyOf(url));
      const cors = { "access-control-allow-origin": req.headers.origin ?? "*", "access-control-allow-credentials": "true", "accept-ranges": "bytes", "cache-control": "no-store" };
      if (!allowed || !file) return send(allowed ? 404 : 403, "text/plain", "", cors);
      const bytes = withNote(file);
      const range = req.headers.range?.match(/bytes=(\d+)-(\d*)/);
      const wait = !req.headers.origin && slow.get(file.note.id);
      if (wait) {
        res.writeHead(200, { "content-type": "video/mp4", "content-length": bytes.length });
        res.write(bytes.subarray(0, bytes.length / 2));
        return void setTimeout(() => res.end(bytes.subarray(bytes.length / 2)), wait);
      }
      if (!range) return send(200, "video/mp4", bytes, cors);
      const [from, to] = [+range[1], range[2] ? Math.min(+range[2], bytes.length - 1) : bytes.length - 1];
      return send(206, "video/mp4", bytes.subarray(from, to + 1), { ...cors, "content-range": `bytes ${from}-${to}/${bytes.length}` });
    }
    if (url.hostname === "blog.example") return send(200, "text/html", `<!doctype html><title>A blog</title><h1>Seen today</h1><iframe width="360" height="640" allow="autoplay" src="https://www.tiktok.com${url.pathname}"></iframe>`);
    const embeds = /^\/(embed|player)\//.test(url.pathname);
    const head = { "set-cookie": `tt_chain_token=replica; Domain=.tiktok.com; Path=/; Secure; HttpOnly; SameSite=${embeds ? "None" : "Lax"}` };
    if (url.pathname === "/page.js") return void pageScript().then((text) => send(200, "text/javascript", text));
    if (url.pathname === "/api/recommend/item_list/") return send(200, "application/json", JSON.stringify({ itemList: Object.values(posts) }));
    if (url.pathname === "/player/api/v1/items") return send(200, "application/json", JSON.stringify({ items: Object.values(posts).filter(({ id }) => id === url.searchParams.get("item_ids")).map(embedded) }));
    const post = Object.values(posts).find(({ id }) => url.pathname.endsWith(`/video/${id}`));
    if (post) return send(200, "text/html", page({ "webapp.video-detail": { itemInfo: { itemStruct: post } } }), head);
    if (["/foryou", "/explore"].includes(url.pathname) || embeds) return send(200, "text/html", page({}), head);
    send(404, "text/plain", "");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    posts,
    hits,
    slow,
    // Every other name leads nowhere.
    args: [`--host-resolver-rules=MAP *.tiktok.com:443 127.0.0.1:${server.address().port}, MAP blog.example:443 127.0.0.1:${server.address().port}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`, "--ignore-certificate-errors"],
    close: () => (server.closeAllConnections(), new Promise((r) => server.close(r))),
  };
}
