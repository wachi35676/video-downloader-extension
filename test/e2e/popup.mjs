// The toolbar popup's switches and "Copy details", with the real extension, and
// pictures of its states: .test/popup/shots.
//
//   node test/e2e/popup.mjs            VDL_LANG=ja: in Japanese (pictures only)

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { MEDIA, makeMedia } from "../bench/server.mjs";
import { start } from "../kit.mjs";

makeMedia();
const film = fs.readFileSync(path.join(MEDIA, "a.mp4"));
const SECRET = "a8f5f167f44f4964e6c998dee827110c";
// It lets the player have the film, and nobody else.
const server = http.createServer((q, s) => {
  const { pathname } = new URL(q.url, "http://x");
  if (pathname === "/film.mp4" || pathname === "/open.mp4") {
    if (pathname === "/film.mp4" && q.headers["sec-fetch-dest"] !== "video") return s.writeHead(403).end();
    const [, a = 0, b] = /bytes=(\d+)-(\d*)/.exec(q.headers.range ?? "") ?? [];
    const end = b ? +b : film.length - 1;
    s.writeHead(q.headers.range ? 206 : 200, { "content-type": "video/mp4", "accept-ranges": "bytes", "content-length": end - a + 1, ...(q.headers.range && { "content-range": `bytes ${a}-${end}/${film.length}` }) });
    return s.end(film.subarray(+a, end + 1));
  }
  const video = { "/refused": `/film.mp4?sig=${SECRET}`, "/good": "/open.mp4" }[pathname];
  s.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><meta charset="utf-8"><title>${video ? "Five minute bread, and everything that can go wrong with it on a Sunday" : "Only words"}</title><p>Text</p>${video ? `<video src="${video}" width="640" height="360" muted autoplay loop></video>` : ""}`);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}`;

const lang = process.env.VDL_LANG;
let failed = 0;
const check = (what, ok, ...detail) => {
  if (!ok) failed++;
  console.log(ok ? "  ok  " : "  FAIL", what, ...(ok ? [] : detail.map((d) => JSON.stringify(d))));
};
const options = lang ? { args: [`--lang=${lang}`] } : {};
let t = await start("popup", { fresh: true, ...options });

async function popup() {
  const opened = t.ctx.waitForEvent("page");
  await t.worker.evaluate(async (at) => {
    const [tab] = (await chrome.tabs.query({})).filter((x) => x.url === at);
    await chrome.tabs.create({ url: chrome.runtime.getURL(`popup.html?tabId=${tab.id}`), active: false });
  }, t.page.url());
  const p = await opened;
  p.on("pageerror", (e) => check("no exception in the popup", false, e.message));
  await p.waitForFunction(() => !document.querySelector("#videos [data-i18n='loading']"), null, { timeout: 30_000 });
  await t.wait(400);
  return p;
}
async function shots(p, name) {
  for (const colorScheme of ["light", "dark"]) {
    await p.emulateMedia({ colorScheme });
    await p.locator("body").screenshot({ path: path.join(t.shots, `${name}-${colorScheme}${lang ? `-${lang}` : ""}.png`) });
  }
}
const button = async (ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await t.wait(50)) if (await t.button()) return true;
  return false;
};
const goes = async (ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await t.wait(50)) if (!(await t.drawn())) return true;
  return false;
};
const flip = (p, id) => p.evaluate((id) => document.getElementById(id).click(), id);
const report = (p) => p.evaluate(() => (document.getElementById("report").hidden ? null : document.getElementById("report-text").textContent));

try {
  await t.open(`${url}/good`, 1500);
  let p = await popup();
  check("a page with a video: nothing to report", (await report(p)) === null);
  await shots(p, "video");
  await t.page.bringToFront();
  await t.point();
  check("the button is there", await button(3000));
  await flip(p, "on-site");
  check("off for this site: gone at once from the open page", await goes(1500));
  await shots(p, "site-off");
  await flip(p, "on-site");
  await t.point();
  check("on again", await button(3000));
  await flip(p, "on-everywhere");
  check("off everywhere", await goes(1500));
  await t.wait(200);
  await shots(p, "all-off");
  const kept = await t.worker.evaluate(() => chrome.storage.local.get("off"));
  check("only that is kept", JSON.stringify(kept) === '{"off":{"everywhere":true,"sites":[]}}', kept);
  await flip(p, "on-everywhere");
  await t.wait(200);
  await flip(p, "on-site");
  await p.close();

  await t.open(`${url}/nothing`, 800);
  p = await popup();
  check("no video: offers the details", /No video found\nPage: http:\/\/127\.0\.0\.1:\d+\/nothing\nPlayers: none/.test(await report(p)), await report(p));
  await shots(p, "nothing");
  await p.close();
  await t.close();

  t = await start("popup", options);
  await t.open(`${url}/refused`, 1500);
  await t.point();
  check("after a restart of the browser it is still off here", !(await button(1500)));
  p = await popup();
  check("… and the popup says so", await p.evaluate(() => !document.getElementById("on-site").checked && document.getElementById("on-everywhere").checked));
  await flip(p, "on-site");
  await t.page.bringToFront();
  const result = await t.save(null, { timeout: 60_000 });
  check("a save that the site refuses fails", !result.name, result);
  for (const end = Date.now() + 20_000; !(await report(p)) && Date.now() < end; ) await t.wait(200);
  const text = await report(p);
  check("the open popup offers the details", /Failed 20.*\nPage: http:\/\/127\.0\.0\.1:\d+\/refused\n/.test(text) && /Tried:\n  1\. \w+ 127\.0\.0\.1:\d+: refused/.test(text) && /Edge \d+\.\d/.test(text), text);
  check("… without the key in the address", !text?.includes(SECRET) && !text?.includes("film.mp4"));
  console.log(text?.replace(/^/gm, "       | "));
  // Not into the clipboard of whoever uses this PC.
  await p.evaluate(() => (navigator.clipboard.writeText = async (text) => void (window.copied = text)));
  await p.click("#copy");
  check("a click copies it", (await p.evaluate(() => window.copied)) === text);
  await shots(p, "failed");
  await p.click("summary");
  await shots(p, "failed-open");
  await t.page.goto(`${url}/good`);
  check("stays on this PC", Array.isArray((await t.worker.evaluate(() => chrome.storage.local.get("failures"))).failures));
} finally {
  await t.close();
  server.close();
}
console.log(failed ? `${failed} failed` : "all good");
process.exit(failed ? 1 : 0);
