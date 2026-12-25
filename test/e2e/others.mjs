// The sites that are not one of the big ones: Reddit, Bluesky, Vimeo, Twitch …
//
//   node test/e2e/others.mjs [reddit] [vimeo] [pinterest]    pages of our own at the addresses of these (no network)
//   node test/e2e/others.mjs live [name…]                    the real pages below, one load each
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
  video: (got, wanted) => `${got} `.startsWith(`${wanted} `), // "h264" fits "h264 1280x720"
};

/** Clicks the button of `video` (or of the biggest player) and says whether the file is the one that was wanted. */
async function check(t, name, wanted, video) {
  const { file, error, state, took } = await t.save(video).catch((e) => ({ error: e.message }));
  const wrong = Object.entries(wanted).some(([key, value]) => !(SAME[key] ?? Object.is)(file?.[key], value));
  if (wrong) bad++;
  console.log(wrong ? "FAIL" : "ok  ", name, wrong ? `\n     wanted ${JSON.stringify(wanted)}\n     got    ${JSON.stringify(error ?? file ?? state)}` : JSON.stringify({ took, ...file }));
  await t.shot(name.replace(/\W+/g, "-")).catch(() => {});
  if (file) fs.rmSync(path.join(t.downloads, file.name), { force: true });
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
function redditHosts() {
  const dir = redditMedia();
  return {
    "www.reddit.com": (at) => (at.startsWith("/npm/") ? npm(at) : path.join(PAGES, "reddit.html")),
    "v.redd.it": (at) => path.join(MEDIA, "hls", at.replace(/^\/\w+\//, "").replace("HLSPlaylist.m3u8", "master.m3u8")), // 12 s
    "packaged-media.redd.it": (at) => (at.startsWith("/one/") || at.includes("480p") ? path.join(dir, path.basename(at)) : null), // 8 s
    "preview.redd.it": () => path.join(dir, "three.mp4"),
  };
}

async function reddit(t) {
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
    await check(t, `reddit ${i + 1}`, want, video);
  }
}

/**
 * Two films the way Vimeo has them: picture and sound apart, each in one file
 * of which the player asks for parts by an address of their own.
 */
function vimeoFilms() {
  const dir = path.join(MEDIA, "vimeo");
  if (fs.existsSync(path.join(dir, "done"))) return dir;
  for (const [id, clip] of [["100000001", "a.mp4"], ["100000002", "b.mp4"]]) {
    fs.mkdirSync(path.join(dir, id), { recursive: true });
    execFileSync("ffmpeg", ["-v", "error", "-y", "-i", path.join(MEDIA, clip), "-map", "0:v", "-map", "0:a", "-c", "copy", "-f", "hls", "-hls_time", "2", "-hls_playlist_type", "vod", "-hls_segment_type", "fmp4", "-hls_flags", "single_file", "-master_pl_name", "playlist.m3u8", "-var_stream_map", "v:0,agroup:sound a:0,agroup:sound", "-hls_segment_filename", "part%v.mp4", "part%v.m3u8"], { cwd: path.join(dir, id) });
  }
  fs.writeFileSync(path.join(dir, "done"), "");
  return dir;
}

/** Pages at Vimeo's addresses, and someone's page with two of its players; see stand-ins/vimeo.html. */
function vimeoHosts() {
  const films = vimeoFilms();
  const recorded = JSON.parse(fs.readFileSync(path.join(ROOT, "test/fixtures/vimeo/protected.json"), "utf8"));
  const about = { 100000001: ["First Maker", "One film", 8], 100000002: ["Second Maker", "Another film", 12] };

  // What the real site gives its player, but for a video that is not protected.
  const settings = (id) => {
    const { drm, ...request } = structuredClone(recorded.request);
    for (const [kind, ending] of [["dash", "json"], ["hls", "m3u8"]])
      for (const cdn of Object.values(request.files[kind].cdns)) cdn.avc_url = cdn.url = `https://vod-adaptive-ak.vimeocdn.com/exp=1~hmac=0/${id}/v2/playlist/av/primary/playlist.${ending}?omit=av1-hevc&pathsig=0`;
    const [name, title, duration] = about[id];
    return JSON.stringify({ request, video: { ...recorded.video, id: Number(id), title, duration, owner: { name } } });
  };
  const list = (id) => {
    const track = (n, codecs) => {
      const parts = [...fs.readFileSync(path.join(films, id, `part${n}.m3u8`), "utf8").matchAll(/BYTERANGE[:=]"?(\d+)@(\d+)/g)].map(([, length, from]) => [Number(from), Number(from) + Number(length)]);
      const [from, to] = parts.shift();
      const init = fs.readFileSync(path.join(films, id, `part${n}.mp4`)).subarray(from, to).toString("base64");
      return { base_url: `../../../../range/${id}/`, mime_type: n ? "audio/mp4" : "video/mp4", codecs, init_segment: init, segments: parts.map(([from, to]) => ({ url: `part${n}.mp4?range=${from}-${to - 1}` })) };
    };
    return JSON.stringify({ clip_id: id, video: [track(0, "avc1.64001f")], audio: [track(1, "mp4a.40.2")] });
  };
  const player = (id, own) => ({
    type: "text/html; charset=utf-8",
    body: fs.readFileSync(path.join(PAGES, "vimeo.html"), "utf8").replace("TITLE", `${about[id][1]} on Vimeo`).replace("SETTINGS", () => (own ? `window.playerConfig = ${settings(id)}` : "")),
  });
  const frame = (address) => `<iframe src="https://player.vimeo.com/video/${address}" width="640" height="360" allow="autoplay"></iframe>`;

  return {
    "vimeo.com": (at) => (about[at.slice(1)] ? player(at.slice(1), false) : null),
    "player.vimeo.com": (at) => {
      const [, id, config] = at.match(/^\/video\/(\d+)(\/config)?$/) ?? [];
      return config ? { type: "application/json", body: settings(id) } : about[id] ? player(id, true) : null;
    },
    "vod-adaptive-ak.vimeocdn.com": (at, url) => {
      const id = at.match(/\/(\d{9})\//)?.[1];
      if (at.endsWith("/playlist.json")) return { type: "application/json", body: list(id) };
      const file = path.join(films, id, path.basename(at));
      const [from, to] = url.searchParams.get("range")?.split("-").map(Number) ?? [];
      return to ? { type: "video/mp4", body: fs.readFileSync(file).subarray(from, to + 1) } : file;
    },
    "www.example.com": () => ({ type: "text/html; charset=utf-8", body: `<!doctype html><title>An article</title><h1>An article</h1><p>${frame("100000001")}<p>${frame("100000002?autoplay=1&muted=1")}` }),
  };
}

async function vimeo(t) {
  const [first, second] = [
    { name: "First Maker - One film.mp4", seconds: 8, video: "h264 1280x720", audio: "aac" },
    { name: "Second Maker - Another film.mp4", seconds: 12, video: "h264 854x480", audio: "aac" },
  ];
  const save = async (name, want, which) => {
    for (let n = 0; n < 40 && !(await t.videos()).some((v) => v.time > 0); n++) await t.wait(500);
    await check(t, name, want, (await t.videos()).find(which));
  };
  await t.open("https://vimeo.com/100000002", 2000);
  await save("vimeo.com", second, () => true);
  await t.open("https://www.example.com/article", 2000);
  await save("vimeo elsewhere, playing", second, (v) => v.time > 0);
  await save("vimeo elsewhere, not started", first, (v) => !v.time);
}

/**
 * A pin the way it was recorded on 25 December 2026: the player loads an HLS
 * stream, the page's description for search engines has the film as one MP4.
 */
function pinterestHosts() {
  const film = "12/83/f0/1283f06c1c8fa040011cd7231f33f069";
  const about = { "@context": "http://schema.org/", "@type": "VideoObject", "@id": "https://www.pinterest.com/pin/664281013778109217/", name: "Origami", description: "| Бумажные поделки", duration: "PT12S", width: "1080 px", height: "1920 px", contentUrl: `https://v1.pinimg.com/videos/mc/720p/${film}.mp4` };
  const body = `<!doctype html><title>Origami</title>
    <meta property="og:site_name" content="Pinterest"><meta property="og:title" content="[Видео] «Origami» | Автомат из бумаги своими руками тутор"><meta property="og:url" content="${about["@id"]}">
    <script type="application/ld+json">${JSON.stringify(about)}</script>
    <video data-test-id="web-video-player" autoplay muted playsinline preload="auto" poster="https://i.pinimg.com/736x/51/22/2f/51222f3f14989389747aacf6db955563.jpg" style="width:640px;height:480px;background:#000"></video>
    <h1>Origami</h1>
    <script src="/npm/hls.js/dist/hls.min.js"></script>
    <script>const hls = new Hls(); hls.loadSource("https://v1.pinimg.com/videos/mc/hls/${film}.m3u8"); hls.attachMedia(document.querySelector("video"));</script>`;
  return {
    "www.pinterest.com": (at) => (at.startsWith("/npm/") ? npm(at) : { type: "text/html; charset=utf-8", body }),
    "v1.pinimg.com": (at) => (at.includes("/720p/") ? path.join(MEDIA, "b.mp4") : path.join(MEDIA, "hls", at.endsWith(`${film}.m3u8`) ? "master.m3u8" : path.basename(at))),
  };
}

async function pinterest(t, { hits }) {
  await t.open("https://www.pinterest.com/pin/664281013778109217/", 2500);
  await check(t, "pinterest", { name: "Origami.mp4", seconds: 12, video: "h264 854x480", audio: "aac" });
  console.log("     the last thing it asked for:", hits.findLast((hit) => hit.host === "v1.pinimg.com")?.path); // the MP4, not a piece of the stream
}

/** Pages of our own at the addresses of these sites, for one browser. */
export const OWN = { reddit: [redditHosts, reddit], vimeo: [vimeoHosts, vimeo], pinterest: [pinterestHosts, pinterest] };
export const standInFor = (names, options) => standIn(Object.assign({}, ...names.map((name) => OWN[name][0]())), options);

const playing = (t, i) => t.page.evaluate((i) => document.querySelectorAll("shreddit-player")[i].shadowRoot.querySelector("video").readyState > 2, i);

// Real pages that were seen to work signed out on 25 December 2026: [address,
// seconds, ...what has to be clicked first]. "embed:" puts a player in a frame
// of a page on this computer, the way other sites show it. Not here: Vimeo,
// which asks a new browser to prove itself; dailymotion.com and old.reddit.com,
// which ask it to log in; Pinterest, which does so after the first pin.
const LIVE = {
  reddit: ["https://www.reddit.com/r/oddlysatisfying/comments/1yt9drj/the_drill_that_will_pierce_the_heavens/", 65.1],
  "reddit-embed": ["embed:https://embed.reddit.com/r/videos/comments/6rrwyj/that_small_heart_attack/?embed=true", 11.8],
  bluesky: ["https://bsky.app/profile/nba.com/post/3mxh4d76kbk25", 52.5],
  "bluesky-embed": ["embed:https://embed.bsky.app/embed/did:plc:7sfnardo5xxznxc6esxc5ooe/app.bsky.feed.post/3mxh4d76kbk25", 52.5], // before play
  twitch: ["https://www.twitch.tv/tastyteacups/clip/ChillyWonderfulShallotWutFace-7xX-uMiUG6f9BRwn", 10.5], // the player has AV1
  "twitch-embed": ["embed:https://clips.twitch.tv/embed?clip=CulturedAmazingKuduDatSheffy-TiZ_-ixAGYR3y2Uy&parent=127.0.0.1", 60],
  kick: ["https://kick.com/spreen/clips/clip_01J8RGZRKHXHXXKJEHGRM932A5", 44.7],
  streamable: ["https://streamable.com/moo", 12],
  "streamable-embed": ["embed:https://streamable.com/e/moo", 12], // before play
  imgur: ["https://imgur.com/t/unmuted/kx2uD3C", 30],
  "9gag": ["https://9gag.com/gag/aRLQoYq", 28.2], // the player has AV1
  tumblr: ["https://www.tumblr.com/maskofthedragon/626907179849564160/mona-talking-in-english", 7.6],
  snapchat: ["https://www.snapchat.com/spotlight/W7_EDlXWTBiXAEEniNoMPwAAYYWtidGhudGZpAX1TKn0JAX1TKnXJAAAAAA", 4.6],
  dailymotion: ["https://www.financialounge.com/video/2024/08/01/borse-europee-in-rosso-dopo-la-fed-a-milano-volano-mediobanca-e-tim-edizione-del-1-agosto/", 217.2, ".iubenda-cs-reject-btn", "iframe[src*=dailymotion]"], // no to cookies, then play
  linkedin: ["https://www.linkedin.com/posts/the-mathworks_2_what-is-mathworks-cloud-center-activity-7151241570371948544-4Gu7", 161.9, ".contextual-sign-in-modal__modal-dismiss"],
};

async function live(t, names) {
  const bench = await serve();
  try {
    for (const name of names.length ? names : Object.keys(LIVE)) {
      const [address, seconds, ...clicks] = LIVE[name];
      await t.open(address.startsWith("embed:") ? `${bench.url}/pages/embed.html?src=${encodeURIComponent(address.slice(6))}` : address, 5000);
      for (const what of clicks) await t.page.locator(what).first().click({ timeout: 20_000 }).catch((e) => console.log(name, e.message.split("\n")[0]));
      for (let i = 0; i < 20 && !(await t.videos()).some((v) => v.duration > 0); i++) await t.wait(1000);
      await check(t, name, { seconds, video: "h264", audio: "aac" });
    }
  } finally {
    await bench.close();
  }
}

if (process.argv[1] === import.meta.filename) {
  const names = process.argv.slice(2);
  const real = names[0] === "live" && names.splice(0, 1);
  const own = real ? [] : names.length ? names : Object.keys(OWN);
  const stand = real ? null : await standInFor(own);
  const t = await start("others", { args: stand?.args ?? [], ...extension });
  try {
    if (real) await live(t, names);
    for (const name of own) await OWN[name][1](t, stand);
    if (t.logs.length) console.log(t.logs.join("\n"));
  } finally {
    await t.close();
    await stand?.close();
  }
  process.exit(bad ? 1 : 0);
}
