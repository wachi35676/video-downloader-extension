// After an update the button's old script hands a click over to the new one, with
// events on the window (src/button/main.js, HERE and CLICKED). A page hears them
// too. Can it hand over a click that never was on the button?
//
//   node test/security/edge-handover.mjs [folder of the extension, default: extension]
//
// The page has a frame of its own, which it listens to from the start; the
// server sends what belongs into it only after the person has clicked somewhere
// on the page. The button's script then arrives in a frame that a page script
// has been waiting in, a moment after a real click.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { ROOT, start } from "../kit.mjs";
import { endAfter } from "./which.mjs";

const extension = path.resolve(process.argv[2] ?? path.join(ROOT, "extension"));
const work = path.join(ROOT, ".test", "handover");
fs.mkdirSync(work, { recursive: true });
const clip = path.join(work, "clip.mp4");
if (!fs.existsSync(clip)) execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=s=320x180:d=2", "-pix_fmt", "yuv420p", "-movflags", "+faststart", clip]);
const film = fs.readFileSync(clip);

const PAGE = `<!DOCTYPE html><title>Clips</title><body style="font: 20px sans-serif">
<p>Click anywhere.</p>
<iframe src="/frame" width="340" height="200"></iframe>
<script>
  window.heard = [];
  const frame = document.querySelector("iframe");
  const inside = frame.contentWindow;
  inside.addEventListener("vdl:here", () => {
    const active = inside.navigator.userActivation.isActive;
    const video = frame.contentDocument.createElement("video");
    video.src = "/clip.mp4";
    video.style = "position: fixed; left: 0; top: 0; width: 320px; height: 180px";
    frame.contentDocument.documentElement.append(video);
    heard.push("the button's script arrived, a click is " + (active ? "fresh" : "not fresh") + " in this frame");
    inside.dispatchEvent(new CustomEvent("vdl:clicked", { detail: "100 90" }));
  });
  addEventListener("click", () => fetch("/release"));
</script>`;

let release = () => {};
const server = await new Promise((done) => {
  const s = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, "http://x");
    if (pathname === "/clip.mp4") return res.writeHead(200, { "content-type": "video/mp4", "content-length": film.length }).end(film);
    res.setHeader("content-type", "text/html");
    if (pathname === "/release") return release(), res.end("ok");
    if (pathname === "/frame") return void (release = () => res.end("<!DOCTYPE html><title>frame</title><body>"));
    res.end(PAGE);
  });
  s.listen(0, "127.0.0.1", () => done(s));
});

const t = await start("security-handover", { extension, fresh: true });
endAfter(4);
try {
  for (const clicks of [0, 1]) {
    await t.page.goto(`http://localhost:${server.address().port}/`, { waitUntil: "commit" });
    await t.page.waitForTimeout(1500);
    if (clicks) await t.page.mouse.click(600, 400); // on the empty page, far from the frame
    else release();
    await t.page.waitForTimeout(8000);
    console.log(clicks ? "after a click on the empty page:" : "without any click:", JSON.stringify(await t.page.evaluate(() => heard)), "| files saved:", JSON.stringify(t.files()));
  }
} finally {
  await t.close();
  server.close();
}
