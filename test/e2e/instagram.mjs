// Saves real videos from Instagram and Threads the way a person does, signed
// out, and checks every file.
//
//   node test/e2e/instagram.mjs [part…]
//
// Parts: feed reel post carousel story embed threads (all of them when none is
// named; "feed" may be given several times). Instagram is strict with visitors:
// a part costs one to three page loads, and the run stops at a login page.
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
const parts = process.argv.slice(2).length ? process.argv.slice(2) : ["feed", "reel", "post", "carousel", "story", "embed", "threads"];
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

async function open(url) {
  await t.open(url, 1000);
  if (/\/accounts\/login|\/challenge/.test(t.page.url())) throw new Error(`login page instead of ${url}: stopping`);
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
  return download && { started: new Date(download.startTime) - asked, took: new Date(download.endTime) - new Date(download.startTime) };
}

/**
 * Point, click, wait for the file.
 * @param {string} name for the table
 * @param {object} video from t.videos()
 * @param {{ id: string, sound: boolean }} expected
 */
async function save(name, video, expected) {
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

  // Hold the picture still and keep it, to compare with the file later.
  const shown = await video.frame.evaluate(async (size) => {
    const box = (e) => (({ x, y, width, height }) => ({ x, y, width, height }))(e.getBoundingClientRect());
    const player = [...document.querySelectorAll("video")].find((e) => Math.abs(box(e).width - size.width) < 2 && Math.abs(e.duration - size.duration) < 0.1 && box(e).y < innerHeight && box(e).y + box(e).height > 0);
    player.pause();
    await new Promise((r) => setTimeout(r, 300));
    const dialogs = [...document.querySelectorAll('div[role="dialog"]')].filter((e) => !e.contains(player)).map(box);
    return { time: player.currentTime, seconds: player.duration, dialogs };
  }, { width: video.width, duration: video.duration });
  const box = { x: video.x, y: video.y, width: video.width, height: video.height };
  const playSign = { x: box.x + box.width / 2 - 45, y: box.y + box.height / 2 - 45, width: 90, height: 90 }; // the site's, on a paused player
  const picture = {
    shot: await t.shot(name.replace(/\W+/g, "-")),
    time: shown.time,
    box,
    skip: [button, playSign, ...shown.dialogs].map(({ x, y, width, height }) => ({ x: x - 4, y: y - 4, width: width + 8, height: height + 8 })),
    window: await page.evaluate(() => [innerWidth, innerHeight]),
  };

  const before = new Set(t.files());
  await page.mouse.move(button.x + button.width / 2, button.y + button.height / 2, { steps: 4 });
  const clicked = Date.now();
  await page.mouse.down();
  await page.mouse.up();
  let state = null;
  let file = null;
  while (Date.now() - clicked < 180_000) {
    await t.wait(50);
    state = (await t.button())?.state ?? state;
    if (state !== "idle" && state !== "preparing") row.handed ??= Date.now() - clicked;
    file = t.files().find((f) => !before.has(f));
    if ((file && state !== "preparing" && state !== "downloading") || state === "failed") break;
  }
  const download = await latestDownload();
  if (download) row.started = new Date(download.startTime) - clicked;
  row.direct = !!download && !download.url.startsWith("blob:");
  const answer = (await video.frame.evaluate(() => window.__answers)).at(-1);
  row.answer = answer?.source && { ...answer.source, options: answer.source.options.map(({ kind, width, height }) => ({ kind, width, height })) };
  row.siteError = answer?.error;
  if (!file) return row.problems.push(`no file (${state})`);

  row.file = probe(path.join(t.downloads, file));
  row.seconds = shown.seconds;
  row.picture = picture;
  row.path = path.join(t.downloads, file);
  if (!expected.id || expected.sound === undefined) row.problems.push("the page does not say what is right");
  if (row.answer?.id.split(":")[1] !== expected.id) row.problems.push(`wrong video: ${row.answer?.id}, not ${expected.id}`);
  if (Math.abs(row.file.seconds - shown.seconds) > 0.35) row.problems.push(`length ${row.file.seconds}, player ${shown.seconds}`);
  if (!row.file.video?.startsWith("h264")) row.problems.push(`picture: ${row.file.video}`);
  if (expected.sound !== false && row.file.audio !== "aac") row.problems.push(`sound: ${row.file.audio}`);
  if (expected.sound === false && (row.file.audio || !row.answer?.silent)) row.problems.push("should be known as silent");
  console.log(`${name}: ${row.file.name} (${row.file.seconds} s)`, row.problems.join("; "));
}

// --- The parts ------------------------------------------------------------------------

