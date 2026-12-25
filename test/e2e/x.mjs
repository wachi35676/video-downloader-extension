// X for real: goes through public pages signed out, the way a person does,
// clicks the button on each video and checks that the file is that very video.
//
//   node test/e2e/x.mjs                  all of the places below
//   node test/e2e/x.mjs nba card         only these
//   node test/e2e/x.mjs https://x.com/…  any other page: every video on it
//
// What the file should be is found out without the extension: from the replies
// as the browser got them, from the address Edge downloaded, and by comparing
// the picture on screen with the same moment in the file.
//
// A visitor sees only the first posts of a profile, and after some clicks X
// asks to log in. Then the whole run ends: no other page is opened, and the
// places that are left wait for another day. One page load per place; not for
// a loop.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { serve } from "../bench/server.mjs";
import { ROOT, start } from "../kit.mjs";
import { compare, frameNow } from "../match.mjs";

export const PLACES = {
  // Profiles, scrolling down
  nba: { url: "https://x.com/NBA" },
  science: { url: "https://x.com/Rainmaker1973" },
  sports: { url: "https://x.com/SportsCenter", then: elsewhereAndBack }, // still pictures the author chose
  quotes: { url: "https://x.com/elonmusk" }, // the videos are in quoted posts
  // Single posts
  several: { url: "https://x.com/UltimaShadowX/status/1577719286659006464" }, // four videos, and four in a reply
  photo: { url: "https://x.com/oshtru/status/1577855540407197696" }, // a photo and a video
  card: { url: "https://x.com/BrooklynNets/status/1349794411333394432" }, // a video inside a card, as in ads
  gifs: { url: "https://x.com/GIPHY" },
  quick: { url: "https://x.com/NBA/status/2136258123958796676", settle: 0 }, // a click as soon as there is a video
  // Embedded: by itself, and in a frame on another site
  embed: { url: "https://platform.twitter.com/embed/Tweet.html?id=1958993831380050018" }, // of August 2025: X's files of that time froze in some players
  frame: { url: "/pages/x-embed.html" },
  // 4K files, and broadcasts: those are streams of hours, so only the start is looked at. Last, because they go on.
  space: { url: "https://x.com/SpaceX" },
};

const pictureOf = (url) => /pbs\.twimg\.com\/([^.?]+)/.exec(url ?? "")?.[1];

