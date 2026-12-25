// YouTube by the requests of the page's own player, end to end in Edge, against
// stand-ins on this machine (test/fixtures/youtube-backup). Nothing here
// reaches the real site.
//
//   node test/e2e/youtube-backup.mjs             all checks
//   node test/e2e/youtube-backup.mjs embed feed  only those whose name has one of these words
//
// Every clip has a length and a tone of its own, so the saved file tells what
// is in it. The media server knows the protocol's rules and writes down who
// breaks one. The other way (youtube.mjs) finds nothing here.

import assert from "node:assert/strict";
import path from "node:path";
import { start } from "../kit.mjs";
import { clipsOn } from "../fixtures/youtube-backup/pages.mjs";
import { clip } from "../fixtures/youtube-backup/clips.mjs";
import { sabr } from "../fixtures/youtube-backup/sabr-server.mjs";
import { serve } from "../fixtures/youtube/site.mjs";
import { look } from "../unit/youtube-backup-rig.mjs";

const site = await serve();
const t = await start("youtube-backup-e2e", { args: site.browser, fresh: true });
const words = process.argv.slice(2);
const results = [];
let media;

const url = (kind, name, options = "") => `https://www.youtube.com/${kind}${clip(name).videoId}${options}`;
const text = (key) => t.worker.evaluate((k) => chrome.i18n.getMessage(k), key);
// What the button was told, with the texts it keeps to itself.
await t.worker.evaluate(() => {
  globalThis.said = [];
  const send = chrome.tabs.sendMessage.bind(chrome.tabs);
  chrome.tabs.sendMessage = (tab, message, options) => (message.type === "save-state" && said.push(message), send(tab, message, options));
});
const said = () => t.worker.evaluate(() => said.splice(0));

/** Saves what is on screen and checks that it is this clip, whole, and that no rule was broken on the way. */
async function saves(name, { hz = clip(name).formats.find((f) => f.hz).hz, wide = clip(name).formats.find((f) => f.file).width, state = "done", ...options } = {}) {
  await said();
  const from = site.log.length;
  const r = await t.save(undefined, options);
  assert.equal(r.state, state, `${r.state}: ${(await said()).at(-1)?.text} ${JSON.stringify(r)}\n${media.story()}`);
  const file = look(path.join(t.downloads, r.file.name));
  const { seconds, title } = clip(name);
  assert.ok(Math.abs(file.seconds - seconds) < 0.15, `${file.seconds} s instead of ${seconds}`);
  assert.deepEqual([file.video.split("x")[0], file.audio, file.hz], [`h264 ${wide}`, "aac", hz]);
  assert.match(r.file.name, new RegExp(`${title}`));
  assert.deepEqual(media.problems, [], media.story());
  const asked = site.log.slice(from).filter((e) => e.host.endsWith("googlevideo.com") && e.origin && media.log.length && e.cookies);
  assert.deepEqual(asked, [], "no cookies");
  return { ...r, frames: file.frames, requests: media.log.length };
}

/** Tries to save and expects this message on the button, and no file. */
async function fails(key) {
  await said();
  const r = await t.save();
  assert.deepEqual([r.state, r.file], ["failed", null], media.story());
  assert.equal((await said()).at(-1)?.text, await text(key));
  return r;
}

async function check(name, options, run) {
  if (words.length && !words.some((w) => name.includes(w))) return;
  const from = Date.now();
  media = sabr(options);
  site.answer = clipsOn(media);
  // A request from an earlier check would do, too: the clips are the same ones.
  await t.worker.evaluate(() => chrome.storage.session.remove(["ytRequests", "ytTokens"]));
  try {
    const note = await run();
    results.push(true);
    console.log(`ok    ${name}${note ? `: ${note}` : ""}  (${((Date.now() - from) / 1000).toFixed(0)} s)`);
  } catch (e) {
    results.push(false);
    console.log(`FAIL  ${name}: ${e.message}`);
    await t.shot(name.replace(/\W+/g, "-")).catch(() => {});
  }
  await t.page.goto("about:blank").catch(() => {});
}
const sum = ({ took, file, requests }) => `${took} s, ${file.mb} MB, ${requests} requests`;