const PARTS = {
  /** Down three, back up one, then to the fourth: signed out, a sign-up box without an X ends it there. */
  async feed() {
    await open(`${WWW}/reels/`);
    const arrow = (which) => t.page.locator(`[aria-label="Navigate to ${which} Reel"]`).first();
    const round = results.filter((r) => r.name.startsWith("feed")).length;
    let video = null;
    for (const [i, move] of [null, "next", "next", "previous", "next", "next"].entries()) {
      const was = codeIn(t.page.url());
      if (move) await arrow(move).click({ timeout: 20_000 });
      if (move && !(await until(() => codeIn(t.page.url()) !== was))) throw new Error("the feed does not move on");
      video = await middle(video?.duration);
      if (!video) throw new Error("no reel in the feed");
      if (i === 4) continue; // the third again, only passing by
      await save(`feed ${round + i + 1}${move === "previous" ? " (back up)" : ""}`, video, await byCode(codeIn(t.page.url())));
    }
  },

  async reel() {
    for (const code of ["DhTZOV0RKxB", "DhVXif0gKQu", "Chunk8-jurw"]) {
      await open(`${WWW}/reel/${code}/`);
      await save(`reel ${code}`, await middle(), await byCode(code));
    }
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

  /** A profile, from one video to the next. */
  async threads() {
    await open("https://www.threads.com/@natgeo");
    const done = [];
    const next = () =>
      t.page.evaluate((done) => {
        for (const video of document.querySelectorAll("video")) {
          const code = video.closest("[data-pressable-container]")?.querySelector('a[href*="/post/"]')?.href.match(/\/post\/([\w-]+)/)?.[1];
          const { top, height } = video.getBoundingClientRect();
          if (code && height > 100 && !done.includes(code)) return { code, away: top + height / 2 - innerHeight / 2 };
        }
        return null;
      }, done);
    await t.page.mouse.move(680, 500);
    const end = Date.now() + 120_000;
    while (done.length < 3 && Date.now() < end) {
      const video = await next();
      if (!video || Math.abs(video.away) > 60) {
        await t.page.mouse.wheel(0, video ? video.away : 700);
        await t.wait(700);
        continue;
      }
      done.push(video.code);
      const player = await middle();
      if (!player) throw new Error(`${video.code} does not play`);
      await save(`threads ${done.length}`, player, await byCode(video.code));
      await t.page.mouse.move(680, 500);
    }
    if (done.length < 3) throw new Error(`only ${done.length} videos found on the profile`);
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
    } catch (e) {
      console.log(`${part}: ${e.message.split("\n")[0]}`);
      results.push({ name: part, problems: [e.message.split("\n")[0]] });
      await t.shot(`${part}-problem`).catch(() => {});
      if (/login page/.test(e.message)) break;
    }
  }
  controls.push(await control());
  if (t.logs.length) console.log(t.logs.join("\n"));
} finally {
  await t.close();
}

for (const row of results.filter((r) => r.picture)) {
  const [width, height] = row.file.video.split(" ")[1].split("x").map(Number);
  row.likeness = await likeness(row.picture, { path: row.path, width, height, seconds: row.file.seconds });
  if (!(row.likeness > 0.85)) row.problems.push(row.likeness === null ? "too little of the player could be seen" : "another picture than on the screen");
}
fs.writeFileSync(path.join(t.shots, `../results-${Date.now()}.json`), JSON.stringify(results, null, 1));

const cell = (value, width) => String(value ?? "").padEnd(width);
console.log(`\n${cell("", 22)}${cell("result", 8)}${cell("player s", 10)}${cell("file s", 8)}${cell("MB", 7)}${cell("codecs", 24)}${cell("handed ms", 11)}${cell("started ms", 12)}${cell("likeness", 10)}name`);
for (const r of results) {
  console.log(
    cell(r.name, 22) + cell(r.problems.length ? "FAIL" : "ok", 8) + cell(r.seconds?.toFixed(2), 10) + cell(r.file?.seconds, 8) + cell(r.file?.mb, 7) +
      cell(r.file && `${r.file.video} ${r.file.audio ?? "(silent)"}`, 24) + cell(r.handed, 11) + cell(r.started, 12) + cell(r.likeness?.toFixed(3), 10) + (r.file?.name ?? r.problems.join("; "))
  );
  if (r.file && r.problems.length) console.log(`${" ".repeat(22)}${r.problems.join("; ")}`);
}
console.log(`\nThe browser's own time for a file from this PC: ${controls.map((c) => c && `started after ${c.started} ms, 1 MB in ${c.took} ms`).join("; ")}`);
const good = results.filter((r) => !r.problems.length).length;
console.log(`\n${good} of ${results.length} right, with ${loads} page loads`);
process.exitCode = good === results.length ? 0 : 1;
