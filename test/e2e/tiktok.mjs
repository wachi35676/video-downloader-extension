// Saves videos from TikTok through the button, and checks that each file is
// the video that was playing under the pointer.
//
//   node test/e2e/tiktok.mjs [feed single explore viewer photo embed stay busy renamed unknown reload quiet]
//
// EXTENSION=<folder> tests another build than this checkout's.
//
// This runs on a stand-in for TikTok (test/fixtures/tiktok/replica): same
// structure, same moving players, same rules on the file servers, and every
// file says itself what it is. Nothing leaves this PC.

import path from "node:path";
import { probe, ROOT, start } from "../kit.mjs";
import { noteIn, serveTikTok } from "../fixtures/tiktok/replica/server.mjs";
import { filesOf } from "../../src/page/tiktok/source.js";

const only = process.argv.slice(2);
const site = await serveTikTok();
const t = await start("tiktok-replica-browser", { fresh: true, args: site.args, extension: path.resolve(process.env.EXTENSION ?? path.join(ROOT, "extension")) });
const byId = Object.fromEntries(Object.entries(site.posts).map(([name, post]) => [post.id, { name, ...post }]));
let good = 0;
const bad = [];
let saved = new Set(); // the posts saved since the page was opened
const open = async (address) => {
  await t.open(address, 1500);
  saved = new Set();
};

const check = (where, ok, text) => {
  if (ok) good++;
  else bad.push(`${where}: ${text}`);
  console.log(`${ok ? "ok  " : "FAIL"} ${where.padEnd(10)} ${text}`);
};

/** Whose file is in the player that is under this point? null: none yet, or still the one of the post before. */
async function playingAt(x, y) {
  for (const frame of t.page.frames()) {
    const at = frame === t.page.mainFrame() ? { x: 0, y: 0 } : await (await frame.frameElement()).boundingBox();
    const id = await frame.evaluate(([x, y]) => {
      const video = [...document.querySelectorAll("video")].find((v) => { const r = v.getBoundingClientRect(); return x > r.left && x < r.right && y > r.top && y < r.bottom; });
      const id = video && window.playing(video);
      const post = video?.closest("[data-post]")?.dataset.post;
      return !post || post === id ? id : null;
    }, [x - at.x, y - at.y]);
    if (id) return id;
  }
  return null;
}

let pointer = { x: 0, y: 0 };
const moveTo = (x, y) => ((pointer = { x, y }), t.page.mouse.move(x, y, { steps: 4 }));

async function until(what, test, ms = 15_000) {
  for (const end = Date.now() + ms; Date.now() < end; await t.wait(50)) if (await test()) return true;
  throw new Error(`waited in vain: ${what}`);
}

/** Which post is in this file? Its note says so; one that was packed anew has lost that, but every clip has its own length and size. */
function postIn(name) {
  const file = path.join(t.downloads, name);
  const note = noteIn(file);
  if (note) return note;
  const { seconds, video } = probe(file);
  const fits = ({ video: v }) => Math.abs(v.duration + 0.4 - seconds) < 0.3 && video.endsWith(` ${v.width}x${v.height}`);
  return { id: Object.values(byId).find(fits)?.id, packedAnew: true };
}

/** Clicks where the pointer is, without moving it first, if the button has come to it (it sits elsewhere on a picture of another shape). */
async function clickHere() {
  const b = await t.button();
  const { x, y } = pointer;
  if (b && !(x > b.x && x < b.x + b.width && y > b.y && y < b.y + b.height)) await moveTo(b.x + b.width / 2, b.y + b.height / 2);
  const before = new Set(t.files());
  const from = Date.now();
  await t.page.mouse.down();
  await t.page.mouse.up();
  let file;
  let state;
  while (Date.now() - from < 20_000) {
    await t.wait(200);
    state = (await t.button())?.state;
    file = t.files().find((f) => !before.has(f));
    if ((file && !["preparing", "downloading"].includes(state)) || state === "failed") break;
  }
  await t.wait(300);
  return { took: +((Date.now() - from) / 1000).toFixed(1), state, file: file ? probe(path.join(t.downloads, file)) : null };
}

