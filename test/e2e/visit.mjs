// One visit to one site, the way a person does it: say no to the cookie notice,
// start the film, sit through the adverts, point at the video, press the
// button, look at the file.
//
//   node test/e2e/visit.mjs <name> [--file sites.json] [--out dir] [--keep]
//
// Writes everything needed to say later why something went wrong to
// <out>/<name>/ (result.json, screenshots, the manifests), so that nobody has
// to load the page again for that. sites.mjs runs this for the whole list.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ROOT, start } from "../kit.mjs";
import { ffmpeg, findPicture, look } from "./film.mjs";
import * as inPage from "./in-page.mjs";

process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = "1"; // or screenshots wait for fonts that never come

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** A page may never answer: its value, or `otherwise` after an error or `ms`. */
const soon = (promise, ms, otherwise = null) => Promise.race([Promise.resolve(promise).catch(() => otherwise), wait(ms).then(() => otherwise)]);
const short = (url, n = 300) => (url?.length > n ? `${url.slice(0, n)}…` : url);
const near = (a, b) => typeof a === "number" && typeof b === "number" && Math.abs(a - b) <= Math.max(2, b * 0.03);
const meet = (...boxes) => {
  const x = Math.max(...boxes.map((b) => b.x));
  const y = Math.max(...boxes.map((b) => b.y));
  return { x, y, width: Math.min(...boxes.map((b) => b.x + b.width)) - x, height: Math.min(...boxes.map((b) => b.y + b.height)) - y };
};
const area = (b) => Math.max(0, b.width) * Math.max(0, b.height);
/** How busy the computer has been since `then`, in percent: saves are slow on a busy one. */
const cpu = () => os.cpus().reduce((sum, { times }) => ({ idle: sum.idle + times.idle, all: sum.all + times.user + times.nice + times.sys + times.irq + times.idle }), { idle: 0, all: 0 });
const busySince = (then) => ((now) => Math.round(100 * (1 - (now.idle - then.idle) / Math.max(1, now.all - then.all))))(cpu());
const move = (b, by) => ({ ...b, x: b.x + by.x, y: b.y + by.y });

// --- Looking at the page -------------------------------------------------------

/** Where a frame's own (0, 0) is in the window. */
async function origin(page, frame) {
  if (frame === page.mainFrame()) return { x: 0, y: 0 };
  return soon(
    frame.frameElement().then(async (e) => {
      const [box, inset] = await Promise.all([e.boundingBox(), e.evaluate((f) => ({ x: f.clientLeft + parseFloat(getComputedStyle(f).paddingLeft), y: f.clientTop + parseFloat(getComputedStyle(f).paddingTop) }))]);
      return box && { x: box.x + inset.x, y: box.y + inset.y, width: box.width, height: box.height };
    }),
    5000
  );
}

/** One of the functions of in-page.mjs in every frame at once; null for a frame that does not answer. */
const inEveryFrame = (page, what, ms = 5000) => Promise.all(page.frames().map((frame) => soon(frame.evaluate(what), ms)));

const windowOf = (page) => soon(page.evaluate(() => ({ x: 0, y: 0, width: innerWidth, height: innerHeight })), 3000, { x: 0, y: 0, width: 1340, height: 800 });

/**
 * Every <video> of one frame (or one of them: `only`, a handle), in window
 * coordinates: rect all of it, visible the part its page leaves uncut, inView
 * the part of that inside the window.
 */
async function videosIn(page, frame, only) {
  const list = await soon(frame.evaluate(inPage.videosHere, only), 6000);
  if (!list?.length) return [];
  const [at, window] = await Promise.all([origin(page, frame), windowOf(page)]);
  if (!at) return [];
  return list.map((v) => {
    const visible = at.width ? meet(move(v.visible, at), at) : v.visible;
    return { ...v, frame, rect: move(v.rect, at), visible, inView: meet(visible, window) };
  });
}

const videos = async (page) => (await Promise.all(page.frames().map((frame) => videosIn(page, frame)))).flat();

/** The video this visit is about: the one of the expected length, else the biggest. */
function choose(all, site) {
  let list = all.filter((v) => v.shown && v.rect.width >= 60 && v.rect.height >= 40);
  if (site.frame) list = list.filter((v) => new RegExp(site.frame, "i").test(v.frame.url()));
  if (site.nth != null) return list[site.nth] ?? null;
  const right = list.filter((v) => near(v.duration, site.seconds));
  return (right.length ? right : list).sort((a, b) => area(b.visible) - area(a.visible))[0] ?? null;
}

