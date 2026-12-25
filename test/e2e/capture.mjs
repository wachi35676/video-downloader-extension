// Records the videos of the bench's capture pages in the installed Edge, the
// way a person would: click, accept the offer, wait. Then compares every frame
// of the file, its data and its time, with the film the page played.
//
//   node test/e2e/capture.mjs [--calm] [--extension=folder] [page…]
//
//   --calm: as it plays, nothing jumps; hlsjs:long: the page with another film

import fs from "node:fs";
import path from "node:path";
import { serveCapture, whole } from "../bench/capture.mjs";
import { probe, ROOT, start } from "../kit.mjs";
import { packets, pictures } from "../unit/capture-media.mjs";

const PAGES = {
  tokens: { film: "film" },
  scrambled: { film: "film" },
  adaptive: { film: "film" },
  mixed: { film: "film", mixed: true },
  stubborn: { film: "film", mixed: true },
  evicts: { film: "film" },
  sequence: { film: "film" },
  transport: { film: "film", mixed: true },
  hlsjs: { film: "film", mixed: true },
  dashjs: { film: "film", mixed: true },
  uneven: { film: "uneven" },
  short: { film: "short" },
  resume: { film: "film" },
  shadow: { film: "film" },
  advert: { film: "film", ready: 40 },
  worker: { film: "film" },
  two: { film: "other", nth: 1 },
  swap: { film: "other", nth: 1, then: 0 }, // it is the first one after the page was loaded again
  renew: { film: "film" },
  frame: { film: "film", inFrame: true },
  embed: { film: "film", inFrame: true },
  click: { film: "film", play: true, loud: true },
  webm: { film: "webm", play: true, codecs: ["vp9", "opus"] },
  protected: { offer: false },
  "turns-protected": { error: /DRM|protect/i },
  changes: { error: /rec_otherVideo/ },
  stop: { page: "tokens", film: "middle", stop: true },
  // Only when asked for by name:
  long: { film: "long", timeout: 900_000, only: true },
  shaka: { film: "film", mixed: true, only: true }, // see test/bench/capture.mjs for where these two come from
  videojs: { film: "film", mixed: true, only: true },
};

const args = process.argv.slice(2);
const calm = args.includes("--calm");
const named = args.filter((a) => !a.startsWith("--"));
const names = named.length ? named : Object.keys(PAGES).filter((name) => !PAGES[name].only);

/** What is wrong with the file; empty: nothing. */
function compare(file, { film, mixed, codecs = ["h264", "aac"] }) {
  const wrong = [];
  const is = probe(file);
  if (is.error) return [is.error];
  if (!is.video?.startsWith(codecs[0]) || is.audio !== codecs[1]) wrong.push(`${is.video} ${is.audio}`);
  const original = (track, type) => packets(whole(film, track), type);
  const check = (what, got, wanted) => {
    const [first] = wanted;
    const off = wanted.findIndex(([at, hash], i) => !got[i] || (hash && got[i][1] !== hash) || Math.abs(got[i][0] - got[0][0] - (at - first[0])) > 2);
    if (off >= 0 || got.length !== wanted.length) wrong.push(`${what}: ${got.length} of ${wanted.length} frames, the first that differs is ${off}: ${got[off]} instead of ${wanted[off]}`);
  };
  const [picture, sound] = [packets(file, "video"), packets(file, "audio")];
  const best = original("v0", "video");
  // In a film of several qualities the frames are compared as they are shown.
  const shown = (frames) => frames.map(([at]) => [at, null]).sort((a, b) => a[0] - b[0]);
  if (mixed) check("picture", shown(picture), shown(best));
  else check("picture", picture, best);
  if (mixed) {
    const { frames, complaints } = pictures(file);
    const all = ["v0", "v1", "v2"].map((track) => pictures(whole(film, track)).frames.map(String));
    const odd = frames.findIndex((frame, i) => !all.some((track) => track[i] === String(frame)));
    if (complaints || odd >= 0) wrong.push(`picture ${odd} is none of the film's; ${complaints.slice(0, 200)}`);
  }
  check("sound", sound, original("a0", "audio"));
  const apart = (list) => list[1][0] - list[0][0];
  const lag = Math.min(...picture.map(([at]) => at)) - sound[0][0] - (Math.min(...best.map(([at]) => at)) - original("a0", "audio")[0][0]);
  if (Math.abs(lag) > 25) wrong.push(`picture and sound are ${lag} ms apart (${apart(sound)})`);
  return wrong;
}

