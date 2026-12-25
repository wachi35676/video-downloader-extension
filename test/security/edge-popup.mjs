// What does the toolbar popup ask for when it lists the videos of a hostile
// page? The addresses of the pictures, files and playlists in it are the page's.
//
//   node test/security/edge-popup.mjs [folder of the extension, default: extension]
//
// Two sites on this PC: localhost has the page, 127.0.0.1 is "another site" that
// the person is signed in to (a cookie that no other site's page can make Edge
// send). Edge calls both the person's own network, so what address.js says about
// that is not seen here (test/unit/save-address.test.mjs has it).

import http from "node:http";
import path from "node:path";
import { ROOT, start } from "../kit.mjs";
import { endAfter } from "./which.mjs";

const extension = path.resolve(process.argv[2] ?? path.join(ROOT, "extension"));
const DOT = Buffer.from("R0lGODlhAQABAPAAAP8AAAAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==", "base64"); // a red GIF
const asked = [];
const server = await new Promise((done) => {
  const s = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, "http://x");
    const { port } = s.address();
    asked.push({ path: pathname, host: req.headers.host.split(":")[0], cookie: req.headers.cookie ?? "", dest: req.headers["sec-fetch-dest"] ?? "" });
    if (pathname === "/sign-in") return res.writeHead(200, { "content-type": "text/html", "set-cookie": "session=secret; SameSite=Strict; Path=/" }).end("signed in");
    if (/picture/.test(pathname)) return res.writeHead(200, { "content-type": "image/gif" }).end(DOT);
    if (/\.mp4$/.test(pathname)) return res.writeHead(404).end();
    if (/\.m3u8$/.test(pathname)) return res.writeHead(200, { "content-type": "application/vnd.apple.mpegurl" }).end("#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST\n");
    const other = `http://127.0.0.1:${port}`;
    res.writeHead(200, { "content-type": "text/html" }).end(`<!DOCTYPE html><title>Clips</title><body>
      <video width="320" height="180" poster="${other}/other/picture" src="/a.mp4"></video>
      <video width="320" height="180" poster="/own/picture" src="/b.mp4"></video>
      <video width="320" height="180" src="${other}/other/film.mp4"></video>
      <video width="320" height="180" data-src="${other}/other/list.m3u8"></video>`);
  });
  s.listen(0, "127.0.0.1", () => done(s));
});
const { port } = server.address();

const t = await start("security-popup", { extension, fresh: true });
endAfter(4);
try {
  for (const host of ["localhost", "127.0.0.1"]) await t.page.goto(`http://${host}:${port}/sign-in`);
  await t.page.goto(`http://localhost:${port}/`);
  await t.page.waitForTimeout(1500);
  const before = asked.length;
  const opened = t.ctx.waitForEvent("page");
  await t.worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: "http://localhost/*" });
    await chrome.tabs.create({ url: chrome.runtime.getURL(`popup.html?tabId=${tab.id}`), active: false });
  });
  const popup = await opened;
  await popup.waitForSelector(".item", { timeout: 20_000 });
  await popup.waitForTimeout(4000);
  for (const { path, host, cookie, dest } of asked.slice(before)) if (host === "127.0.0.1" || /picture/.test(path)) console.log(`${host.padEnd(10)} ${path.padEnd(18)} for ${dest.padEnd(8)} ${cookie || "no cookie"}`);
  console.log("pictures shown:", await popup.$$eval(".thumb", (all) => all.map((d) => d.style.backgroundImage.slice(0, 40) || d.textContent || d.firstElementChild?.localName)));
} finally {
  await t.close();
  server.close();
}
