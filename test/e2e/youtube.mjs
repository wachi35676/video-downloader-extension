// YouTube, end to end in Edge, against the stand-in on this machine
// (test/fixtures/youtube/site.mjs). Nothing here reaches the real site.
//
// The stand-in answers the first way with something that nobody understands, so
// every save here goes the second way (youtube.js); youtube-backup.mjs has the
// first.
//
//   node test/e2e/youtube.mjs            all checks
//   node test/e2e/youtube.mjs feed embed only those whose name has one of these words
//
// Every stand-in video has a length of its own, so the saved file tells which
// one it is.

import assert from "node:assert/strict";
import path from "node:path";
import { probe, start } from "../kit.mjs";
import { nameOf } from "../../src/page/youtube-player.js";
import { ADVERT, DUBBED, LIVE, LONG, LONG_SHORT, MINUTE, serve, SHORTS, TINY, WATCH } from "../fixtures/youtube/site.mjs";

const site = await serve();
const t = await start("youtube-e2e", { args: site.browser, fresh: true });
const words = process.argv.slice(2);
const results = [];

// What the extension told the button last, with the text the button keeps to itself.
await t.worker.evaluate(() => {
  globalThis.said = [];
  const send = chrome.tabs.sendMessage.bind(chrome.tabs);
  chrome.tabs.sendMessage = (tab, message, options) => (message.type === "save-state" && said.push({ ...message, at: Date.now() }), send(tab, message, options));
});
const said = () => t.worker.evaluate(() => said.splice(0));

const url = (path) => `https://www.youtube.com/${path}`;
const own = (from) => site.log.slice(from).filter((e) => e.path === "/youtubei/v1/player" || e.path.startsWith("/s/player/") || (e.host.endsWith("googlevideo.com") && e.method === "GET"));

// Requests of the first way since `from`. They look like those of the page's
// player, but they are numbered 1, 2, 3 (page.js gives its own a fraction).
const isFirstWay = (e) => e.method === "POST" && /^\d+$/.test(e.rn);
const firstWay = (from) => site.log.slice(from).filter(isFirstWay);

/** Saves what is on screen and checks that it is `video`, whole, under its name, H.264 with AAC, without cookies. */
async function saves(video, { options, playerRequests = 1 } = {}) {
  const from = site.log.length;
  await said();
  const r = await t.save(undefined, options);
  const messages = await said();
  assert.equal(r.state, "done", `state ${r.state}: ${messages.at(-1)?.text} ${JSON.stringify(r)}`);
  assert.ok(Math.abs(r.file.seconds - video.seconds) < 0.15, `wanted ${video.seconds} s (${video.id}), got ${r.file.seconds} s`);
  assert.match(r.file.video, /^h264 /);
  assert.equal(r.file.audio, "aac");
  // A second file of that name is "… (1)".
  assert.equal(r.file.name.replace(/ \(\d+\)(?=\.mp4$)/, ""), `${nameOf({ ...video, short: video.tall })}.mp4`);
  const asked = own(from);
  assert.deepEqual(asked.filter((e) => e.cookies), [], "no cookies in the extension's requests");
  assert.deepEqual(asked.filter((e) => e.status >= 400), [], "nothing refused");
  assert.equal(asked.filter((e) => e.path === "/youtubei/v1/player").length, playerRequests, "player requests");
  return { took: r.took, file: r.file, messages, asked };
}

/** Tries to save, expects `key`'s message on the button and no file. */
async function fails(key, options) {
  await said();
  const r = await t.save(undefined, options);
  const { text } = (await said()).at(-1) ?? {};
  assert.equal(r.state, "failed", JSON.stringify(r));
  assert.equal(r.file, null);
  const wanted = await t.worker.evaluate((k) => chrome.i18n.getMessage(k), key);
  assert.equal(text, wanted);
  return { took: r.took, text };
}

/** Calls `use` with the popup for this tab. It opens as a tab here, which hides the video. */
async function inPopup(use) {
  const { id, tab } = await t.worker.evaluate(async () => ({ id: chrome.runtime.id, tab: (await chrome.tabs.query({ active: true }))[0].id }));
  const page = await t.ctx.newPage();
  try {
    await page.goto(`chrome-extension://${id}/popup.html?tabId=${tab}`);
    await page.waitForSelector(".item");
    return await use(page);
  } finally {
    await page.close();
  }
}

