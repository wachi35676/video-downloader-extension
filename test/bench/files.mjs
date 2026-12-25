// Servers of plain files that make trouble on the way from a click to a file
// (test/e2e/save.mjs). Each takes a file of /media after the name of the area:
//
//   /cookie/<file>        wants its cookie (from /cookie/set) and a Referer of this site, like TikTok
//   /only-look/<file>     answers what a script asks; the browser's own download is refused (403)
//   /swap/<file>          the same, but the browser's download gets a sign-in page
//   /other/<file>         the same, but it gets another file, tall.mp4
//   /stop/<file>          a range is fine; the whole file stops in the middle, for ever
//   /cut/<file>           a range is fine; the whole file ends in the middle
//   /never/<file>         no answer at all
//   /empty/<file>         200 with nothing in it
//   /json/<file>          200 with an error in JSON
//   /pace/<kB>/<file>     that many kB per second
//   /named/<file>         says it is called "evil.exe", and no type
//   /moved/<file>         302 to /media/<file>
//   /to/<address>         302 to any address

import fs from "node:fs";
import path from "node:path";

// The browser's download manager asks the way a click on a link does.
const isDownload = (req) => req.headers["sec-fetch-mode"] === "navigate";
const ownPage = (req) => req.headers.referer?.startsWith(`http://${req.headers.host}/`);

/** Sends the file (or the range asked for) at `pace` bytes per second, up to `until`, and then ends or waits. */
function trickle(req, res, file, { pace = 5e6, until = Infinity, cut = false } = {}) {
  const size = fs.statSync(file).size;
  const [, from = "0", to = ""] = req.headers.range?.match(/bytes=(\d+)-(\d*)/) ?? [];
  const last = to ? Math.min(Number(to), size - 1) : size - 1;
  const data = fs.readFileSync(file).subarray(Number(from), last + 1);
  res.writeHead(req.headers.range ? 206 : 200, { "content-type": "video/mp4", "content-length": data.length, "accept-ranges": "bytes", "cache-control": "no-store", ...(req.headers.range && { "content-range": `bytes ${from}-${last}/${size}` }) });
  let at = 0;
  const step = () => {
    if (res.destroyed) return;
    const next = Math.min(at + Math.ceil(pace / 20), data.length, until);
    if (next > at) res.write(data.subarray(at, next));
    at = next;
    if (at >= data.length) return res.end();
    if (at >= until) return cut && res.destroy();
    setTimeout(step, 50);
  };
  step();
}

export const fileAreas = {
  cookie(req, res, rest, { media, send }) {
    if (rest[0] === "set") return res.writeHead(200, { "content-type": "text/html", "set-cookie": "bench=1; Path=/; HttpOnly; SameSite=Lax" }).end("<title>Cookie</title>");
    if (!/\bbench=1\b/.test(req.headers.cookie ?? "")) return res.writeHead(403).end("no cookie");
    if (!ownPage(req)) return res.writeHead(403).end("no referer");
    send(req, res, path.join(media, ...rest));
  },
  "only-look"(req, res, rest, { media, send }) {
    if (isDownload(req)) return res.writeHead(403).end("no");
    send(req, res, path.join(media, ...rest));
  },
  swap(req, res, rest, { media, send }) {
    if (isDownload(req)) return res.writeHead(200, { "content-type": "text/html" }).end("<h1>Please sign in</h1>");
    send(req, res, path.join(media, ...rest));
  },
  other(req, res, rest, { media, send }) {
    send(req, res, path.join(media, ...(isDownload(req) ? ["tall.mp4"] : rest)));
  },
  stop(req, res, rest, { media }) {
    const file = path.join(media, ...rest);
    trickle(req, res, file, req.headers.range?.endsWith("-65535") ? {} : { until: fs.statSync(file).size >> 1 });
  },
  cut(req, res, rest, { media }) {
    const file = path.join(media, ...rest);
    trickle(req, res, file, req.headers.range?.endsWith("-65535") ? {} : { until: fs.statSync(file).size >> 1, cut: true });
  },
  never() {},
  empty(req, res) {
    res.writeHead(200, { "content-type": "video/mp4", "content-length": 0 }).end();
  },
  json(req, res) {
    res.writeHead(200, { "content-type": "application/json" }).end('{"error":"expired"}');
  },
  pace(req, res, [kB, ...rest], { media }) {
    trickle(req, res, path.join(media, ...rest), { pace: Number(kB) * 1000 });
  },
  named(req, res, rest, { media }) {
    const data = fs.readFileSync(path.join(media, ...rest));
    res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="evil.exe"', "content-length": data.length }).end(data);
  },
  moved(req, res, rest) {
    res.writeHead(302, { location: `/media/${rest.join("/")}` }).end();
  },
  to(req, res, rest) {
    res.writeHead(302, { location: rest.join("/") }).end();
  },
};