/** Saves what is at the middle of the window (or at `at`) and looks at the file. */
async function save(where, { at = [680, 400], stay = false } = {}) {
  await until("a playing video", async () => (await playingAt(...at)) !== null);
  const id = await playingAt(...at);
  const post = byId[id];
  const video = (await t.videos()).find((v) => at[0] > v.x && at[0] < v.x + v.width && at[1] > v.y && at[1] < v.y + v.height);
  if (!stay) await t.point(video);
  const offered = (await t.button())?.state;
  if (offered !== "idle" && !saved.has(id)) check(where, false, `${post.name}: never saved, and the button already says "${offered}"`);
  saved.add(id);
  const from = site.hits.length;
  const result = stay ? await clickHere() : await t.save(video, { timeout: 30_000 });
  const b = await t.button();
  if (b && !stay) pointer = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  const note = result.file && postIn(result.file.name);
  const want = filesOf(post.video)[0];
  const right = note?.id === id && note.width === want.width && note.bitrate === want.bitrate && /264/.test(note.codec) && !note.watermark;
  const whole = result.file && Math.abs(result.file.seconds - post.video.duration) < 1 && /^h264/.test(result.file.video) && result.file.audio === "aac";
  const asked = site.hits.slice(from).filter((hit) => hit.dest === "empty" && hit.host === "www");
  check(where, right && whole && result.state === "done" && !asked.length, `${post.name}: ${result.error ?? result.state} ${result.took ?? ""} s, ${result.file ? `${result.file.name} | ${result.file.seconds} s ${result.file.video} ${result.file.audio}` : "no file"}${right ? "" : ` | wanted ${id}, got ${JSON.stringify(note)}`}${asked.length ? ` | extra requests: ${asked.map((h) => h.path)}` : ""}`);
  return result;
}

const wheel = async (delta) => {
  await t.page.mouse.move(680, 400);
  await t.page.mouse.wheel(0, delta);
  await t.wait(900);
};