/** An advert playing on top of the film, as its own <video>. */
const advertOver = (film, all) =>
  all.find((v) => v !== film && v.shown && !v.paused && !v.ended && typeof v.duration === "number" && v.duration < 130 && !near(v.duration, film.duration) && area(meet(v.visible, film.visible)) > 0.5 * area(film.visible));

async function pressAny(page, selector) {
  for (const frame of page.frames()) {
    const e = frame.locator(selector).filter({ visible: true }).first();
    if (!(await soon(e.count(), 1500, 0))) continue;
    await soon(e.scrollIntoViewIfNeeded({ timeout: 2000 }), 2500);
    if (await soon(e.click({ timeout: 4000 }).then(() => true), 5000, false)) return true;
    const b = await soon(e.boundingBox(), 1500);
    if (b) {
      await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
      return true;
    }
  }
  return false;
}

const PLAYER_FRAME = /player|embed|video|dailymotion|vimeo|jwp|brightcove|kaltura|wistia|vidyard|cloudflarestream|mediadelivery|mux\.com|twitch|rumble|streamable|loom/i;

/** Starts a film that waits for a click. Returns what was pressed. */
async function press(page, site, film, round) {
  const own = [site.start ?? []].flat();
  if (own[round]) return (await pressAny(page, own[round])) ? own[round] : null;
  if (own.length && round < own.length + 1) return null;
  let best = null;
  const frames = page.frames();
  const signs = await Promise.all(frames.map((frame) => soon(frame.evaluate(inPage.playSign), 5000)));
  for (const [i, sign] of signs.entries()) {
    if (!sign) continue;
    const at = await origin(page, frames[i]);
    if (at && (!best || sign.score > best.score)) best = { ...sign, ...move(sign, at) };
  }
  if (best) {
    const height = await soon(page.evaluate(() => innerHeight), 1500, 800);
    if (best.y > height - 40) {
      await page.mouse.wheel(0, best.y - height / 2);
      await wait(900);
      return "(scrolled to the play sign)";
    }
    await page.mouse.move(best.x - 9, best.y - 6);
    await page.mouse.click(best.x, best.y);
    return best.name || "play sign";
  }
  if (film && area(film.inView) > 5000) {
    await page.mouse.click(film.inView.x + film.inView.width / 2, film.inView.y + film.inView.height / 2);
    return "the video itself";
  }
  for (const frame of page.frames()) {
    if (frame === page.mainFrame() || !PLAYER_FRAME.test(frame.url())) continue;
    const at = await origin(page, frame);
    if (!at?.width || at.width < 250 || at.height < 140 || at.y > 700) continue;
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    return `the middle of ${new URL(frame.url()).host}`;
  }
  return null;
}

// --- Waiting for the film ----------------------------------------------------------

