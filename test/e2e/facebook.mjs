// Facebook for real: opens public pages signed out, the way a person does,
// clicks the button on each video, and checks that the file is that very
// video, whole, with sound where the original has it.
//
//   node test/e2e/facebook.mjs                all of the pages below
//   node test/e2e/facebook.mjs reels post     only these
//   node test/e2e/facebook.mjs <address>      any other page; every video in view is saved
//
// Facebook is strict with visitors who are not signed in: this loads each page
// once, counts the loads in .test/facebook-loads.log, and stops as soon as a
// login is asked for. Do not run it in a loop.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { serve } from "../bench/server.mjs";
import { ROOT, start } from "../kit.mjs";
import { compare, frameNow } from "../match.mjs";

const reel = (id) => `https://www.facebook.com/reel/${id}`;
const PAGES = {
  watch: { url: "https://www.facebook.com/watch/?v=647537299265662", id: "647537299265662", seconds: 136.1 },
  page: { url: "https://www.facebook.com/NASA/videos/", id: "1536636381659400", seconds: 144.3 }, // a page's videos, the first one playing on top
  video: { url: "https://www.facebook.com/cnn/videos/10155529876156509/", id: "10155529876156509", seconds: 44.5, stale: true },
  post: { url: "https://www.facebook.com/attn/posts/pfbid0j1Czf2gGDVqeQ8KiMLFm3pWN8GxsQmeRrVhimWDzMuKQoR8r4b1knNsejELmUgyhl", id: "6968553779868435", seconds: 132.8 },
  permalink: { url: "https://www.facebook.com/permalink.php?story_fbid=pfbid0fqQuVEQyXRa9Dp4RcaTR14KHU3uULHV1EK7eckNXSH63JMuoALsAvVCJ97zAGitil&id=100068861234290", id: "270103405756416", seconds: 394.4 },
  embed: { url: "/pages/facebook-embed.html", id: "647537299265662", seconds: 136.1 }, // the player on another site (test/bench)
  // A visitor sees three reels before Facebook insists on a login: three starts make nine.
  reels: { url: reel("1195289147628387"), next: 2 },
  reels2: { url: reel("3374378306034214"), next: 2 },
  reels3: { url: reel("1182078910952515"), next: 2 },
  feed: { url: "https://www.facebook.com/watch/", each: 6 }, // players side by side, whatever is popular now
  short: { url: "https://fb.watch/a6Hq7Wq__5", id: "637638560246579", later: true }, // a short link, open before the extension is there
  live: { url: "https://www.facebook.com/watch/live/", live: true }, // whatever is live now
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

const invitation = (t) => t.page.locator('div[role="dialog"]').filter({ has: t.page.locator('input[name="pass"]') });

/** Closes the invitation to sign in when it can be closed. When Facebook insists, this stops. */
async function mayStay(t) {
  if (/^\/(login|checkpoint)/.test(new URL(t.page.url()).pathname)) throw new LoginWall();
  if (!(await invitation(t).count().catch(() => 0))) return;
  const close = invitation(t).locator('[aria-label="Close"]').first();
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

/**
 * On a page with many players: goes to the next one down the page that was not
 * looked at yet. Gives it with the id in the link around or below it.
 */
async function nextDown(t) {
  const target = await t.page.evaluate(() => {
    const done = (window.vdlDone ??= new WeakSet());
    const video = [...document.querySelectorAll("video")].find((v) => !done.has(v) && v.offsetWidth > 80 && v.offsetHeight > 60);
    if (!video) return null;
    done.add((window.vdlNext = video));
    video.scrollIntoView({ block: "center" });
    let link;
    for (let el = video; el && !link; el = el.parentElement) link = el.querySelector('a[href*="v="], a[href*="/videos/"], a[href*="/reel/"]');
    return { href: link?.href ?? "" };
  });
  if (!target) return null;
  for (const from = Date.now(); Date.now() - from < 30_000; await t.wait(500)) {
    await mayStay(t);
    const box = await t.page.evaluate(() => (({ x, y }) => ({ x, y }))(window.vdlNext.getBoundingClientRect()));
    const video = (await t.videos()).find((v) => Math.hypot(v.x - box.x, v.y - box.y) < 2);
    if (video) await t.point(video); // it only plays below the pointer
    if (video?.duration > 0 && video.size !== "0x0") return { video, id: idIn(target.href) };
  }
  return { id: idIn(target.href) };
}

/** Loads the extension again: the open page, which was opened without the site script (see below), gets it and the button now. */
async function comesLater(t) {
  const there = () => t.page.evaluate(() => !dispatchEvent(new CustomEvent("vdl:ask", { cancelable: true })));
  console.log(`the page has ${(await there()) ? "the site script already, so this shows little" : "no site script yet"}`);
  const before = t.worker;
  await before.evaluate(() => chrome.runtime.reload()).catch(() => {});
  for (const from = Date.now(); Date.now() - from < 60_000 && (t.worker === before || !(await there())); await t.wait(200)) {
    t.worker = t.ctx.serviceWorkers().find((w) => w !== before) ?? before;
  }
}

/** Has the player on screen played any sound? Ask the browser, not the site script. */
const plays = (video) =>
  video.frame.evaluate(
    ({ x, y }) => {
      const off = (e) => Math.hypot(e.getBoundingClientRect().x - x, e.getBoundingClientRect().y - y);
      return [...document.querySelectorAll("video")].sort((a, b) => off(a) - off(b))[0].webkitAudioDecodedByteCount > 0;
    },
    { x: video.x - video.off.x, y: video.y - video.off.y }
  );

/** A live stream is recorded until the button is clicked again: 20 seconds are enough here. Returns when it began. */
async function stopRecording(t, video) {
  const recording = () => t.worker.evaluate(async () => Object.entries((await chrome.storage.session.get("active")).active ?? {}).find(([, entry]) => entry.live)?.[0]);
  let key;
  for (const from = Date.now(); !key && Date.now() - from < 90_000; await t.wait(500)) key = await recording();
  if (!key) return;
  const began = Date.now();
  await t.wait(20_000);
  await t.point(video);
  const button = await t.button();
  if (button) await t.page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
  await t.wait(3000);
  if ((await recording()) === key) {
    console.log(`the recording did not end with a click (${button ? `the button says "${button.state}"` : "no button"})`);
    await t.worker.evaluate((key) => void chrome.runtime.sendMessage({ target: "offscreen", type: "stop", key }).catch(() => {}), key);
  }
  return began;
}

/** Does a recording have the same moving pictures twice? Returns the seconds of both, or null. */
function repeated(file) {
  const [rate, size] = [4, 40 * 24];
  const { stdout } = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-map", "0:v", "-vf", `fps=${rate},scale=40:24,format=gray`, "-f", "rawvideo", "-"], { maxBuffer: 1 << 28 });
  const frames = Array.from({ length: Math.floor(stdout.length / size) }, (_, i) => stdout.subarray(i * size, (i + 1) * size));
  const differ = (a, b) => a.reduce((sum, light, i) => sum + Math.abs(light - b[i]), 0) / size;
  const moves = frames.map((frame, i) => i > 0 && differ(frame, frames[i - 1]) > 5);
  for (let gap = rate; gap < frames.length; gap++)
    for (let i = 0, same = 0, moved = 0; i + gap < frames.length; i++) {
      if (differ(frames[i], frames[i + gap]) > 2) same = moved = 0;
      else [same, moved] = [same + 1, moved + moves[i]];
      if (same >= 2 * rate && moved >= 3) return [(i + 1 - same) / rate, (i + 1 - same + gap) / rate];
    }
  return null;
}

/**
 * Makes the page a tab that was left open for days: by its clock, no address
 * works any more. The script then asks once for the video's own page; from that
 * moment on the clock is right again. Returns how many requests there were.
 */
async function makeStale(video) {
  await video.frame.evaluate(() => {
    const { now } = Date;
    const { fetch } = window;
    window.vdlAsked = 0;
    Date.now = () => now() + 30 * 86_400_000;
    window.fetch = (...a) => {
      if (String(a[0]).startsWith("/watch/?v=")) [Date.now, window.vdlAsked] = [now, window.vdlAsked + 1];
      return fetch(...a);
    };
    window.vdlFresh = () => Object.assign(window, { fetch }) && Object.assign(Date, { now });
  });
  return () => video.frame.evaluate(() => (window.vdlFresh(), window.vdlAsked));
}

const proofs = []; // what was on screen, and the file that was saved: see below
let clicked = 0; // when the mouse button went up; the page never sees that click
/** Clicks the button on `video` and checks what was saved. */
async function check(t, video, { id, seconds, live } = {}) {
  await video.frame.evaluate(() => (window.vdlTest = null));
  const expected = id ?? idIn(t.page.url());
  const sound = await plays(video);
  const seen = await frameNow(t, video);
  const list = () => t.worker.evaluate(async () => (await chrome.downloads.search({})).map((d) => ({ id: d.id, start: Date.parse(d.startTime), end: Date.parse(d.endTime), url: d.finalUrl })));
  const known = new Set((await list()).map((d) => d.id));
  const [saved, began] = await Promise.all([t.save(video, { timeout: 240_000 }).catch((e) => ({ error: e.message.split("\n")[0] })), live && stopRecording(t, video)]);
  const answer = await video.frame.evaluate(() => window.vdlTest);
  const { source, error } = JSON.parse(answer?.detail ?? "{}");
  const download = (await list()).filter((d) => !known.has(d.id)).at(-1);
  const { file } = saved;
  // A recording starts about where the player was: any of its first seconds will do.
  const moments = live ? [1, 3, 5, 7, 9, 11] : [seen?.time];
  const likes = file && !file.error ? moments.map((time) => compare(seen && { ...seen, time }, path.join(t.downloads, file.name))).filter((l) => l != null) : [];
  const like = likes.length ? Math.max(...likes) : null;
  if (like != null && !live) proofs.push({ id: source?.id, seen, file: path.join(t.downloads, file.name), seconds: file.seconds });
  const length = seen?.duration || seconds;
  const twice = file && live && repeated(path.join(t.downloads, file.name));
  const wrong = [
    saved.error,
    error,
    !source && "no answer",
    !file && `no file (${saved.state})`,
    file?.error,
    expected && source && source.id !== `facebook:${expected}` && `video ${source.id} instead of ${expected}`,
    file && !live && !(Math.abs(file.seconds - length) <= Math.max(0.7, length * 0.01)) && `length ${file.seconds} instead of ${length}`,
    file && live && !(file.seconds > 10 && file.seconds < 90) && `${file.seconds} s of about 20 s`,
    twice && `what is at ${twice[0]} s comes again at ${twice[1]} s`,
    file && !file.video && "no picture",
    file && !file.audio && (sound || !source?.silent) && "no sound",
    file?.video && !/^h264/.test(file.video) && file.video,
    like != null && !live && like < 0.85 && `the picture differs (${like})`,
  ].filter(Boolean);
  return {
    ok: !wrong.length,
    wrong: wrong.join(", ") || undefined,
    id: source?.id,
    expected: +length?.toFixed(2),
    ...file,
    playsSound: sound,
    like,
    kind: source?.options.find((o) => (o.candidates ?? [o.url]).includes(download?.url))?.kind ?? (download && "joined"),
    answerMs: answer?.at - clicked,
    startMs: live ? began - clicked : download && download.start - clicked,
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
  // Where the extension comes later, the site script that is there from the start is not heard.
  await t.ctx.addInitScript(
    (ids) => {
      if (!ids.some((id) => location.search.includes(id))) return;
      const add = window.addEventListener;
      window.addEventListener = function (type, ...rest) {
        if (type !== "vdl:ask") return add.call(this, type, ...rest);
        window.addEventListener = add;
      };
    },
    Object.values(PAGES).filter((page) => page.later).map((page) => page.id)
  );
  for (const name of chosen) {
    const page = PAGES[name] ?? { url: name, all: true };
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
      const add = (row, note = "") => {
        rows.push(row);
        console.log(row.ok ? "ok  " : "FAIL", name + note, JSON.stringify(row));
      };
      // The button rightly keeps away while the invitation to sign in lies over the video.
      const save = async (video, what = page) => {
        const row = await check(t, video, what);
        if (!/^no button/.test(row.wrong) || !(await invitation(t).count())) return row;
        console.log(`${name}: no button behind the invitation to sign in, as it should be; closing that`);
        await mayStay(t);
        return check(t, (await t.videos()).find((v) => Math.hypot(v.x - video.x, v.y - video.y) < 40) ?? video, what);
      };
      if (page.each) {
        for (let n = 0, next; n < page.each && (next = await nextDown(t)); n++) {
          if (next.video) add(await save(next.video, { id: next.id }), ` ${n + 1}`);
          else console.log(`${name} ${n + 1}: this player shows nothing (${next.id})`);
          await t.shot(`${name}-${i}-${n + 1}`);
        }
        continue;
      }
      if (page.later && videos.length) {
        await comesLater(t);
        videos = await t.videos();
      }
      for (const video of page.all ? videos : videos.slice(0, 1)) add(await save(video));
      if (page.stale && videos.length) {
        countLoad(`/watch/?v=${page.id} (a request of the script)`);
        const asked = await makeStale(videos[0]);
        const row = await save(videos[0]);
        const requests = await asked();
        add(requests === 1 ? row : { ...row, ok: false, wrong: `${requests} requests instead of 1; ${row.wrong ?? ""}` }, " after days");
      }
    }
  }
} catch (e) {
  console.log(`stopped: ${e.message.split("\n")[0]}`);
} finally {
  const starts = rows.filter((r) => r.ok).map((r) => r.startMs).sort((a, b) => a - b);
  console.log(`${rows.filter((r) => r.ok).length} of ${rows.length} right, ${new Set(rows.map((r) => r.id)).size} different videos; downloads started ${starts[0]} to ${starts.at(-1)} ms after the click, median ${starts[Math.floor(starts.length / 2)]} ms`);
  // Would the comparison have noticed a wrong file? Each picture against the file of another video.
  const others = proofs.map(({ id, seen }, i) => {
    const other = [...proofs.slice(i + 1), ...proofs].find((proof) => proof.id !== id);
    return other ? compare({ ...seen, time: Math.min(seen.time, other.seconds / 2) }, other.file) : 0;
  });
  console.log(`pictures on the page against the file of another video: ${others.join(", ")} (1 would be the same)`);
  if (t.logs.length) console.log(t.logs.slice(-15).join("\n"));
  await t.close();
  await bench.close();
}
