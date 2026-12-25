// Saves real videos from Instagram and Threads the way a person does, signed
// out, and checks every file.
//
//   node test/e2e/instagram.mjs [part…]
//
// Parts: feed post carousel story embed reel threads (all of them when none is
// named; "feed" may be given several times). Instagram is strict with visitors:
// a part costs one to three page loads, and the run stops at a login page.
// For the whole proof, 14 page loads and 31 saves:
//   node test/e2e/instagram.mjs feed feed feed feed post carousel story embed reel threads
//
// Which video is the right one never comes from the extension: it is the code
// in the address, or the post's data in the page's own HTML. The file has to be
// as long as the player says, has to have sound unless the original has none,
// and its picture has to be the one that was on the screen when it was clicked.

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { probe, start } from "../kit.mjs";
import { likeness } from "./instagram-picture.mjs";

const WWW = "https://www.instagram.com";
const parts = process.argv.slice(2).length ? process.argv.slice(2) : ["feed", "post", "carousel", "story", "embed", "reel", "threads"];
const results = [];
const controls = [];
let loads = 0; // of the site's pages
let t;
let worker;

// --- What the site says ---------------------------------------------------------

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
/** A post's code is its number, written in base 64. */
const numberOf = (code) => String([...code].reduce((n, c) => n * 64n + BigInt(ALPHABET.indexOf(c)), 0n));
const codeIn = (url) => url.match(/\/(?:reels?|p|post)\/([\w-]+)/)?.[1] ?? null;

// The videos the server sent this page, in its HTML and in later replies: id -> { id, seconds, sound }
const sent = new Map();

function learn(json) {
  if (!json || typeof json !== "object") return;
  if (json.video_versions?.length) sent.set(String(json.pk), { id: String(json.pk), seconds: Number(json.video_dash_manifest?.match(/mediaPresentationDuration="PT([\d.]+)S"/)?.[1]), sound: json.has_audio });
  Object.values(json).forEach(learn);
}