/** Until the right video plays (or stands ready), or time is up. */
async function waitForFilm(page, site, r, onVideos) {
  const since = Date.now();
  const limit = (site.wait ?? 75) * 1000;
  const secs = () => +((Date.now() - since) / 1000).toFixed(1);
  let presses = 0;
  let nextPress = 4;
  let scrolls = 0;
  let stood = 0;
  let film = null;
  let before = null;
  for (let round = 0; Date.now() - since < limit; round++) {
    if (round < 12 || round % 5 === 0) {
      const said = (await inEveryFrame(page, inPage.declineCookies)).filter(Boolean);
      if (said.length) {
        r.steps.push(`${secs()} s: cookies: "${said.join('", "')}"`);
        await wait(800);
      }
    }
    if (site.close && (await soon(pressAny(page, site.close), 6000, false))) r.steps.push(`${secs()} s: closed ${site.close}`);
    const skipped = (await inEveryFrame(page, inPage.skipAdvert)).filter(Boolean);
    if (skipped.length) r.steps.push(`${secs()} s: advert: "${skipped[0]}"`);
    const all = await videos(page);
    onVideos(all, secs());
    film = choose(all, site);
    const advert = film && advertOver(film, all);
    const right = film && (site.seconds ? near(film.duration, site.seconds) : film.duration != null);
    const running = film && !film.paused && before?.n === film.n && before.frame === film.frame && film.time > before.time;
    if (right && !advert) {
      if (running || film.duration === "live") return film;
      stood++;
      // Right video, standing still: fine once pressing play has been tried.
      if (stood > 3 && presses >= 1) return film;
    } else stood = 0;
    before = film;

    const inView = film && area(film.inView) > 0.3 * area(film.rect);
    if (film && !inView && film.rect.width > 100) {
      const e = await soon(film.frame.evaluateHandle(inPage.videosHere, film.n), 2000);
      if (film.frame !== page.mainFrame()) await soon(film.frame.frameElement().then((f) => f.scrollIntoViewIfNeeded({ timeout: 2000 })), 2500);
      await soon(e?.asElement()?.evaluate((v) => v.scrollIntoView({ block: "center" })), 2000);
    } else if (!advert && secs() > nextPress && presses < 4 && !running && !(film && !film.paused && film.time > 0)) {
      const name = await press(page, site, film, presses);
      presses++;
      nextPress = secs() + 5;
      if (name) r.steps.push(`${secs()} s: pressed ${name}`);
      else if (!film && scrolls < 8) {
        scrolls++;
        presses--;
        nextPress = secs() + 1;
        await page.mouse.move(600, 400);
        await page.mouse.wheel(0, 600);
        if (scrolls === 1) r.steps.push(`${secs()} s: nothing in view, scrolling`);
      }
    }
    await wait(1000);
  }
  r.steps.push(`${secs()} s: gave up waiting`);
  return film;
}

// --- Pictures of the page ------------------------------------------------------------

/** A screenshot, and which part of the film's picture it holds away from the controls. */
async function shoot(page, film, handle, file) {
  const state = () => soon(handle.evaluate((v) => ({ time: v.currentTime, width: v.videoWidth, height: v.videoHeight, ready: v.readyState })), 5000);
  const a = await state();
  const ok = await soon(page.screenshot({ path: file, type: "jpeg", quality: 82, scale: "css", timeout: 15_000 }).then(() => true), 16_000, false);
  const b = await state();
  if (!ok || !a?.width || !b || a.ready < 2) return null;
  const { rect } = film;
  const scale = (film.fit === "cover" ? Math.max : Math.min)(rect.width / a.width, rect.height / a.height);
  const whole = film.fit === "fill" ? rect : { width: a.width * scale, height: a.height * scale, x: rect.x + (rect.width - a.width * scale) / 2, y: rect.y + (rect.height - a.height * scale) / 2 };
  const seen = meet(whole, film.inView);
  if (seen.width < 60 || seen.height < 40) return null;
  const clip = { x: seen.x + seen.width * 0.08, y: seen.y + seen.height * 0.14, width: seen.width * 0.84, height: seen.height * 0.62 };
  return { page: file, clip, from: Math.min(a.time, b.time), to: Math.max(a.time, b.time), part: { x: (clip.x - whole.x) / whole.width, y: (clip.y - whole.y) / whole.height, width: clip.width / whole.width, height: clip.height / whole.height } };
}

/** Is the picture on the screenshot in the file, at the player's time? */
async function compare(shot, film, pair) {
  const file = path.join(path.dirname(pair), "seen.png");
  const { x, y, width, height } = shot.clip;
  await ffmpeg(["-v", "error", "-y", "-i", shot.page, "-vf", `crop=${[width, height, x, y].map(Math.floor).join(":")}`, "-frames:v", "1", file]);
  return findPicture({ ...shot, file }, film, pair);
}

// --- What the page loads ---------------------------------------------------------------