/** Presses "Download" in the popup and waits for the file. Let the video play first, as far as its token. */
const popup = (quality = "best") =>
  inPopup(async (page) => {
    const before = new Set(t.files());
    const titles = await page.$$eval(".item .title", (all) => all.map((e) => e.value));
    await page.selectOption(".item .quality", quality);
    await page.click(".item .actions button");
    for (let i = 0; i < 300; i++) {
      const file = t.files().find((f) => !before.has(f));
      if (file) return { titles, file: probe(path.join(t.downloads, file)) };
      await t.wait(200);
    }
    throw new Error(`no file; the popup says: ${await page.textContent(".item .note")}`);
  });

const seconds = (list) => `median ${[...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]} s, worst ${Math.max(...list)} s`;

async function check(name, run) {
  if (words.length && !words.some((w) => name.includes(w))) return;
  const from = Date.now();
  Object.assign(site, { mbps: 300, delay: 30, every: false, answer: null });
  // The tab still knows the tokens and requests of the videos it has shown before.
  await t.worker.evaluate(() => chrome.storage.session.remove(["ytTokens", "ytRequests"]));
  try {
    const note = await run();
    results.push(true);
    console.log(`ok    ${name}${note ? `: ${note}` : ""}  (${((Date.now() - from) / 1000).toFixed(0)} s)`);
  } catch (e) {
    results.push(false);
    console.log(`FAIL  ${name}: ${e.message}`);
    await t.shot(name.replace(/\W+/g, "-")).catch(() => {});
  }
}

const key = (k) => t.page.keyboard.press(k);
const shown = () => t.page.evaluate(() => document.querySelector(".html5-video-player").getVideoData().video_id);

