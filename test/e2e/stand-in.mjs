// Pages of our own at the real addresses of a site, for sites the test browser
// is not shown. Inside the test browser, and only there, the given hosts lead to
// a small https server on this computer, so the extension's manifest, its site
// script, its downloads and its requests are all the real thing. Nothing is sent
// to the site.
//
//   const stand = await standIn({ "www.example.com": (path) => file or { type, body } or null });
//   const t = await start("example", { args: stand.args });
//
// Any other address leads nowhere, unless `network: true` leaves those alone.

import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import { makeMedia, MEDIA } from "../bench/server.mjs";

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mp4": "video/mp4", ".m3u8": "application/vnd.apple.mpegurl", ".mpd": "application/dash+xml", ".m4s": "video/iso.segment", ".ts": "video/mp2t" };

/** A certificate of our own. The test browser is told to take this one, and no other, as it is. */
function certificate() {
  const dir = path.join(MEDIA, "..", "stand-in");
  const [key, cert] = [path.join(dir, "key.pem"), path.join(dir, "cert.pem")];
  if (!fs.existsSync(cert)) {
    fs.mkdirSync(dir, { recursive: true });
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "3650", "-subj", "/CN=stand-in", "-keyout", key, "-out", cert], { stdio: "ignore", env: { ...process.env, MSYS_NO_PATHCONV: "1" } });
  }
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}

const fingerprint = (cert) => createHash("sha256").update(new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" })).digest("base64");

export async function standIn(hosts, { network = false } = {}) {
  makeMedia();
  const hits = [];
  const own = certificate();
  const server = https.createServer(own, (req, res) => {
    const host = req.headers.host.replace(/:\d+$/, "");
    const url = new URL(req.url, `https://${host}`);
    hits.push({ host, path: url.pathname, referer: req.headers.referer ?? null });
    const found = hosts[host]?.(url.pathname, url);
    const file = typeof found === "string" ? found : null;
    if (!found || (file && !fs.existsSync(file))) return res.writeHead(404).end();
    const body = file ? fs.readFileSync(file) : Buffer.from(found.body);
    const range = req.headers.range?.match(/bytes=(\d+)-(\d*)/);
    const [from, to] = range ? [Number(range[1]), Math.min(Number(range[2] || Infinity), body.length - 1)] : [0, body.length - 1];
    res.writeHead(range ? 206 : 200, { "content-type": found.type ?? TYPES[path.extname(file ?? "")] ?? "application/octet-stream", "content-length": to - from + 1, "accept-ranges": "bytes", "access-control-allow-origin": "*", ...(range && { "content-range": `bytes ${from}-${to}/${body.length}` }) });
    res.end(req.method === "HEAD" ? undefined : body.subarray(from, to + 1));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const rules = Object.keys(hosts).map((host) => `MAP ${host}:443 127.0.0.1:${port}`);
  if (!network) rules.push("MAP * ~NOTFOUND", "EXCLUDE 127.0.0.1");
  return {
    hits,
    args: [`--host-resolver-rules=${rules.join(",")}`, `--ignore-certificate-errors-spki-list=${fingerprint(own.cert)}`],
    close: () => new Promise((r) => (server.closeAllConnections(), server.close(r))),
  };
}