/** Remembers every video in the replies the browser gets: { post, name, id, picture, seconds, files }. */
export function listen(page) {
  const truths = [];
  const note = (o, post) => {
    if (!o || typeof o !== "object") return;
    if (o.rest_id && o.core) post = { post: o.rest_id, name: o.core.user_results?.result?.core?.name };
    if (o.mediaDetails && o.user) post = { post: o.id_str, name: o.user.name }; // embedded
    const card = o.binding_values?.find((b) => b.key === "unified_card")?.value.string_value;
    const all = [...(o.media_entities2 ?? []), ...(o.mediaDetails ?? []), ...(card ? Object.values(JSON.parse(card).media_entities ?? {}) : [])];
    for (const m of all) {
      if (!m.video_info) continue;
      const files = m.video_info.variants.filter((v) => /mp4/.test(v.content_type)).map((v) => v.url);
      truths.push({ ...post, id: m.id_str ?? /\/(\d+)\//.exec(files[0])?.[1], gif: m.type === "animated_gif", picture: pictureOf(m.media_url_https), seconds: m.video_info.duration_millis / 1000 || null, files });
    }
    for (const child of Object.values(o)) note(child, post);
  };
  page.on("response", async (r) => {
    if (!/graphql|tweet-result/.test(r.url()) || !/json/.test(r.headers()["content-type"] ?? "")) return;
    try {
      note(JSON.parse(await r.text()));
    } catch {}
  });
  return truths;
}

/** The videos in the window, top first, with what the page says about them. */
async function look(t) {
  const all = [];
  for (const v of await t.videos()) {
    const about = await v.frame.evaluate(
      ({ x, y }) => {
        const near = (e) => Math.hypot(e.getBoundingClientRect().x - x, e.getBoundingClientRect().y - y);
        const video = [...document.querySelectorAll("video")].sort((a, b) => near(a) - near(b))[0];
        const known = (window.vdlVideos ??= []); // to find this very element again
        if (!known.includes(video)) known.push(video);
        const article = video.closest("article");
        // How much of it can be seen: several videos of a post stand in a strip that scrolls sideways.
        const box = video.getBoundingClientRect();
        let [left, right] = [Math.max(0, box.left), Math.min(innerWidth, box.right)];
        for (let e = video.parentElement; e; e = e.parentElement) {
          if (getComputedStyle(e).overflowX === "visible") continue;
          const r = e.getBoundingClientRect();
          [left, right] = [Math.max(left, r.left), Math.min(right, r.right)];
        }
        const links = [...(article?.querySelectorAll('a[href*="/status/"]') ?? [])].filter((a) => a.closest("article") === article);
        return { ref: known.indexOf(video), poster: video.poster, address: video.currentSrc, posts: [...new Set(links.map((a) => a.href.match(/\/status\/(\d+)/)?.[1]).filter(Boolean))], playing: !video.paused && video.currentTime > 0, visible: Math.max(0, right - left) / box.width };
      },
      { x: v.x - v.off.x, y: v.y - v.off.y }
    );
    all.push({ ...v, ...about, what: `${about.posts[0] ?? ""} ${pictureOf(about.poster) ?? about.address}` });
  }
  return all.sort((a, b) => a.y - b.y);
}

/** What is on screen where the player is, for files the page may not read itself. */
async function frameOnScreen(t, video) {
  const time = () => video.frame.evaluate((ref) => window.vdlVideos[ref].currentTime, video.ref);
  const before = await time();
  const shot = await t.page.screenshot({ clip: { x: video.x, y: Math.max(0, video.y), width: video.width, height: video.height } });
  const grey = execFileSync("ffmpeg", ["-v", "error", "-i", "-", "-vf", "scale=32:32:flags=area,format=gray", "-f", "rawvideo", "-"], { input: shot });
  return { time: (before + (await time())) / 2, grey: [...grey] };
}

/** Clicks the button on `video` and checks what was saved. */
async function check(t, video, truths) {
  const truth = truths.findLast((x) => x.picture === pictureOf(video.poster)) ?? truths.findLast((x) => x.files.includes(video.address));
  let seen = await frameNow(t, video);
  if (video.playing && seen && !seen.grey) seen = await frameOnScreen(t, video); // a plain file, as GIFs are
  await video.frame.evaluate(() => (window.vdlTest = {}));
  const known = new Set(await t.worker.evaluate(async () => (await chrome.downloads.search({})).map((d) => d.id)));
  const stream = !truth;
  const saved = await t.save(video, { timeout: stream ? 12_000 : 240_000 }).catch((e) => ({ error: e.message.split("\n")[0] }));
  const { asked, answered, answer } = await video.frame.evaluate(() => window.vdlTest);
  const { source, error } = JSON.parse(answer ?? "{}");
  const row = { place: null, post: truth?.post ?? video.posts[0], id: source?.id, started: video.playing, answerMs: answered - asked };

  if (stream) {
    // A broadcast: no file to compare with. The right stream, and it gets going.
    const ok = source?.options.every((o) => o.kind === "stream") && saved.state === "downloading";
    return { ...row, ok, wrong: ok ? undefined : `state ${saved.state}, ${JSON.stringify(source)?.slice(0, 200)}`, title: source?.title, kind: "stream" };
  }

  const downloads = await t.worker.evaluate(async () => (await chrome.downloads.search({ orderBy: ["startTime"] })).map((d) => ({ id: d.id, url: d.url, start: Date.parse(d.startTime), end: Date.parse(d.endTime) })));
  const download = downloads.findLast((d) => !known.has(d.id));
  const file = saved.file;
  const seconds = truth.seconds ?? seen?.duration;
  if (!(seen?.time > 0) && file) {
    // It had not started yet: let it play now, to have a picture to compare.
    await video.frame.evaluate((ref) => window.vdlVideos[ref].play(), video.ref).catch(() => {});
    await t.wait(2500);
    seen = await frameNow(t, video);
  }
  const like = file && !file.error ? compare(seen, path.join(t.downloads, file.name)) : null;
  const wrong = [
    saved.error,
    error,
    !source && "no answer",
    !file && `no file (${saved.state})`,
    file?.error,
    video.posts.length && !truths.some((x) => x.id === truth.id && video.posts.includes(x.post)) && `the post's link says ${video.posts}`,
    download && !truth.files.includes(download.url) && `saved ${download.url}`,
    file && !(Math.abs(file.seconds - seconds) <= Math.max(0.7, seconds * 0.01)) && `length ${file.seconds} instead of ${seconds}`,
    file && !/^h264/.test(file.video) && `picture ${file.video}`,
    file && (truth.gif ? file.audio : file.audio !== "aac") && `sound ${file.audio}`,
    truth.gif && !source?.silent && "not marked silent",
    file && !file.name.startsWith(truth.name.replace(/[^\p{L}\p{N} ].*/u, "")) && `the name is not of ${truth.name}`,
    like != null && like < 0.85 && `the picture differs (${like})`,
  ].filter(Boolean);
  return { ...row, ok: !wrong.length, wrong: wrong.join(", ") || undefined, expected: seconds, ...file, like, startMs: download && download.start - asked, tookS: download && +((download.end - asked) / 1000).toFixed(1) };
}

/**
 * How long Edge takes right now to begin a download that needs nothing from
 * the extension or from X: a small file from this PC. On a busy PC a time says
 * nothing without this one next to it.
 */
const yardstick = (t, base) =>
  t.worker
    .evaluate(async (url) => {
      const from = Date.now();
      const id = await chrome.downloads.download({ url });
      let item;
      do {
        [item] = await chrome.downloads.search({ id });
      } while (item?.state === "in_progress" && Date.now() - from < 10_000 && (await new Promise((r) => setTimeout(r, 50)), true));
      await chrome.downloads.removeFile(id).catch(() => {});
      await chrome.downloads.erase({ id });
      return Date.parse(item.startTime) - from;
    }, `${base}/media/a.mp4`)
    .catch(() => null);

class LoginAsked extends Error {}

const loginIsAsked = (t) =>
  t.page
    .evaluate(() => /^\/(i\/flow|login|account)\b/.test(location.pathname) || [...document.querySelectorAll('[role="dialog"]')].some((d) => /log in|sign up/i.test(d.innerText)))
    .catch(() => false);

async function stopAtLogin(t) {
  if (!(await loginIsAsked(t))) return;
  await t.shot("login");
  throw new LoginAsked("X asks to log in");
}

/** Every video of the open page, scrolling down like a reader. */
async function saveAll(t, truths, report, { most = 12 } = {}) {
  const height = await t.page.evaluate(() => innerHeight);
  const wheel = async (by) => {
    await t.page.mouse.move(585, 420);
    await t.page.mouse.wheel(0, by);
    await t.wait(900);
  };
  const done = new Set();
  for (let idle = 0; done.size < most && idle < 9; ) {
    await stopAtLogin(t);
    let video = (await look(t)).find((v) => !done.has(v.what));
    if (!video) {
      idle++;
      await wheel(600);
      continue;
    }
    done.add(video.what);
    // Its upper part, where the button is, well inside the window.
    for (let i = 0; i < 4 && video && (video.y < 60 || video.y + Math.min(video.height, 300) > height); i++) {
      await wheel(video.y - 110);
      video = (await look(t)).find((v) => v.what === video.what);
    }
    for (let i = 0; i < 8 && video?.visible < 0.7; i++) {
      await t.page.mouse.move(585, Math.max(video.y, 0) + 80); // over the strip
      await t.page.mouse.wheel(250, 0);
      await t.wait(700);
      video = (await look(t)).find((v) => v.what === video.what);
    }
    await t.wait(1200);
    video = video && (await look(t)).find((v) => v.what === video.what);
    if (video) await report(await check(t, video, truths));
  }
}

/**
 * From one profile to another inside the app, without loading a page, and back.
 * (To open a post from a profile, X asks a visitor to log in.)
 */
async function elsewhereAndBack(t, truths, report) {
  const here = new URL(t.page.url()).pathname;
  const there = await t.page.locator('article a[href^="/"]').evaluateAll((links, here) => links.map((a) => a.getAttribute("href")).find((to) => /^\/\w+$/.test(to) && to.toLowerCase() !== here.toLowerCase()), here);
  if (!there) throw new Error("no link to another account");
  const link = t.page.locator(`article a[href="${there}"]`).first();
  await link.scrollIntoViewIfNeeded();
  await link.click();
  for (let i = 0; i < 40 && new URL(t.page.url()).pathname !== there; i++) {
    await stopAtLogin(t);
    await t.wait(250);
  }
  if (new URL(t.page.url()).pathname !== there) throw new Error(`${there} did not open`);
  await t.wait(5000);
  await saveAll(t, truths, (row) => report({ ...row, place: `${here}, on to ${there}` }), { most: 1 });
  await t.page.goBack();
  await t.wait(5000);
  await saveAll(t, truths, (row) => report({ ...row, place: `${here}, back` }), { most: 2 });
}

/** @param {string[]} names of PLACES, or addresses */
export async function run(t, names, base) {
  const truths = listen(t.page);
  // When was the button clicked, when did the site script answer, and what?
  await t.ctx.addInitScript(() => {
    window.addEventListener("vdl:ask", () => ((window.vdlTest ??= {}).asked = Date.now()), true);
    window.addEventListener("vdl:answer", (e) => Object.assign((window.vdlTest ??= {}), { answered: Date.now(), answer: e.detail }), true);
  });
  const rows = [];
  for (const name of names) {
    const place = PLACES[name] ?? { url: name };
    const report = async (row) => {
      row.place ??= name;
      row.edgeAloneMs = await yardstick(t, base);
      rows.push(row);
      console.log(row.ok ? "ok  " : "FAIL", JSON.stringify(row));
      await t.shot(`${String(rows.length).padStart(2, "0")}-${row.place.replace(/\W+/g, "-").slice(0, 30)}`);
    };
    const url = new URL(place.url, base).href;
    fs.appendFileSync(path.join(ROOT, ".test", "x-loads.log"), `${new Date().toISOString()} ${url}\n`);
    await t.open(url, 0);
    for (let i = 0; i < 80 && !(await t.videos().catch(() => [])).length; i++) await t.wait(250);
    await t.wait(place.settle ?? 4000);
    const before = rows.length;
    try {
      await saveAll(t, truths, report);
      if (rows.length === before) await report({ ok: false, wrong: "no video to click on" });
      await place.then?.(t, truths, report);
      await stopAtLogin(t);
    } catch (e) {
      if (e instanceof LoginAsked || (await loginIsAsked(t))) {
        console.log(`X asks to log in (at ${name}): stopped. Not visited: ${names.slice(names.indexOf(name) + 1).join(", ") || "none"}`);
        break;
      }
      await report({ ok: false, wrong: e.message.split("\n")[0] });
    }
  }
  const range = (name) => {
    const all = rows.map((r) => r[name]).filter((ms) => ms != null).sort((a, b) => a - b);
    return `${all[0]} to ${all.at(-1)} ms, median ${all[all.length >> 1]} ms`;
  };
  console.log(`${rows.filter((r) => r.ok).length} of ${rows.length} right. From the click to the start of Edge's download: ${range("startMs")}; a plain download of Edge's own in the same minutes: ${range("edgeAloneMs")}`);
  if (t.logs.length) console.log(t.logs.slice(-15).join("\n"));
  return rows;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const names = process.argv.slice(2);
  const bench = await serve();
  const t = await start("x", { fresh: true }).catch((e) => {
    bench.close();
    throw e;
  });
  try {
    await run(t, names.length ? names : Object.keys(PLACES), bench.url);
  } finally {
    await t.close();
    bench.close();
  }
}