const MEDIA_TYPE = /mpegurl|dash\+xml|mp2t|^video\/|^audio\//i;
const MEDIA_URL = /\.(m3u8|mpd|mp4|m4s|m4v|m4a|webm|mov|ts|aac|cmfv|cmfa|f4m|ism)(\?|#|$)/i;
const MANIFEST = /mpegurl|dash\+xml/i;

function watchNetwork(ctx, dir) {
  const seen = [];
  const replies = []; // JSON that names media files
  let kept = 0;
  let read = 0;
  ctx.on("response", async (res) => {
    const url = res.url();
    if (!/^https?:/.test(url)) return;
    const headers = res.headers();
    const type = headers["content-type"] ?? "";
    const req = res.request();
    let frame = "";
    try {
      frame = req.frame().url();
    } catch {}
    const status = res.status();
    if (/json/i.test(type) && status === 200 && read < 80 && ["fetch", "xhr"].includes(req.resourceType())) {
      read++;
      const text = (await soon(res.text(), 8000)) ?? "";
      const found = [...new Set([...text.replaceAll("\\/", "/").matchAll(/https?:\/\/[^\s"'<>\\]+?\.(?:m3u8|mpd|mp4|webm)\b[^\s"'<>\\]*/gi)].map((m) => short(m[0], 200)))];
      if (found.length) replies.push({ url: short(url), frame: short(frame, 120), found: found.slice(0, 6), count: found.length });
      return;
    }
    if (!MEDIA_TYPE.test(type) && !MEDIA_URL.test(url)) return;
    const size = Number(headers["content-range"]?.split("/")[1]) || Number(headers["content-length"]) || null;
    const entry = { at: Date.now(), status, type, url: short(url, 500), size, range: req.headers().range, frame: short(frame, 160), by: req.resourceType() };
    seen.push(entry);
    if ((MANIFEST.test(type) || /\.(m3u8|mpd)(\?|#|$)/i.test(url)) && kept < 8 && (status === 200 || status === 206)) {
      const n = kept++;
      const text = await soon(res.text(), 8000);
      if (text) fs.writeFileSync(path.join(dir, `manifest-${n}.txt`), `# ${url}\n# ${type}\n${text.slice(0, 200_000)}`);
      if (text) entry.kept = `manifest-${n}.txt`;
    }
  });
  return {
    replies,
    /** Manifests one by one, pieces counted per folder. */
    summary() {
      const rows = new Map();
      for (const e of seen) {
        const plain = e.url.replace(/[?#].*/, "");
        const manifest = MANIFEST.test(e.type) || /\.(m3u8|mpd)$/i.test(plain);
        const piece = !manifest && /\.(ts|m4s|aac|cmfv|cmfa)$/i.test(plain);
        const key = piece ? `${plain.replace(/[^/]*$/, "")}*${plain.match(/\.\w+$/)?.[0]}` : plain;
        const row = rows.get(key);
        if (row) row.times++;
        else rows.set(key, { what: manifest ? "manifest" : piece ? "pieces" : "file", status: e.status, type: e.type, url: piece ? key : e.url, size: e.size, ranged: !!e.range, frame: e.frame, by: e.by, kept: e.kept, times: 1 });
      }
      return [...rows.values()].sort((a, b) => (a.what === "manifest" ? 0 : 1) - (b.what === "manifest" ? 0 : 1)).slice(0, 60);
    },
  };
}

// --- The visit -----------------------------------------------------------------------------

const plain = (v) => v && { ...v, frame: short(v.frame.url(), 200), src: short(v.src, 400), poster: short(v.poster, 200) };

export async function visit(site, { out, keep = false, profile = `sites-${process.pid}` }) {
  const dir = path.join(out, site.name);
  fs.mkdirSync(dir, { recursive: true });
  // The evidence of the visit before this one stays, in before/.
  const old = fs.readdirSync(dir).filter((f) => !/^(loads\.json|history\.jsonl|before)$/.test(f));
  if (old.length) {
    fs.rmSync(path.join(dir, "before"), { recursive: true, force: true });
    fs.mkdirSync(path.join(dir, "before"));
    for (const f of old) fs.renameSync(path.join(dir, f), path.join(dir, "before", f));
  }
  const r = { name: site.name, url: site.url, date: new Date().toISOString(), steps: [] };
  const t = await start(profile, { fresh: true, args: ["--deny-permission-prompts"], extension: process.env.VDL_EXTENSION || path.join(ROOT, "extension") });
  console.log("started"); // sites.mjs counts the time from here
  const began = Date.now();
  const { page, ctx } = t;
  const net = watchNetwork(ctx, dir);
  const said = []; // errors in the page's console
  const opened = [];
  const saved = [];
  let shot = null;
  let clickedAt = Infinity;
  page.on("console", (m) => m.type() === "error" && said.push({ at: Date.now(), text: `${m.text().slice(0, 200)} (${short(m.location()?.url, 80)})` }));
  page.on("pageerror", (e) => said.push({ at: Date.now(), text: `uncaught: ${String(e?.message ?? e).slice(0, 200)}` }));
  page.on("dialog", (d) => d.dismiss().catch(() => {}));
  // Edge's own list of downloads opens as a page too; that one is as it should be.
  ctx.on("page", (p) => /^edge:/.test(p.url()) || opened.push({ at: Date.now(), page: p }));
  const dog = setTimeout(() => {
    r.problem ??= "the visit took too long";
    t.close();
  }, ((site.wait ?? 75) + (site.timeout ?? 120) + 90) * 1000);

  const picture = (name) => soon(page.screenshot({ path: path.join(dir, name), type: "jpeg", quality: 75, scale: "css" }), 15_000);
  // The browser may stop the worker and start it again: the diary goes on in the new one.
  const worker = () => ctx.serviceWorkers().find((w) => /^chrome-extension:/.test(w.url())) ?? t.worker;
  const watch = () => soon(worker().evaluate(inPage.watchWorker), 8000);
  const earlier = []; // what a worker that is gone had written down
  let seen = [];
  const diary = async () => {
    const now = await soon(worker().evaluate(() => globalThis.diary ?? "none"), 8000);
    if (now === "none") {
      earlier.push(...seen);
      seen = [];
      r.workerStarts = (r.workerStarts ?? 1) + 1;
      await watch();
    } else if (now) seen = now;
    return [...earlier, ...seen];
  };
  try {
    if (!t.worker) throw new Error("the extension did not start");
    await watch();

    const loading = Date.now();
    const reply = await page.goto(site.url, { waitUntil: "commit", timeout: 45_000 }).catch((e) => ((r.problem = `goto: ${e.message.split("\n")[0]}`), null));
    r.status = reply?.status() ?? null;
    await soon(page.waitForLoadState("domcontentloaded"), 25_000);
    r.loaded = +((Date.now() - loading) / 1000).toFixed(1);
    await wait(2500);

    let everything = [];
    const film = await waitForFilm(page, site, r, (all) => (everything = all));
    r.title = await soon(page.title(), 3000);
    r.landed = page.url();
    r.videos = everything.map(plain).sort((a, b) => area(b.rect) - area(a.rect)).slice(0, 12);
    r.videoCount = everything.length;
    if (film) await onFilm(film);
    else {
      r.film = null;
      await picture("page.jpg");
    }

    // Everything that helps to say why.
    r.players = {};
    r.clues = [];
    for (const frame of page.frames()) {
      const key = short(frame.url(), 160);
      const players = await soon(frame.evaluate(inPage.playersHere), 4000, []);
      if (players?.length) r.players[key] = players;
      const isMain = frame === page.mainFrame();
      if (isMain || frame === film?.frame) r.clues.push(await soon(frame.evaluate(inPage.clues), 5000));
    }
    r.frames = page.frames().map((f) => short(f.url(), 160)).filter((u) => /^http|^blob|^about:srcdoc/.test(u)).slice(0, 30);
    r.worker = await soon(worker().evaluate(inPage.workerState), 12_000);
  } catch (e) {
    r.problem ??= String(e?.message ?? e).split("\n")[0];
  }

  /** Point, click, wait for the end of it, and put the file aside. */
  async function onFilm(film) {
    const handle = (await soon(film.frame.evaluateHandle(inPage.videosHere, film.n), 3000))?.asElement();
    if (!handle) throw new Error("the video went away");
    r.film = plain(film);
    const again = async () => (await videosIn(page, film.frame, handle))[0] ?? film;

    // Bring all of it into view when it is not.
    const window = await windowOf(page);
    if (film.rect.y < 0 || film.rect.y + Math.min(film.rect.height, window.height * 0.9) > window.height) {
      if (film.frame !== page.mainFrame()) await soon(film.frame.frameElement().then((f) => f.scrollIntoViewIfNeeded({ timeout: 2000 })), 2500);
      await soon(handle.evaluate((v) => v.scrollIntoView({ block: v.getBoundingClientRect().height > innerHeight * 0.9 ? "start" : "center" })), 2000);
      await wait(1200);
      film = await again();
    }
    shot = await shoot(page, film, handle, path.join(dir, "before.jpg"));

    // Point at it.
    const place = film.inView;
    const [x, y] = [place.x + place.width / 2, place.y + place.height / 2];
    let button = null;
    const pointing = Date.now();
    for (let i = 0; i < 4 && !button; i++) {
      await page.mouse.move(x - 40 + i * 9, y - 25 + i * 7);
      await wait(80);
      await page.mouse.move(x + i * 5, y + i * 4, { steps: 5 });
      for (let j = 0; j < 8 && !button; j++) (await wait(100)), (button = await soon(t.button(), 6000));
    }
    r.button = { shown: !!button, after: button ? +((Date.now() - pointing) / 1000).toFixed(1) : null };
    await wait(500);
    await picture("button.jpg");
    if (!button) return;
    button = (await soon(t.button(), 6000)) ?? button;
    film = await again();
    const box = { x: button.x, y: button.y, width: button.width, height: button.height };
    r.button.rect = box;
    r.button.window = [window.width, window.height];
    r.button.video = film.rect;
    r.button.visible = film.visible;
    r.button.fromCorner = { right: Math.round(film.rect.x + film.rect.width - (box.x + box.width)), top: Math.round(box.y - film.rect.y) };
    r.button.inPicture = +(area(meet(box, film.visible)) / area(box)).toFixed(2);
    r.button.inWindow = +(area(meet(box, window)) / area(box)).toFixed(2);
    Object.assign(r.button, await soon(handle.evaluate(inPage.underButton), 6000));

    // Press it.
    const state = () => soon(handle.evaluate((v) => ({ paused: v.paused, time: v.currentTime, there: v.isConnected })), 8000);
    const files = () => fs.readdirSync(t.downloads);
    await soon(Promise.all([page.mainFrame(), film.frame].map((f) => f.evaluate(inPage.watchClicks))), 3000);
    const was = { ...(await state()), url: page.url(), pages: ctx.pages().length, files: new Set(files()) };
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 });
    await wait(350);
    const still = await soon(t.button(), 6000, "no answer");
    r.button.stays = still === "no answer" ? null : !!still && Math.abs(still.x - box.x) < 40 && Math.abs(still.y - box.y) < 40;
    const target = still?.width ? still : box;
    await diary();
    const load = cpu();
    clickedAt = Date.now();
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2);
    await page.mouse.down();
    await wait(40);
    await page.mouse.up();

    await wait(1500);
    const now = await state();
    r.click = {
      pausedIt: was.paused === false && now?.paused === true,
      startedIt: was.paused === true && now?.paused === false,
      videoGone: now ? !now.there : null, // null: the page did not answer in time
      wentElsewhere: page.url() !== was.url ? page.url() : null,
      reachedPage: [...new Set((await Promise.all([page.mainFrame(), film.frame].map((f) => soon(f.evaluate(() => window.clicksThatGotThrough ?? []), 1500, [])))).flat())],
    };
    await picture("after.jpg");

    // Wait for the end of it.
    const until = clickedAt + (site.timeout ?? 120) * 1000;
    let events = [];
    let end = null;
    while (Date.now() < until && !end) {
      await wait(300);
      events = (await diary()).filter((e) => e.at >= clickedAt);
      end = events.find((e) => e.what === "state" && (e.state === "done" || e.state === "failed"));
      if (events.some((e) => e.what === "live") && Date.now() - clickedAt > 15_000) break;
      // The button says it too, should the diary have missed it.
      const shows = await soon(t.button(), 5000);
      if (!end && /^(done|failed)$/.test(shows?.state)) end = { state: shows.state, at: Date.now() };
      if (!events.some((e) => e.what === "save") && !/^(preparing|downloading)$/.test(shows?.state) && Date.now() - clickedAt > 20_000) break;
    }
    const asked = events.find((e) => e.what === "save");
    const lastState = events.filter((e) => e.what === "state").at(-1);
    Object.assign(r.click, {
      asked: asked && { frameId: asked.frameId, src: short(asked.video.src, 400), duration: asked.video.duration, index: asked.video.index, source: asked.source ?? undefined, siteError: asked.siteError },
      end: end?.state ?? (events.some((e) => e.what === "live") ? "recording" : (lastState?.state ?? (asked ? "preparing" : "nothing happened"))),
      progress: end ? undefined : lastState?.progress,
      text: end?.text ?? lastState?.text,
      took: +(((end?.at ?? Date.now()) - clickedAt) / 1000).toFixed(1),
      cpuBusy: busySince(load),
      tried: events.filter((e) => e.what === "try").map((e) => ({ kind: e.kind, url: short(e.url, 400), candidates: e.candidates?.length, referrer: e.referrer, after: +((e.at - clickedAt) / 1000).toFixed(1) })),
      engine: events.filter((e) => e.what === "engine failed").map((e) => ({ url: short(e.key, 200), error: e.error })),
      downloads: events.filter((e) => e.what === "download" && e.state).map((e) => `${e.state}${e.error ? ` ${e.error}` : ""}`),
    });
    await wait(500);
    r.click.shows = (await soon(t.button(), 6000))?.state ?? null; // what the person sees at the end
    r.click.opened = opened.filter((o) => o.at >= clickedAt && !/^edge:/.test(o.page.url())).map((o) => short(o.page.url(), 200));
    const all = files().filter((f) => !was.files.has(f));
    r.click.files = all;
    for (const f of all.filter((f) => !/\.(crdownload|tmp|part)$/i.test(f))) {
      const kept = path.join(dir, `saved-${saved.length}${path.extname(f).slice(0, 6)}`);
      fs.copyFileSync(path.join(t.downloads, f), kept);
      saved.push({ name: f, file: kept });
    }
    // Does the button leave with the pointer? The top left corner is seldom part of a video.
    await page.mouse.move(target.x + 20, target.y + 60, { steps: 3 });
    await page.mouse.move(3, 3, { steps: 4 });
    await wait(2200);
    r.button.left = await soon(film.frame.evaluate(inPage.buttonIsGone), 6000);
    // A film that had not started by the click showed its poster: one more
    // picture, with the film playing, to compare the file with.
    if (saved.length && !(shot?.to > 0.2)) {
      await soon(handle.evaluate((v) => ((v.muted = true), v.play())), 3000);
      await wait(3000);
      shot = await shoot(page, await again(), handle, path.join(dir, "later.jpg"));
    }
  }

  r.network = net.summary();
  r.replies = net.replies.slice(0, 15);
  const before = new Set(said.filter((e) => e.at < clickedAt).map((e) => e.text));
  r.errors = { before: before.size, after: [...new Set(said.filter((e) => e.at >= clickedAt && !before.has(e.text)).map((e) => e.text))].slice(0, 8), ours: [...new Set(said.filter((e) => /chrome-extension:/.test(e.text)).map((e) => e.text))].slice(0, 5) };
  r.popups = opened.filter((o) => o.at < clickedAt).length;
  r.logs = t.logs.slice(0, 20).map((l) => l.slice(0, 600));
  clearTimeout(dog);
  r.took = +((Date.now() - began) / 1000).toFixed(0);
  await soon(t.close(), 20_000); // others wait for a browser: the file can be looked at without one

  if (saved.length) {
    r.file = { ...(await look(saved[0].file)), name: saved[0].name };
    if (r.file.video && shot?.to > 0.2) r.picture = await compare(shot, saved[0].file, path.join(dir, "pair.jpg"));
    if (!keep && r.file.video) for (const { file } of saved) fs.rmSync(file, { force: true });
  }
  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(r, null, 1));
  sweep();
  return r;
}

/** Removes the profiles of visits that are over; Edge may hold on to its files a little longer. */
function sweep() {
  const home = path.join(ROOT, ".test");
  for (const name of fs.readdirSync(home)) {
    const pid = Number(name.match(/^sites-(\d+)$/)?.[1]);
    if (!pid) continue;
    try {
      if (pid !== process.pid) process.kill(pid, 0);
      if (pid !== process.pid) continue; // still running
    } catch {}
    try {
      fs.rmSync(path.join(home, name), { recursive: true, force: true });
    } catch {}
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const value = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
  const sites = JSON.parse(fs.readFileSync(value("--file") ?? path.join(ROOT, "test", "sites.json"), "utf8"));
  const site = sites.find((s) => s.name === process.argv[2]);
  if (!site) throw new Error(`no such site: ${process.argv[2]}`);
  await visit(site, { out: path.resolve(value("--out") ?? path.join(ROOT, ".test", "sites")), keep: process.argv.includes("--keep") });
  process.exit(0);
}
