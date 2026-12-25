// The sites that are not one of the big ones: Reddit, Bluesky, Vimeo, Twitch …
//
//   node test/e2e/others.mjs reddit          pages of our own at Reddit's addresses (no network)
//   node test/e2e/others.mjs live [name…]    the real pages below, one load each
//
// Prints one line per video: what was expected, what was saved.
// VDL_EXTENSION=<folder> tries another build of the extension.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { MEDIA, serve } from "../bench/server.mjs";
import { ROOT, start } from "../kit.mjs";
import { standIn } from "./stand-in.mjs";

const PAGES = path.join(import.meta.dirname, "stand-ins");
const npm = (at) => path.join(ROOT, "node_modules", at.slice("/npm/".length));
const extension = process.env.VDL_EXTENSION && { extension: path.resolve(process.env.VDL_EXTENSION) };
let bad = 0;

const words = (name) => String(name).replace(/\.\w+$/, "").match(/[\p{L}\p{N}]+/gu)?.join(" ");
const SAME = {
  seconds: (got, wanted) => Math.abs(got - wanted) < 0.6,
  name: (got, wanted) => words(got) === words(wanted), // what stands for a ":" is the worker's own business
};

function say(name, wanted, saved) {
  const { file = {}, error, state } = saved;
  const wrong = Object.entries(wanted).filter(([key, value]) => !(SAME[key] ?? Object.is)(file?.[key], value));
  if (wrong.length) bad++;
  console.log(wrong.length ? "FAIL" : "ok  ", name, wrong.length ? `\n     wanted ${JSON.stringify(wanted)}\n     got    ${JSON.stringify(error ?? file ?? state)}` : JSON.stringify(file));
}

/** Files like Reddit's: the same clip in several sizes, also in VP9, and a silent one. */
function redditMedia() {
  const dir = path.join(MEDIA, "reddit");
  if (fs.existsSync(path.join(dir, "done"))) return dir;
  fs.mkdirSync(dir, { recursive: true });
  const make = (name, ...args) => execFileSync("ffmpeg", ["-v", "error", "-y", "-i", path.join(MEDIA, "a.mp4"), ...args, "-movflags", "+faststart", path.join(dir, name)]);
  for (const [lines, width] of [[360, 640], [480, 854], [720, 1280]]) make(`m2-res_${lines}p.mp4`, "-vf", `scale=${width}:${lines}`, "-c:v", "libx264", "-c:a", "copy");
  for (const [lines, width] of [[480, 854], [720, 1280]]) make(`m2-vp9-res_${lines}p.mp4`, "-vf", `scale=${width}:${lines}`, "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8", "-b:v", "500k", "-c:a", "copy");
  make("three.mp4", "-t", "5", "-an", "-vf", "scale=640:360", "-c:v", "libx264");
  fs.writeFileSync(path.join(dir, "done"), "");
  return dir;
}

/** Pages at Reddit's addresses; see stand-ins/reddit.html. */
export function redditStandIn(options) {
  redditMedia();
  return standIn(
    {
      "www.reddit.com": (at) => (at.startsWith("/npm/") ? npm(at) : path.join(PAGES, "reddit.html")),
      "v.redd.it": (at) => path.join(MEDIA, "hls", at.replace(/^\/\w+\//, "").replace("HLSPlaylist.m3u8", "master.m3u8")), // 12 s
      "packaged-media.redd.it": (at) => (at.startsWith("/one/") || at.includes("480p") ? path.join(redditMedia(), path.basename(at)) : null), // 8 s
      "preview.redd.it": () => path.join(redditMedia(), "three.mp4"),
    },
    options
  );
}

export async function reddit(t) {
  const wanted = [
    { name: 'first_author - The first: "whole files" / in several sizes.mp4', seconds: 8, video: "h264 1280x720", audio: "aac" },
    { name: "second_author - The second: playlist only.mp4", seconds: 12, video: "h264 854x480", audio: "aac" },
    { name: "third_author - The third: a GIF.mp4", seconds: 5, video: "h264 640x360", audio: null },
    { name: "fourth_author - The fourth: files that are gone.mp4", seconds: 12, video: "h264 854x480", audio: "aac" },
  ];
  await t.open("https://www.reddit.com/r/standin/", 2500);
  for (const [i, want] of wanted.entries()) {
    await t.page.locator("shreddit-player").nth(i).scrollIntoViewIfNeeded();
    for (let n = 0; n < 40 && !(await playing(t, i)); n++) await t.wait(500);
    const box = await t.page.locator("shreddit-player").nth(i).boundingBox();
    const video = (await t.videos()).find((v) => Math.abs(v.y - box.y) < 40);
    say(`reddit ${i + 1}`, want, await t.save(video, { timeout: 90_000 }).catch((e) => ({ error: e.message })));
    await t.shot(`reddit-${i + 1}`).catch(() => {});
  }
}

const playing = (t, i) => t.page.evaluate((i) => document.querySelectorAll("shreddit-player")[i].shadowRoot.querySelector("video").readyState > 2, i);

// Real pages: [address, seconds]. "embed:" puts a player in a frame of a page on
// this computer, the way other sites show it.
const LIVE = {
  streamable: ["https://streamable.com/moo", 12],
  bluesky: ["https://bsky.app/profile/nba.com/post/3mxh4d76kbk25", 52.5],
  "bluesky-embed": ["embed:https://embed.bsky.app/embed/did:plc:7sfnardo5xxznxc6esxc5ooe/app.bsky.feed.post/3mxh4d76kbk25", 52.5],
  twitch: ["https://www.twitch.tv/xqc/clip/CulturedAmazingKuduDatSheffy-TiZ_-ixAGYR3y2Uy", 60],
  "9gag": ["https://9gag.com/gag/ae5Ag7B", 44.6],
  imgur: ["https://imgur.com/zV03bd5", 56.9],
  tumblr: ["https://www.tumblr.com/maskofthedragon/626907179849564160/mona-talking-in-english", 7.6],
  pinterest: ["https://www.pinterest.com/pin/664281013778109217/", 57.7],
};

async function live(t, names) {
  const bench = await serve();
  try {
    for (const name of names.length ? names : Object.keys(LIVE)) {
      const [address, seconds] = LIVE[name];
      await t.open(address.startsWith("embed:") ? `${bench.url}/pages/embed.html?src=${encodeURIComponent(address.slice(6))}` : address, 5000);
      for (let i = 0; i < 60 && !(await t.videos()).some((v) => v.duration > 0); i++) await t.wait(1000);
      say(name, { seconds, audio: "aac" }, await t.save().catch((e) => ({ error: e.message })));
      await t.shot(name).catch(() => {});
    }
  } finally {
    await bench.close();
  }
}

if (process.argv[1] === import.meta.filename) {
  const [what = "reddit", ...names] = process.argv.slice(2);
  const stand = what === "live" ? null : await redditStandIn();
  const t = await start("others", { args: stand?.args ?? [], ...extension });
  try {
    await (stand ? reddit(t) : live(t, names));
    if (t.logs.length) console.log(t.logs.join("\n"));
  } finally {
    await t.close();
    await stand?.close();
  }
  process.exit(bad ? 1 : 0);
}
