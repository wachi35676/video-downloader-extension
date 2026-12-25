// Facebook for real: opens public pages signed out, the way a person does,
// clicks the button on each video, and checks that the file is that very
// video, whole, with sound where the original has it.
//
//   node test/e2e/facebook.mjs                all of the pages below
//   node test/e2e/facebook.mjs reels post     only these (short, short2 and group exist as well)
//   node test/e2e/facebook.mjs <address>      any other page; every video in view is saved
//
// Facebook is strict with visitors who are not signed in: this loads each page
// once, counts the loads in .test/facebook-loads.log, and stops as soon as a
// login is asked for. Do not run it in a loop.

import fs from "node:fs";
import path from "node:path";
import { serve } from "../bench/server.mjs";
import { ROOT, start } from "../kit.mjs";
import { compare, frameNow } from "../match.mjs";

const reel = (id) => `https://www.facebook.com/reel/${id}`;
const PAGES = {
  // A visitor sees three reels before Facebook insists on a login: three starts make nine in a row.
  reels: { url: reel("1195289147628387"), next: 2, silent: ["1195289147628387"] }, // Facebook removed the sound of the first
  reels2: { url: reel("3374378306034214"), next: 2 },
  reels3: { url: reel("1182078910952515"), next: 2 },
  watch: { url: "https://www.facebook.com/watch/?v=647537299265662", id: "647537299265662", seconds: 136.1 },
  page: { url: "https://www.facebook.com/NASA/videos/", id: "1536636381659400", seconds: 144.3 }, // a page's videos, the first one playing on top
  video: { url: "https://www.facebook.com/cnn/videos/10155529876156509/", id: "10155529876156509", seconds: 44.2 },
  post: { url: "https://www.facebook.com/attn/posts/pfbid0j1Czf2gGDVqeQ8KiMLFm3pWN8GxsQmeRrVhimWDzMuKQoR8r4b1knNsejELmUgyhl", id: "6968553779868435", seconds: 132.7 },
  permalink: { url: "https://www.facebook.com/permalink.php?story_fbid=pfbid0fqQuVEQyXRa9Dp4RcaTR14KHU3uULHV1EK7eckNXSH63JMuoALsAvVCJ97zAGitil&id=100068861234290", id: "270103405756416", seconds: 394.3 },
  embed: { url: "/pages/facebook-embed.html", id: "647537299265662", seconds: 136.1 }, // the player on another site (test/bench)
};
// Not part of the usual run: more kinds of pages, whose videos may be gone one day.
const MORE = {
  short: { url: "https://fb.watch/qDNVBPNpKj/", id: "2336768739842240" }, // a short link to a page's video
  short2: { url: "https://fb.watch/wx6IVNMKpy/", id: "974159357849080" }, // a short link to watch
  group: { url: "https://www.facebook.com/groups/1513990329015294/posts/d41d8cd9/2013209885760000/?app=fbl" },
};

const args = process.argv.slice(2);
const chosen = args.length ? args : Object.keys(PAGES);
const loads = path.join(ROOT, ".test", "facebook-loads.log");
const countLoad = (url) => {
  fs.mkdirSync(path.dirname(loads), { recursive: true });
  fs.appendFileSync(loads, `${new Date().toISOString()} ${url}\n`);
};
const idIn = (address) => address.match(/(?:\/reel\/|\/videos\/(?:[^/?]+\/)?|[?&]v=)(\d{5,})/)?.[1];

class LoginWall extends Error {}

/** Closes the invitation to sign in when it can be closed. When Facebook insists, this stops. */
async function mayStay(t) {
  if (/^\/(login|checkpoint)/.test(new URL(t.page.url()).pathname)) throw new LoginWall();
  const dialog = t.page.locator('div[role="dialog"]').filter({ has: t.page.locator('input[name="pass"]') });
  if (!(await dialog.count().catch(() => 0))) return;
  const close = dialog.locator('[aria-label="Close"]').first();
  if (!(await close.count())) throw new LoginWall();
  await close.click({ timeout: 4000 }).catch(() => {});
  await t.wait(800);
}

/** The players in view, once the biggest one shows a picture; this can take a while on a busy PC. */
async function players(t, { not, patience = 45_000 } = {}) {
  for (const from = Date.now(); Date.now() - from < patience; await t.wait(700)) {
    await mayStay(t);
    if (not && idIn(t.page.url()) === not) continue; // still on the reel before
    const videos = await t.videos();
    if (videos[0]?.duration > 0 && videos[0].size !== "0x0") {
      await t.wait(1500); // it may still be sliding in
      await mayStay(t);
      return t.videos();
    }
  }
  return [];
}