const tests = {
  async feed() {
    await open("https://www.tiktok.com/foryou");
    for (const post of Object.values(site.posts)) {
      if (post.video.playAddr) await save("feed");
      if (post !== Object.values(site.posts).at(-1)) await wheel(800);
    }
  },

  async single() {
    await open("https://www.tiktok.com/@scout2015/video/6718335390845095173");
    // Here the picture is on a canvas, and the <video> is there but transparent.
    await until("the upscaler", () => t.page.evaluate(() => getComputedStyle(document.querySelector("video")).opacity === "0" && !!document.querySelector("tt-vod-sr-wrap canvas")));
    await save("single");
  },

  async explore() {
    await open("https://www.tiktok.com/explore");
    for (const n of [0, 7, 3]) {
      const card = await t.page.locator(".card").nth(n).boundingBox();
      const at = [card.x + card.width / 2, card.y + Math.min(card.height, 800 - card.y) / 2];
      await t.page.mouse.move(...at);
      await save("explore", { at });
    }
  },

  async viewer() {
    await open("https://www.tiktok.com/explore");
    await t.page.locator(".card").nth(2).click();
    for (const step of [0, 1, 1, 1, -1, 1, 1, 1]) {
      if (step) await wheel(step * 100);
      await save("viewer");
    }
  },

  async photo() {
    await open("https://www.tiktok.com/foryou");
    const n = Object.keys(site.posts).indexOf("photo");
    for (let i = 0; i < n; i++) await wheel(800);
    await t.page.mouse.move(650, 380);
    await t.page.mouse.move(680, 400, { steps: 5 });
    await t.wait(600);
    const button = await t.button();
    check("photo", !button, button ? `a button over photos, at ${Math.round(button.x)},${Math.round(button.y)}` : "no button over photos");
  },

  // TikTok's players on another site's page.
  async embed() {
    for (const [player, name] of [["embed/v2", "single"], ["player/v1", "feed"], ["player/v1", "h264Last"]]) {
      await open(`https://blog.example/${player}/${site.posts[name].id}`);
      const frame = await t.page.locator("iframe").boundingBox();
      const at = [frame.x + frame.width / 2, frame.y + frame.height / 2];
      await t.page.mouse.click(...at); // plays only then
      await save("embed", { at });
    }
  },

  // Several in a row, with the pointer left on the button: wheel, click, wheel, click.
  async stay() {
    await open("https://www.tiktok.com/foryou");
    await save("stay");
    for (let i = 0; i < 4; i++) {
      const before = await playingAt(680, 400);
      await t.page.mouse.wheel(0, 800);
      await t.wait(900);
      if ((await playingAt(680, 400)) === before) {
        if (!i) check("stay", false, "the wheel does not reach the feed when the pointer is on the button (going on with the arrow key)");
        await t.page.keyboard.press("ArrowDown");
        await t.wait(900);
      }
      await save("stay", { stay: true });
    }
  },

  // The first post is still being saved when its <video> comes back with
  // another one: the third, and then the fifth, which is as long as the first.
  async busy() {
    for (const steps of [2, 4]) {
      await open("https://www.tiktok.com/foryou");
      const [first] = Object.values(site.posts);
      site.slow.set(first.id, 12_000 + 1000 * steps);
      const before = new Set(t.files());
      await t.save(null, { timeout: 1500 });
      for (let i = 0; i < steps; i++) await wheel(800);
      await until("a playing video", async () => (await playingAt(680, 400)) !== null);
      const now = byId[await playingAt(680, 400)];
      await t.point();
      const offered = (await t.button())?.state;
      check("busy", offered === "idle", `over ${now.name}, while the first is on its way, the button says "${offered}"`);
      await t.save(null, { timeout: 1500 });
      const has = (post) => t.files().some((name) => !before.has(name) && postIn(name).id === post.id);
      const saved = await until("", () => has(now)).catch(() => false);
      const early = !has(first);
      site.slow.clear();
      const both = await until("", () => has(first), 30_000).catch(() => false);
      check("busy", saved && both, `${now.name}: ${saved ? "saved" : "NOT SAVED, the click was lost"}${early ? " while the first was still on its way" : ""}; the first: ${both ? "saved" : "not saved"}`);
    }
  },

  // TikTok has renamed its elements, as it may one day.
  async renamed() {
    await open("https://www.tiktok.com/foryou?renamed");
    for (const post of Object.values(site.posts).slice(0, 7)) {
      if (post.video.playAddr) await save("renamed");
      await wheel(800);
    }
  },

  // The script cannot tell at all: no file would be right, a neighbour's is not.
  async unknown() {
    await open("https://www.tiktok.com/foryou?hidden");
    for (const post of Object.values(site.posts).slice(0, 10)) {
      if (post.video.playAddr) {
        await until("a playing video", async () => (await playingAt(680, 400)) === post.id);
        const { file, state } = await t.save(null, { timeout: 30_000 });
        const got = file && postIn(file.name).id;
        check("unknown", !file || got === post.id, `${byId[post.id].name}: ${state}, ${file ? `saved ${byId[got]?.name ?? "?"} (${file.seconds} s ${file.video})` : "no file"}`);
      }
      await wheel(800);
    }
  },

  // The page's own world keeps the site script when the extension is loaded
  // anew; only the button itself has to come back, by itself (extension/fresh.js).
  async reload() {
    await open("https://www.tiktok.com/foryou");
    await save("reload");
    const back = t.ctx.waitForEvent("serviceworker", { timeout: 20_000 });
    await t.worker.evaluate(() => chrome.runtime.reload()).catch(() => {});
    t.worker = await back;
    const isThere = () =>
      t.worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ url: "https://www.tiktok.com/*" });
        const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => !!globalThis.videoButton });
        return result;
      });
    await until("the button of the extension loaded anew", isThere, 30_000);
    await wheel(800);
    await save("reload");
  },

  // Nothing the page can notice: the same requests with a pointer going over
  // players and scrolling as without the extension, and nothing in its console.
  async quiet() {
    const said = [];
    const listen = (m) => said.push(m.text());
    t.page.on("console", listen);
    const from = site.hits.length;
    await open("https://www.tiktok.com/foryou");
    for (let i = 0; i < 4; i++) {
      await t.point();
      await wheel(800);
    }
    t.page.off("console", listen);
    const odd = site.hits.slice(from).filter((h) => h.host === "www" && !/^\/(foryou|page\.js|favicon\.ico|api\/recommend\/item_list\/)$/.test(h.path));
    check("quiet", !odd.length && !said.length, `${site.hits.length - from} requests, ${odd.length} of them not the page's own; ${said.length} lines in the console ${said.slice(0, 2)}`);
  },
};

try {
  for (const [name, run] of Object.entries(tests)) {
    if (only.length && !only.includes(name)) continue;
    await run().catch(async (e) => check(name, false, `${e.message.split("\n")[0]} (${await t.shot(`fail-${name}`).catch(() => "no picture")})`));
  }
} finally {
  await t.close();
  await site.close();
}
for (const line of t.logs.slice(0, 20)) console.log(line);
console.log(`\n${good} right, ${bad.length} wrong`);
process.exit(bad.length ? 1 : 0);
