// The clips on the stand-in for YouTube's site (test/fixtures/youtube/site.mjs):
// their pages, what the page's player holds about them and sends for them, and
// behind those addresses the strict media server.
//
//   const site = await serve();
//   const media = sabr({ seconds: 10 });
//   site.answer = clipsOn(media);
//
//   https://www.youtube.com/shorts/<videoId>     also /watch?v= and /embed/
//
// The address options of the stand-in's own pages count here as well (page.js
// there): late=<ms>, never, paused, advert=<ms>. `then=<videoId>` is the Short
// that comes after this one.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { CLIPS, clip } from "./clips.mjs";
import { playerRequest } from "./sabr-server.mjs";

const PLAYER = path.resolve(import.meta.dirname, "../youtube/page.js");
const all = () => CLIPS.map(clip);

/** Picture and sound in one file, in fragments: what the page's own player shows. */
function shown({ name, formats }) {
  const video = formats.find((f) => f.file && f.mimeType.startsWith("video"));
  const audio = formats.find((f) => f.file && f.mimeType.startsWith("audio"));
  const file = path.join(path.dirname(video.file), "shown.mp4");
  if (!fs.existsSync(file)) {
    const mine = `${file}.${process.pid}.mp4`;
    execFileSync("ffmpeg", ["-v", "error", "-y", "-i", video.file, "-i", audio.file, "-c", "copy", "-movflags", "frag_keyframe+empty_moov+default_base_moof", mine]);
    fs.renameSync(mine, file);
  }
  return { name, data: fs.readFileSync(file) };
}

/** The first 20 seconds of it (`part` 1), or the rest: that is how the player gets it. */
function piece(video, part) {
  const { data } = shown(video);
  const every = video.seconds / data.toString("latin1").split("moof").slice(1).length;
  let cut = data.length;
  for (let at = 0, n = 0; at < data.length; at += data.readUInt32BE(at)) if (data.toString("latin1", at + 4, at + 8) === "moof" && n++ * every >= 20) cut = Math.min(cut, at);
  return part === 1 ? data.subarray(0, cut) : data.subarray(cut);
}

/** What the page's player holds about a clip, and the requests it will send for it. */
function known(video) {
  const { videoId, title, seconds, formats } = video;
  const { url } = playerRequest(video);
  const requests = Object.fromEntries([true, false].map((real) => [real ? "real" : "cold", Buffer.from(playerRequest(video, { real, warm: real }).body).toString("base64")]));
  const author = "Stand-in Channel";
  const address = new URL(url);
  for (const own of ["cpn", "cver", "rn", "alr"]) address.searchParams.delete(own);
  return {
    ...{ id: videoId, title, author, seconds, requests, address: url },
    response: {
      videoDetails: { videoId, title, author, lengthSeconds: String(Math.round(seconds)), isLiveContent: false },
      playabilityStatus: { status: "OK" },
      streamingData: { serverAbrStreamingUrl: address.href, adaptiveFormats: formats.map(({ file, hz, ...f }) => f) },
    },
  };
}

function page(kind, videos, options) {
  const site = { kind, at: 0, options, videos: videos.map(known), advert: known(clip("short")) };
  const { title } = videos[0];
  // No ytcfg: a save by the player's requests has to do without it.
  return `<!doctype html><meta charset="utf-8"><title>${title} - YouTube</title>
<style>body{margin:0;background:#111;overflow:hidden}.html5-video-player{position:relative;background:#000}video{width:100%;height:100%;display:block}
#shorts-player{width:450px;height:800px;margin:20px auto}#movie_player{width:960px;height:540px;margin:20px}body.embed #movie_player{width:100vw;height:100vh;margin:0}</style>
<body class="${kind}"><script>const SITE=${JSON.stringify(site).replace(/</g, "\\u003c")}</script><script>${fs.readFileSync(PLAYER, "utf8")}</script>`;
}

/** An `answer` for the stand-in site: the clips' pages, and `media` (sabr() in sabr-server.mjs) for all who are not the page's own player. */
export const clipsOn = (media) => async ({ url, host, req, res, body }) => {
  const find = (id) => all().find((c) => c.videoId === id);
  if (host.endsWith(".googlevideo.com")) {
    // The page's own player names its playback, and gets nothing: it has the video from elsewhere.
    if (req.method !== "POST" || url.searchParams.has("cpn")) return false;
    await media.handle(req, res, body);
    return true;
  }
  if (url.pathname === "/youtubei/v1/player") return res.writeHead(500).end(), true; // The other way asks here.
  const [, kind, id] = url.pathname.split("/");
  const video = find(url.searchParams.get("v") ?? id);
  if (!video) return false;
  if (kind === "play") res.writeHead(200, { "content-type": "video/mp4", "access-control-allow-origin": "*" }).end(piece(video, Number(url.searchParams.get("part"))));
  else if (["shorts", "watch", "embed"].includes(kind)) {
    const { then, ...options } = Object.fromEntries(url.searchParams);
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "set-cookie": "SID=secret; Path=/; Domain=youtube.com; Secure; SameSite=None" }).end(page(kind, [video, find(then)].filter(Boolean), options));
  } else return false;
  return true;
};