let clicked = 0;
/** Clicks the button on `video` and checks what was saved. */
async function check(t, video, { id, seconds, silent = [] } = {}) {
  await video.frame.evaluate(() => (window.vdlTest = null));
  const expected = id ?? idIn(t.page.url());
  const seen = await frameNow(t, video);
  const list = () => t.worker.evaluate(async () => (await chrome.downloads.search({})).map((d) => ({ id: d.id, start: Date.parse(d.startTime), end: Date.parse(d.endTime), url: d.finalUrl })));
  const known = new Set((await list()).map((d) => d.id));
  const saved = await t.save(video, { timeout: 240_000 }).catch((e) => ({ error: e.message.split("\n")[0] }));
  const answer = await video.frame.evaluate(() => window.vdlTest);
  const { source, error } = JSON.parse(answer?.detail ?? "{}");
  const download = (await list()).filter((d) => !known.has(d.id)).at(-1);
  const { file } = saved;
  const like = file && !file.error ? compare(seen, path.join(t.downloads, file.name)) : null;
  const length = seen?.duration || seconds;
  const quiet = silent.includes(expected) && source?.silent;
  const wrong = [
    saved.error,
    error,
    !source && "no answer",
    !file && `no file (${saved.state})`,
    file?.error,
    expected && source && source.id !== `facebook:${expected}` && `video ${source.id} instead of ${expected}`,
    file && !(Math.abs(file.seconds - length) <= Math.max(0.7, length * 0.01)) && `length ${file.seconds} instead of ${length}`,
    file && !file.video && "no picture",
    file && !file.audio && !quiet && "no sound",
    file?.video && !/^h264/.test(file.video) && file.video,
    like != null && like < 0.85 && `the picture differs (${like})`,
  ].filter(Boolean);
  return {
    ok: !wrong.length,
    wrong: wrong.join(", ") || undefined,
    id: source?.id,
    expected: +length?.toFixed(2),
    ...file,
    like,
    kind: source?.options.find((o) => (o.candidates ?? [o.url]).includes(download?.url))?.kind ?? (download && "joined"),
    answerMs: answer?.at - clicked,
    startMs: download && download.start - clicked,
    tookS: download && +((download.end - clicked) / 1000).toFixed(1),
  };
}

const t = await start("facebook", { fresh: true });
const bench = await serve();
const rows = [];
try {
  const up = t.page.mouse.up.bind(t.page.mouse);
  t.page.mouse.up = (...a) => ((clicked = Date.now()), up(...a));
  await t.ctx.addInitScript(() => window.addEventListener("vdl:answer", (e) => (window.vdlTest = { at: Date.now(), detail: e.detail }), true));
  for (const name of chosen) {
    const page = PAGES[name] ?? MORE[name] ?? { url: name, all: true };
    const url = new URL(page.url, bench.url).href;
    countLoad(url);
    await t.open(url, 3000);
    for (let i = 0, last; i <= (page.next ?? 0); i++) {
      let videos;
      try {
        if (i) await t.page.locator('[aria-label="Next card"]').first().click({ timeout: 8000 });
        videos = await players(t, { not: last });
      } catch (e) {
        await t.shot(`stopped-${name}-${i}`);
        if (!(e instanceof LoginWall)) throw e;
        if (!i) throw new Error("Facebook asks for a login");
        console.log(`${name}: Facebook asks for a login after ${i}`);
        break;
      }
      last = idIn(t.page.url());
      await t.shot(`${name}-${i}`);
      if (!videos.length) {
        rows.push({ ok: false, wrong: "no video in view" });
        console.log("FAIL", name, JSON.stringify(rows.at(-1)), t.page.url());
      }
      for (const video of page.all ? videos : videos.slice(0, 1)) {
        const row = await check(t, video, page);
        rows.push(row);
        console.log(row.ok ? "ok  " : "FAIL", name, JSON.stringify(row));
      }
    }
  }
} catch (e) {
  console.log(`stopped: ${e.message.split("\n")[0]}`);
} finally {
  const starts = rows.filter((r) => r.ok).map((r) => r.startMs).sort((a, b) => a - b);
  console.log(`${rows.filter((r) => r.ok).length} of ${rows.length} right; started after ${starts[0]} to ${starts.at(-1)} ms, median ${starts[Math.floor(starts.length / 2)]} ms`);
  if (t.logs.length) console.log(t.logs.slice(-15).join("\n"));
  await t.close();
  await bench.close();
}