try {
  await check("Short the player has whole before it has a token", { seconds: 20, startupLimit: 60 }, async () => {
    await t.open(url("shorts/", "short", "?never"), 2500);
    return sum(await saves("short"));
  });

  await check("clicked in the first second", { startupLimit: 60 }, async () => {
    await t.open(url("shorts/", "short"), 0);
    return sum(await saves("short"));
  });

  await check("Short of a minute and a half: longer than the stand-in token lasts", { seconds: 10, startupLimit: 60, startupStatus: 1 }, async () => {
    await t.open(url("shorts/", "long"), 1500);
    return sum(await saves("long"));
  });

  await check("ten minutes in the normal player: left to the other way, and the media server is not asked", {}, async () => {
    await t.open(url("watch?v=", "hour"), 7000);
    const from = site.log.length;
    assert.equal((await t.save()).state, "failed"); // It finds nothing here.
    assert.equal(media.log.length, 0);
    // The other way begins with YouTube's player script, which these pages don't name.
    const asked = site.log.slice(from).map((e) => e.path);
    assert.ok(asked.includes("/iframe_api"), `the other way had its turn: ${asked}`);
  });

  await check("dubbed: the original language", {}, async () => {
    await t.open(url("watch?v=", "dubbed"), 2500);
    return sum(await saves("dubbed", { hz: 300 }));
  });

  for (const host of ["youtube.com", "youtube-nocookie.com"])
    await check(`embed on another site: ${host}`, {}, async () => {
      await t.open(`https://other-site.test/?host=${host}&id=${clip("heavy").videoId}`, 7000);
      return sum(await saves("heavy"));
    });

  await check("advert in front: the video, not the advert", { startupLimit: 60 }, async () => {
    await t.open(url("watch?v=", "dubbed", "&advert=8000"), 1500);
    return sum(await saves("dubbed", { hz: 300 }));
  });

  await check("feed: the next Short, and a swipe while it is saved", { seconds: 4, delay: 700 }, async () => {
    await t.open(url("shorts/", "short", `?then=${clip("dubbed").videoId}`), 2500);
    const job = saves("short", { hz: 440, state: "idle" }); // By then the button is the next Short's.
    await t.wait(2500);
    await t.page.keyboard.press("ArrowDown");
    const first = sum(await job);
    media.delay = 0;
    await t.wait(1500);
    return `${first}; then ${sum(await saves("dubbed", { hz: 300 }))}`;
  });

  await check("a line that breaks, a redirect, a wait, an advert's context", { seconds: 6, cut: 2, redirect: { on: 4, host: true }, backoff: 300, adWait: 1000, interleave: true, writeBytes: [500, 30000] }, async () => {
    await t.open(url("shorts/", "short"), 7000);
    return sum(await saves("short"));
  });

  await check("37 MB at 40 Mbit/s: the progress moves", { mbps: 40 }, async () => {
    await t.open(url("watch?v=", "heavy"), 7000);
    await said();
    const job = saves("heavy");
    const steps = new Set();
    let over = false;
    job.finally(() => (over = true)).catch(() => {});
    while (!over) {
      for (const m of await said()) if (m.state === "downloading") steps.add(Math.round((m.progress ?? 0) * 100));
      await t.wait(300);
    }
    const r = await job;
    assert.ok(steps.size >= 8, `steps: ${[...steps]}`);
    return `${sum(r)}; steps ${[...steps].join(" ")}`;
  });

  for (const [name, options, key] of [
    ["refused", { refuse: true }, "yt_errRefused"],
    ["nothing sent, and no reason given", { silentAfter: 0 }, "yt_errNotSent"],
    ["the page has to be loaded again", { reload: true }, "yt_errReload"],
    ["proof will be asked for", { distrusts: true, startupLimit: 60 }, "yt_errCheck"],
  ])
    await check(`${name}: said so, and nobody is asked after that`, options, async () => {
      await t.open(url("shorts/", "long"), 7000);
      const from = site.log.length;
      await fails(key);
      assert.equal(media.log.length, key === "yt_errNotSent" ? 3 : 1);
      assert.deepEqual(site.log.slice(from).filter((e) => e.path?.startsWith("/youtubei")), []);
    });

  await check("refused, and the player has the whole clip: nobody is told to wait for its token", { refuse: true }, async () => {
    await t.open(url("shorts/", "short"), 3000);
    await fails("yt_errRefused");
  });

  await check("no token, and the server wants one: said so", { seconds: 10, startupLimit: 20, startupStatus: 1 }, async () => {
    await t.open(url("shorts/", "long", "?never&paused"), 2500);
    await fails("yt_errNoToken");
  });
} finally {
  if (t.logs.length) console.log(t.logs.slice(-12).join("\n"));
  await t.close();
  site.close();
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed} of ${results.length} checks passed`);
process.exitCode = failed || !results.length ? 1 : 0;