const site = await serveCapture();
let extension = path.resolve(args.find((a) => a.startsWith("--extension="))?.slice(12) ?? path.join(ROOT, "extension"));
if (calm) {
  // The button always asks for the quick way: a copy that does not.
  const copy = path.join(ROOT, ".test", "capture-calm");
  fs.rmSync(copy, { recursive: true, force: true });
  fs.cpSync(extension, copy, { recursive: true });
  extension = copy;
  const file = path.join(extension, "dist/button.js");
  const text = fs.readFileSync(file, "utf8");
  if (!text.includes("quick:!0")) throw new Error("the button does not ask for the quick way any more");
  fs.writeFileSync(file, text.replaceAll("quick:!0", "quick:!1"));
}
const t = await start("p-capture", { extension, args: ["--autoplay-policy=document-user-activation-required"] });
const errors = [];
t.page.on("pageerror", (e) => errors.push(String(e)));
t.page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

const press = async (nth) => {
  const videos = (await t.videos()).sort((a, b) => a.y - b.y);
  await t.point(videos[nth]);
  const b = await t.button();
  if (!b || b.covered) throw new Error(b ? "the button is covered" : "no button");
  await t.page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
};
const state = async () => (await t.button())?.state;
/** What the offscreen document had to say since the last call (devLog), and whether it has been recording. */
const story = () =>
  t.worker.evaluate(() => {
    if (!globalThis.heard) {
      globalThis.heard = [];
      chrome.runtime.onMessage.addListener((m) => {
        if (m?.type === "dev-log") heard.push(m.text);
        if (m?.type === "stream-failed") heard.push(`failed: ${JSON.stringify(m.error)}`);
        if (m?.recording) heard.push("recording");
      });
    }
    return heard.splice(0);
  });
const until = async (test, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await t.wait(100)) {
    const value = await test();
    if (value) return value;
  }
  return null;
};
const player = (nth) =>
  t.videos().then(async (videos) => {
    const v = videos.sort((a, b) => a.y - b.y)[nth];
    return v && { duration: v.duration, time: v.time, ...(await v.frame.evaluate(() => ({ native: /native code/.test(SourceBuffer.prototype.appendBuffer), own: Object.hasOwn(document.querySelector("video") ?? {}, "muted"), muted: document.querySelector("video")?.muted }))) };
  });

/** Is the video silent, really and as far as its page can see? */
const sound = () =>
  t.page.evaluate(() => {
    const video = document.querySelector("video");
    return { real: Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "muted").get.call(video), page: video.muted, paused: video.paused };
  });