try {
  await check("feed: every Short of it, one after the other", async () => {
    await t.open(url(`shorts/${SHORTS[0].id}?late=0`), 2500);
    const took = [];
    for (const [i, v] of SHORTS.entries()) {
      if (i) await key("ArrowDown"), await t.wait(1200);
      took.push((await saves(v)).took);
    }
    return `${took.length} of ${SHORTS.length}, ${seconds(took)}`;
  });

  await check("feed: back up, and right after a swipe", async () => {
    await t.open(url(`shorts/${SHORTS[5].id}?late=0`), 2500);
    const order = [6, 7, 6, 5, 4, 5];
    let at = 5;
    for (const i of order) {
      await key(i > at ? "ArrowDown" : "ArrowUp");
      at = i;
      // At once: the address and the player do not agree yet.
      await saves(SHORTS[i]);
    }
    return `${order.length} of ${order.length}`;
  });

  await check("first second: the player shows its token after 5 seconds of play", async () => {
    await t.open(url(`shorts/${SHORTS[10].id}`), 0);
    const { took } = await saves(SHORTS[10]);
    return `${took} s`;
  });

  await check("watch page", async () => {
    await t.open(url(`watch?v=${WATCH.id}`), 2500);
    const { took } = await saves(WATCH);
    return `${took} s`;
  });

  await check("advert in front: the video, not the advert, as soon as that is over", async () => {
    await t.open(url(`watch?v=${WATCH.id}&advert=12000`), 1500);
    assert.equal(await shown(), ADVERT.id, "the stand-in shows the advert");
    const { took } = await saves(WATCH);
    return `${took} s`;
  });

  await check("small player", async () => {
    await t.open(url(`watch?v=${WATCH.id}&small`), 2500);
    assert.equal(await t.page.evaluate(() => location.pathname), "/feed/trending");
    await saves(WATCH);
  });

  await check("hover preview", async () => {
    await t.open(url(""), 2500);
    await saves(WATCH);
  });

  for (const host of ["youtube.com", "youtube-nocookie.com"])
    await check(`embed on another site: ${host}`, async () => {
      await t.open(`https://other-site.test/?host=${host}&id=${WATCH.id}`, 3000);
      await saves(WATCH);
    });

  await check("dubbed: the original language", async () => {
    site.every = true;
    await t.open(url(`watch?v=${DUBBED.id}&late=0`), 2500);
    const { asked } = await saves(DUBBED);
    assert.deepEqual([...new Set(asked.filter((e) => e.itag === 140).map((e) => e.track))], ["original"]);
  });

  await check("popup: a Short, and only the one on screen", async () => {
    await t.open(url(`shorts/${SHORTS[11].id}`), 7500);
    const { titles, file } = await popup();
    assert.deepEqual(titles, [SHORTS[11].title]);
    assert.ok(Math.abs(file.seconds - SHORTS[11].seconds) < 0.15, JSON.stringify(file));
    assert.match(file.video, /^h264 /);
    assert.equal(file.audio, "aac");
  });

  await check("popup: an embed on another site", async () => {
    await t.open(`https://other-site.test/?host=youtube-nocookie.com&id=${WATCH.id}`, 7500);
    const { titles, file } = await popup();
    assert.equal(titles.length, 1);
    assert.ok(Math.abs(file.seconds - WATCH.seconds) < 0.15, JSON.stringify(file));
    assert.match(file.video, /^h264 /);
  });

  await check("popup: sound only", async () => {
    await t.open(url(`watch?v=${WATCH.id}`), 7500);
    const { file } = await popup("audio");
    assert.match(file.name, /\.m4a$/);
    assert.deepEqual([file.video, file.audio], [null, "aac"]);
    assert.ok(Math.abs(file.seconds - WATCH.seconds) < 0.15, JSON.stringify(file));
  });

  await check("the page runs another build of the player script", async () => {
    await t.open(url(`shorts/${SHORTS[4].id}?build&late=0`), 2500);
    // Not at hand yet, and slow: the page's number is tried first, and is wrong.
    site.answer = ({ url }) => url.pathname.startsWith("/s/player/") && new Promise((r) => setTimeout(r, 1500));
    await saves(SHORTS[4], { playerRequests: 2 });
    await key("ArrowDown");
    await t.wait(1200);
    await saves(SHORTS[5]);
  });

  await check("only the stand-in token, and a file small enough for it", async () => {
    await t.open(url(`shorts/${TINY.id}?never`), 1500);
    const { file } = await saves(TINY);
    assert.match(file.name, /^Stand-in Channel - #tags #only/);
  });

  await check("paused, only the stand-in token, and a file too big for it: said at once, nothing asked for that won't come", async () => {
    await t.open(url(`watch?v=${WATCH.id}&paused`), 1500);
    const from = site.log.length;
    const { took } = await fails("yt_errNoToken");
    assert.deepEqual(own(from).filter((e) => e.from > 0 || e.to > 0), [], "at most the size was asked for");
    assert.ok(took < 5, `${took} s`);
    return `${took} s`;
  });

  await check("a live stream: said so, and nothing is asked for", async () => {
    await t.open(url(`watch?v=${LIVE.id}`), 2500);
    const from = site.log.length;
    const { took, text } = await fails("yt_errLive");
    const inList = await inPopup(async (page) => ({ note: await page.textContent(".item .note"), free: await page.$$eval(".item .actions button:enabled", (all) => all.length) }));
    assert.deepEqual(inList, { note: text, free: 0 });
    assert.deepEqual([...own(from), ...firstWay(from)], []);
    return `${took} s: ${text}`;
  });

  await check("more than a minute in the ordinary player: straight to the small file, and the button says so", async () => {
    await t.open(url(`watch?v=${MINUTE.id}`), 2500);
    const from = site.log.length;
    const { took, messages } = await saves(MINUTE);
    assert.equal(messages.at(-1).lesser, 360);
    assert.deepEqual(firstWay(from), []);
    return `${took} s`;
  });

  await check("a Short of more than a minute: the first way", async () => {
    await t.open(url(`shorts/${LONG_SHORT.id}`), 2500);
    const from = site.log.length;
    await saves(LONG_SHORT);
    assert.equal(firstWay(from).length, 1);
  });

  for (const [name, answer] of [
    ["silent", () => new Promise(() => {})],
    ["broken", ({ res }) => (res.writeHead(503).end(), true)],
    ["refusing", ({ res }) => (res.writeHead(403).end(), true)],
  ])
    await check(`the media server is ${name}: said so, and no other way is tried`, async () => {
      await t.open(url(`shorts/${SHORTS[13].id}?late=0`), 2500);
      const from = site.log.length;
      site.answer = (request) => isFirstWay(request.entry) && answer(request);
      await said();
      const r = await t.save();
      const { text } = (await said()).at(-1);
      assert.deepEqual([r.state, r.file], ["failed", null]);
      assert.deepEqual(own(from), []);
      return `${r.took} s: ${text}`;
    });

  for (const [name, reason, key] of [
    ["a bot check: said so, and nothing else tried", "Sign in to confirm you\u2019re not a bot", "yt_errBotCheck"],
    ["private, though this person's own player shows it: asked once, without cookies", "This is a private video. Please sign in to verify that you may see it.", "yt_errPrivate"],
  ])
    await check(name, async () => {
      await t.open(url(`shorts/${SHORTS[1].id}`), 2500);
      site.answer = ({ url, res }) => {
        if (url.pathname !== "/youtubei/v1/player") return false;
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ playabilityStatus: { status: "LOGIN_REQUIRED", reason } }));
        return true;
      };
      const from = site.log.length;
      await fails(key);
      const asked = own(from).filter((e) => !e.path.startsWith("/s/player/"));
      assert.deepEqual(asked.map((e) => [e.path, e.cookies]), [["/youtubei/v1/player", null]]);
    });

  await check("too many requests (429): the same", async () => {
    await t.open(url(`shorts/${SHORTS[1].id}`), 2500);
    site.answer = ({ url, res }) => url.pathname === "/youtubei/v1/player" && (res.writeHead(429).end("unusual traffic"), true);
    const from = site.log.length;
    await fails("yt_errBotCheck");
    assert.equal(own(from).filter((e) => e.path === "/youtubei/v1/player").length, 1);
  });

  await check("googlevideo refuses: said so, not asked again and again", async () => {
    await t.open(url(`shorts/${SHORTS[1].id}?late=0`), 2500);
    site.answer = ({ host, req, res }) => host.endsWith("googlevideo.com") && req.method === "GET" && (res.writeHead(403).end(), true);
    const from = site.log.length;
    await fails("yt_errRefused");
    assert.ok(own(from).filter((e) => e.host.endsWith("googlevideo.com")).length <= 4);
  });

  await check("a line that breaks now and then", async () => {
    await t.open(url(`shorts/${SHORTS[9].id}?late=0`), 2500);
    let n = 0;
    site.answer = ({ host, req, res }) => {
      if (!host.endsWith("googlevideo.com") || req.method !== "GET" || ++n > 2) return false;
      res.destroy();
      return true;
    };
    const r = await t.save();
    assert.ok(Math.abs(r.file.seconds - SHORTS[9].seconds) < 0.15, JSON.stringify(r));
    assert.ok(n > 2);
  });

  await check("ordinary line (40 Mbit/s, 60 ms), picture and sound apart: the progress moves", async () => {
    Object.assign(site, { mbps: 40, delay: 60, every: true });
    await t.open(url(`shorts/${SHORTS[13].id}?late=0`), 2500);
    const { took, messages, asked } = await saves(SHORTS[13]);
    const steps = new Set(messages.filter((m) => m.state === "downloading").map((m) => Math.round((m.progress ?? 0) * 100)));
    assert.ok(steps.size >= 6, `steps: ${[...steps]}`);
    const bytes = asked.filter((e) => e.itag).reduce((sum, e) => sum + e.to - e.from + 1, 0);
    return `${took} s for ${(bytes / 1e6).toFixed(1)} MB, of which ${((bytes * 8) / 40e6).toFixed(1)} s is the line; steps ${[...steps].join(" ")}`;
  });

  await check("long: 10 minutes, 235 MB, picture and sound apart", async () => {
    Object.assign(site, { mbps: 800, every: true });
    await t.open(url(`watch?v=${LONG.id}`), 4000);
    const { took, file } = await saves(LONG, { options: { timeout: 170_000 } });
    return `${took} s, ${file.mb} MB`;
  });
} finally {
  if (t.logs.length) console.log(t.logs.slice(-12).join("\n"));
  await t.close();
  site.close();
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed} of ${results.length} checks passed`);
process.exitCode = failed || !results.length ? 1 : 0;