function listen(page) {
  page.on("response", async (res) => {
    if (res.request().resourceType() === "document" && /\/\/www\.(instagram|threads)\./.test(res.url())) loads++;
    if (!["xhr", "fetch"].includes(res.request().resourceType()) || !/\/(graphql|api)\//.test(res.url())) return;
    const text = await res.text().catch(() => "");
    for (const line of text.includes("video_versions") ? text.split("\n") : []) {
      try {
        learn(JSON.parse(line));
      } catch {}
    }
  });
}

async function videosSent() {
  const texts = await t.page.evaluate(() => [...document.querySelectorAll('script[type="application/json"]')].map((s) => s.textContent).filter((s) => s.includes("video_versions")));
  for (const text of texts) learn(JSON.parse(text));
  return [...sent.values()];
}
const byCode = async (code) => (await videosSent()).find((v) => v.id === numberOf(code)) ?? { id: numberOf(code) };
/** The only one of this length. For slides and stories: the address does not name those. */
async function theOnly({ duration }) {
  const same = (await videosSent()).filter((v) => Math.abs(v.seconds - duration) < 0.2);
  return same.length === 1 ? same[0] : {};
}

// --- Moving around ----------------------------------------------------------------

// Generous, because this may run on a very busy PC: waiting for something ends
// when it is there, and only a failure takes this long.
async function until(test, ms = 60_000) {
  for (const end = Date.now() + ms; Date.now() < end; await t.wait(250)) {
    const value = await test();
    if (value) return value;
  }
  return null;
}

class LoginPage extends Error {}

/** The site has had enough of this visitor. Nothing else is to be loaded then. */
function checkAddress() {
  if (/(instagram|threads)\.(com|net)\/(accounts\/login|login|challenge|accounts\/suspended)/.test(t.page.url())) throw new LoginPage(`login page: ${t.page.url()}`);
}

async function open(url) {
  checkAddress();
  await t.open(url, 1000);
  checkAddress();
}

/** The popup for visitors, closed with its own X. The one without an X stays. */
async function closePopup() {
  const x = t.page.locator('div[role="dialog"] svg[aria-label="Close"]').first();
  if (await x.count()) await x.click({ timeout: 4000 }).then(() => t.wait(700), () => {});
}

/** The player over the middle of the window, once it plays and has stopped moving. `not`: a length it must not have. */
async function middle(not) {
  let last = null;
  return until(async () => {
    checkAddress();
    await closePopup();
    const [width, height] = await t.page.evaluate(() => [innerWidth, innerHeight]);
    const over = (v) => v.y < height / 2 && v.y + v.height > height / 2 && v.x < width / 2 && v.x + v.width > width / 4;
    const now = (await t.videos()).find((v) => over(v) && v.duration > 0 && v.time > 0 && v.duration !== not) ?? null;
    const still = now && last && now.x === last.x && now.y === last.y && now.duration === last.duration;
    last = now;
    return still ? now : null;
  });
}

// --- One save ----------------------------------------------------------------------

const latestDownload = async () => (await worker.evaluate(() => chrome.downloads.search({ orderBy: ["-startTime"], limit: 1 })))[0];

/** How long this browser takes at the moment to start a download that has nothing to do with the site. */
async function control() {
  const server = http.createServer((_, res) => res.setHeader("content-type", "video/mp4").end(Buffer.alloc(1e6)));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const asked = Date.now();
  await worker.evaluate((url) => chrome.downloads.download({ url, filename: "control.mp4" }), `http://127.0.0.1:${server.address().port}/`);
  const download = await until(async () => ((d) => (d?.state === "complete" && d.url.startsWith("http://127.0.0.1") ? d : null))(await latestDownload()));
  server.close();
  return download && { at: new Date().toTimeString().slice(0, 8), started: new Date(download.startTime) - asked, took: new Date(download.endTime) - new Date(download.startTime) };
}

/** From now on the server refuses this page's whole files: their signature is wrong. */
const spoilFiles = () =>
  t.page.evaluate(() => {
    const dispatch = window.dispatchEvent;
    window.dispatchEvent = function (event) {
      if (event.type !== "vdl:answer") return dispatch.call(this, event);
      const answer = JSON.parse(event.detail);
      for (const option of answer.source?.options ?? []) if (option.kind === "file") option.url = option.url.replace(/\boh=[^&]+/, "oh=00_wrong");
      return dispatch.call(this, new CustomEvent(event.type, { detail: JSON.stringify(answer) }));
    };
  });

/**
 * Point, click, wait for the file.
 * @param {string} name for the table
 * @param {object} video from t.videos()
 * @param {{ id: string, sound: boolean }} expected
 * @param {boolean} joined the separate picture and sound are to be used, not the whole file
 */
async function save(name, video, expected, joined = false) {
  const row = { name, page: t.page.url(), expected, problems: [] };
  results.push(row);
  const { page } = t;
  await video.frame.evaluate(() => {
    if (window.__answers) return;
    window.__answers = [];
    addEventListener("vdl:answer", (e) => window.__answers.push(JSON.parse(e.detail)), true);
  });
  await t.point(video);
  const button = await until(() => t.button(), 10_000);
  if (!button) return row.problems.push("no button");
  if (button.covered) return row.problems.push("something covers the button");

  // Hold the picture still and keep it, to compare with the file later. What
  // hides a part of it is left out: the button, the site's play sign, and
  // anything one cannot see through, such as a sign-up box.
  const box = { x: video.x, y: video.y, width: video.width, height: video.height };
  const shown = await video.frame.evaluate(async (size) => {
    const box = (e) => (({ x, y, width, height }) => ({ x, y, width, height }))(e.getBoundingClientRect());
    const player = [...document.querySelectorAll("video")].find((e) => Math.abs(box(e).width - size.width) < 2 && Math.abs(e.duration - size.duration) < 0.1 && box(e).y < innerHeight && box(e).y + box(e).height > 0);
    player.pause();
    await new Promise((r) => setTimeout(r, 300));
    const p = box(player);
    const N = 16;
    const hidden = [];
    for (let i = 0; i < N * N; i++) {
      const [x, y, width, height] = [(i % N) * (p.width / N), Math.floor(i / N) * (p.height / N), p.width / N, p.height / N]; // from the player's corner
      const there = document.elementsFromPoint(p.x + x + width / 2, p.y + y + height / 2);
      const above = there.slice(0, Math.max(0, there.findIndex((e) => e.contains(player))));
      if (above.some((e) => getComputedStyle(e).backgroundColor.startsWith("rgb("))) hidden.push({ x, y, width, height }); // "rgba(": see-through
    }
    return { time: player.currentTime, seconds: player.duration, hidden };
  }, { width: video.width, duration: video.duration });
  const shot = await t.shot(`${String(results.length).padStart(2, "0")} ${name}`.replace(/\W+/g, "-"));
  const playSign = { x: box.x + box.width / 2 - 45, y: box.y + box.height / 2 - 45, width: 90, height: 90 };
  const skip = [
    ...[button, playSign].map(({ x, y, width, height }) => ({ x: x - 4, y: y - 4, width: width + 8, height: height + 8 })),
    // With a margin: only the middle of each cell was looked at.
    ...shown.hidden.map(({ x, y, width, height }) => ({ x: box.x + x - width / 2, y: box.y + y - height / 2, width: width * 2, height: height * 2 })),
  ];
  const picture = { shot, time: shown.time, box, skip, window: await page.evaluate(() => [innerWidth, innerHeight]) };

  const before = new Set(t.files());
  await page.mouse.move(button.x + button.width / 2, button.y + button.height / 2, { steps: 4 });
  const clicked = Date.now();
  await page.mouse.down();
  await page.mouse.up();
  let state = null;
  let file = null;
  // Not t.button(): that takes its time to see whether the button is covered.
  const now = () => video.frame.evaluate(() => document.querySelector("[data-video-button]")?.dataset.state).catch(() => null);
  while (Date.now() - clicked < 180_000) {
    await t.wait(20);
    state = (await now()) ?? state;
    if (state !== "idle" && state !== "preparing") row.handed ??= Date.now() - clicked;
    file = t.files().find((f) => !before.has(f));
    if ((file && state !== "preparing" && state !== "downloading") || state === "failed") break;
  }
  const download = await latestDownload();
  if (download) row.started = new Date(download.startTime) - clicked;
  row.joined = download?.url.startsWith("blob:");
  const answer = (await video.frame.evaluate(() => window.__answers)).at(-1);
  row.answer = answer?.source && { ...answer.source, options: answer.source.options.map(({ kind, width, height }) => ({ kind, width, height })) };
  row.siteError = answer?.error;
  if (!file) return row.problems.push(`no file (${state})`);

  row.file = probe(path.join(t.downloads, file));
  row.seconds = shown.seconds;
  row.picture = picture;
  row.hidden = shown.hidden.length / 256; // the part of the player that could not be seen
  row.path = path.join(t.downloads, file);
  if (!joined && !(row.started <= 1500)) row.problems.push(`started after ${row.started} ms (a file from this PC right after it: ${(await control())?.started} ms)`);
  if (!expected.id || expected.sound === undefined) row.problems.push("the page does not say what is right");
  if (row.answer?.id.split(":")[1] !== expected.id) row.problems.push(`wrong video: ${row.answer?.id}, not ${expected.id}`);
  if (Math.abs(row.file.seconds - shown.seconds) > 0.35) row.problems.push(`length ${row.file.seconds}, player ${shown.seconds}`);
  if (row.joined !== joined) row.problems.push(row.joined ? "joined from separate picture and sound" : "the whole file, though it was to be refused");
  if (!row.file.video?.startsWith("h264")) row.problems.push(`picture: ${row.file.video}`);
  if (expected.sound !== false && row.file.audio !== "aac") row.problems.push(`sound: ${row.file.audio}`);
  if (expected.sound === false && (row.file.audio || !row.answer?.silent)) row.problems.push("should be known as silent");
  console.log(`${name}: ${row.file.name} (${row.file.seconds} s)`, row.problems.join("; "));
}

// --- The parts ------------------------------------------------------------------------

let rounds = 0; // loads of the feed

const PARTS = {
  /** Three reels down and one back up. With the fourth reel comes a sign-up box without an X: that is where visitors stop. */
  async feed() {
    await open(`${WWW}/reels/`);
    const arrow = (which) => t.page.locator(`[aria-label="Navigate to ${which} Reel"]`).first();
    const round = ++rounds;
    let video = null;
    for (const [name, move] of [["first"], ["second", "next"], ["third", "next"], ["back up", "previous"]]) {
      const was = codeIn(t.page.url());
      if (move) await arrow(move).click({ timeout: 20_000 });
      if (move && !(await until(() => codeIn(t.page.url()) !== was))) throw new Error("the feed does not move on");
      video = await middle(video?.duration);
      if (!video) throw new Error("no reel in the feed");
      await save(`feed ${round}: ${name}`, video, await byCode(codeIn(t.page.url())));
    }
  },

  async reel() {
    for (const code of ["DhTZOV0RKxB", "Chunk8-jurw", "DhVXif0gKQu"]) {
      await open(`${WWW}/reel/${code}/`);
      await save(`reel ${code}`, await middle(), await byCode(code));
    }
    await spoilFiles();
    await save("reel DhVXif0gKQu, joined", await middle(), await byCode("DhVXif0gKQu"), true);
  },

  async post() {
    const code = "DhVXif0gKQu";
    await open(`${WWW}/p/${code}/`);
    await save(`post ${code}`, await middle(), await byCode(code));
  },

  /** Three videos, none of them with sound. */
  async carousel() {
    await open(`${WWW}/p/BQ0eAlwhDrw/`);
    let video = null;
    for (let i = 1; i <= 3; i++) {
      if (i > 1) await t.page.locator('button[aria-label="Next"]').first().click({ timeout: 20_000 });
      video = await middle(video?.duration);
      if (!video) throw new Error(`no slide ${i}`);
      await save(`carousel ${i}`, video, await theOnly(video)); // 4.0, 31.7 and 6.5 s
    }
  },

  /** A highlight opens signed out; a story has the same viewer. */
  async story() {
    await open(`${WWW}/stories/highlights/18194432452421322/`);
    let video = null;
    for (let i = 1; i <= 3; i++) {
      if (i > 1) await t.page.locator('svg[aria-label="Next"]').first().click({ timeout: 20_000 });
      video = await middle(video?.duration);
      if (!video) throw new Error(`no item ${i}`);
      await save(`highlight ${i}`, video, await theOnly(video)); // 59.7, 60.0 and 55.1 s
    }
  },

  /** As other sites show a post: in a frame. */
  async embed() {
    const server = http.createServer((_, res) => res.setHeader("content-type", "text/html").end(`<!doctype html><title>A blog</title><h1>A blog</h1><iframe src="${WWW}/reel/DhVXif0gKQu/embed/" width="420" height="760"></iframe>`));
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    try {
      await t.open(`http://127.0.0.1:${server.address().port}/`, 3000);
      const poster = await until(async () => (await t.videos())[0]);
      if (poster) await t.page.mouse.click(poster.x + poster.width / 2, poster.y + poster.height / 2); // it loads nothing before
      const video = await until(async () => (await t.videos()).find((v) => v.time > 0));
      if (!video) throw new Error("the embed does not play");
      await save("embed DhVXif0gKQu", video, { id: numberOf("DhVXif0gKQu"), sound: true });
    } finally {
      server.close();
    }
  },

  /**
   * Single threads: on a profile a sign-up box without an X stops visitors
   * before the first video. Here it lies over a part of the player, so a button
   * that hides behind dialogs is right to give "no button".
   */
  async threads() {
    for (const code of ["DhOTjWTnTAc", "DhIgUwBjbMr", "DhRMj9SnQXY"]) {
      await open(`https://www.threads.com/@natgeo/post/${code}`);
      // It may stand still for visitors, and then shows its cover, which need not be in the file.
      await until(() =>
        t.page.evaluate(() => {
          const player = document.querySelector("video");
          if (player?.duration > 0 && player.paused) player.play().catch(() => {});
          return player?.currentTime > 0;
        })
      );
      await save(`threads ${code}`, await middle(), await byCode(code));
    }
  },
};

// --- Run --------------------------------------------------------------------------------------

// On a busy PC the browser itself may not be up in time.
for (let tries = 1; !t; tries++) {
  t = await start("instagram").catch((e) => {
    if (tries === 4) throw e;
    console.log("the browser did not start: once more");
  });
}
try {
  worker = t.worker ?? (await t.ctx.waitForEvent("serviceworker", { timeout: 120_000 }));
  controls.push(await control());
  listen(t.page);
  for (const part of parts) {
    sent.clear();
    try {
      await PARTS[part]();
      checkAddress();
    } catch (e) {
      const text = e.message.split("\n")[0];
      results.push({ name: part, problems: [text] });
      console.log(`${part}: ${text}`);
      await t.shot(`problem-${part}`).catch(() => {});
      const players = () => [...document.querySelectorAll("video")].map((v) => [v.paused ? "paused" : "playing", v.readyState, v.duration, v.currentTime, JSON.stringify(v.getBoundingClientRect())].join(" "));
      console.log(t.page.url(), await t.page.evaluate(players).catch(() => []));
      if (e instanceof LoginPage) break;
    }
    controls.push(await control());
  }
  if (t.logs.length) console.log(t.logs.join("\n"));
} finally {
  await t.close();
}

for (const row of results) if (!row.file && !row.problems.length) row.problems.push("not finished");
for (const row of results.filter((r) => r.picture)) {
  const [width, height] = row.file.video.split(" ")[1].split("x").map(Number);
  row.likeness = await likeness(row.picture, { path: row.path, width, height, seconds: row.file.seconds });
  if (!(row.likeness > 0.85)) row.problems.push(row.likeness === null ? "too little of the player could be seen" : "another picture than on the screen");
}
fs.writeFileSync(path.join(t.shots, `../results-${Date.now()}.json`), JSON.stringify(results, null, 1));

const cell = (value, width) => String(value ?? "").padEnd(width);
console.log(`\n${cell("", 27)}${cell("result", 8)}${cell("player s", 10)}${cell("file s", 8)}${cell("MB", 7)}${cell("codecs", 24)}${cell("handed ms", 11)}${cell("started ms", 12)}${cell("likeness", 10)}name`);
for (const r of results) {
  console.log(
    cell(r.name, 27) + cell(r.problems.length ? "FAIL" : "ok", 8) + cell(r.seconds?.toFixed(2), 10) + cell(r.file?.seconds, 8) + cell(r.file?.mb, 7) +
      cell(r.file && `${r.file.video} ${r.file.audio ?? "(silent)"}`, 24) + cell(r.handed, 11) + cell(r.started, 12) + cell(r.likeness?.toFixed(3), 10) + (r.hidden ? `(${Math.round(r.hidden * 100)} % of the player was hidden) ` : "") + (r.file?.name ?? r.problems.join("; "))
  );
  if (r.file && r.problems.length) console.log(`${" ".repeat(27)}${r.problems.join("; ")}`);
}
console.log(`\nMeanwhile the browser took this long to start a file from this PC (and to save its 1 MB), in ms: ${controls.map((c) => c && `${c.at} ${c.started} (${c.took})`).join(", ")}`);
const good = results.filter((r) => !r.problems.length).length;
console.log(`\n${good} of ${results.length} right, with ${loads} page loads`);
process.exitCode = good === results.length ? 0 : 1;