let bad = 0;
try {
  for (const [name, other] of names.map((n) => n.split(":"))) {
    const page = { ...PAGES[name], ...(other && { film: other, timeout: 900_000 }) };
    const file = page.page ?? name; // capture-<file>.html
    const film = other ?? (page.page && page.film);
    const { nth = 0, then = nth } = page;
    const say = (ok, text) => {
      if (!ok) bad++;
      console.log(`${ok ? "ok  " : "FAIL"} ${name.padEnd(16)} ${text}`);
    };
    try {
      errors.length = 0;
      await story();
      const from = site.hits.length;
      await t.open(`${site.url}/pages/capture-${file}.html${film ? `?film=${film}` : ""}`, 800);
      const play = async () => page.play && name === "click" && (await t.page.mouse.click(360, 220));
      await play();
      const ready = await until(async () => ((p) => p?.duration > 0 && p.time > 1 && (!page.ready || Math.abs(p.duration - page.ready) < 0.5))(await player(nth)), 30_000);
      if (!ready) throw new Error("the page itself does not play");
      const field = page.inFrame && t.page.locator("input");
      if (field) await field.fill("typed by a person");
      const loads = () => site.hits.slice(from).filter((h) => h.path === `/pages/capture-${page.inFrame ? "tokens" : file}.html`).length;
      await press(nth);
      if (!(await until(async () => (await state()) === "failed", 60_000))) throw new Error(`no failure to begin with, but ${await state()}`);
      const before = await player(nth);
      const seen = Date.now();
      const had = new Set(t.files());
      await story(); // of the first click
      const told = [];
      await press(nth);
      const clicked = Date.now();
      let touched = false;
      let quiet = null; // is a loud video silent now, and does the page still think it is not?
      if (page.offer === false) {
        await t.wait(5000);
        say(loads() === 1 && (await state()) === "failed", `nothing to record: loaded ${loads()} time(s), then ${await state()}`);
        continue;
      }
      if (!(await until(() => loads() > 1, 30_000))) throw new Error("the page was not loaded again");
      if (page.stop) {
        // They have had enough.
        const begun = await until(async () => told.push(...(await story())) && told.some((line) => line.includes("found")) && (await state()) === "recording", 60_000);
        await t.wait(1500);
        const half = await player(then);
        await press(then);
        const over = await until(async () => (await state()) === "cancelled", 15_000);
        await t.wait(1500);
        const left = await player(then);
        const files = await t.worker.evaluate(async () => Array.fromAsync((await navigator.storage.getDirectory()).keys()));
        const fine = begun && over && !half.native && left.native && !left.own && left.muted && (await sound()).paused && Math.abs(left.time - before.time) < 1.5 && !files.length && t.files().every((f) => had.has(f));
        say(fine, `given up at ${half.time.toFixed(1)} s: ${JSON.stringify({ begun, over, half, left, files })}`);
        continue;
      }
      const saved = await until(async () => {
        const now = await state();
        if (page.loud && now === "recording" && !quiet?.real) quiet = await sound();
        // It waits for somebody to press play. (Also where that does not help: then the page is asked for its other codecs.)
        if (page.play && !touched && Date.now() - clicked > 9000) {
          touched = true;
          await t.page.mouse.click(360, 220);
        }
        await t.page.mouse.move(300 + (Date.now() % 7), 240 + then * 360);
        // A failure before the video was found: the button in the new page knows nothing of it.
        told.push(...(await story()));
        return told.some((line) => line.startsWith("failed")) ? "failed" : t.files().find((f) => !had.has(f));
      }, page.timeout ?? 120_000);
      const took = ((Date.now() - clicked) / 1000).toFixed(1);
      if (page.error) {
        const why = told.findLast((line) => line.startsWith("failed")) ?? told.join(" | ");
        say(saved === "failed" && page.error.test(why), `${saved} after ${took} s: ${why.slice(0, 160)}`);
        continue;
      }
      if (!saved || saved === "failed") throw new Error(`${saved ?? "nothing"} after ${took} s\n${told.map((line) => `       ${line.slice(0, 600)}`).join("\n")}`);
      await t.wait(700);
      const wrong = compare(path.join(t.downloads, saved), page);
      const after = await player(then);
      if (loads() !== (name === "webm" ? 3 : 2)) wrong.push(`the page was loaded ${loads()} times`);
      if (field && (await field.inputValue()) !== "typed by a person") wrong.push("the page around the frame was loaded again, too");
      if (!told.includes("recording")) wrong.push("nothing was recorded");
      if (page.loud) {
        const now = await sound();
        if (!calm && !(quiet?.real && !quiet.page)) wrong.push(`while it was recorded: ${JSON.stringify(quiet)}`);
        if (now.real || now.page || !now.paused) wrong.push(`the sound was not given back: ${JSON.stringify(now)}`);
      }
      if (!after.native || after.own) wrong.push("the recorder is still there");
      // It went on until the click.
      if (!calm && !(after.time > before.time - 0.5 && after.time < before.time + (clicked - seen) / 1000 + 0.5)) wrong.push(`the video is at ${after.time.toFixed(1)} s, it was at ${before.time.toFixed(1)} s ${clicked - seen} ms before the click`);
      const { seconds, mb, video, audio } = probe(path.join(t.downloads, saved));
      say(!wrong.length, `${took} s for ${seconds} s, ${mb} MB, ${video}, ${audio}${wrong.length ? ` — ${wrong.join("; ")}` : ""}${errors.length ? ` (page errors: ${errors.slice(0, 2).join(" | ").slice(0, 200)})` : ""}`);
    } catch (e) {
      say(false, String(e.message ?? e));
      await t.shot(`capture-${name}`).catch(() => {});
    }
  }
  if (t.logs.length) console.log(t.logs.slice(-20).join("\n"));
} finally {
  await t.close();
  await site.close();
}
process.exitCode = bad ? 1 : 0;
