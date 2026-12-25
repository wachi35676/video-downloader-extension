// Shared by the generic-*.html pages, which test/e2e/generic.mjs opens on its
// own server (generic-site.mjs). A module, so the players stay out of the
// page's globals, as they do on most sites; a page that wants its player to be
// found puts it there itself.
import Hls from "/npm/hls.js/dist/hls.mjs";
export { Hls };

export const $ = (selector) => document.querySelector(selector);
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Plays an HLS manifest with hls.js. */
export function hls(video, url, config) {
  const player = new Hls({ enableWorker: false, ...config });
  player.on(Hls.Events.ERROR, (_, e) => console.warn("hls.js", e.type, e.details, e.fatal));
  player.loadSource(url);
  player.attachMedia(video);
  video.play().catch(() => {});
  return player;
}

/** Plays a DASH manifest with dash.js. */
export async function dash(video, url) {
  const { MediaPlayer } = await import("/npm/dashjs/dist/modern/esm/dash.all.min.js");
  const player = MediaPlayer().create();
  player.initialize(video, url, true);
  return player;
}

const TRACKS = { picture: 'video/mp4; codecs="avc1.64001f"', sound: 'audio/mp4; codecs="mp4a.40.2"' };

/**
 * A player of the page's own making: feeds fragmented MP4 to a MediaSource.
 * `picture` and `sound` are functions that give the pieces, one after the other.
 */
export async function feed(video, picture, sound) {
  const source = new MediaSource();
  video.src = URL.createObjectURL(source);
  await new Promise((r) => source.addEventListener("sourceopen", r, { once: true }));
  const play = async (type, pieces) => {
    const buffer = source.addSourceBuffer(type);
    return async () => {
      for await (const piece of pieces()) {
        buffer.appendBuffer(piece);
        await new Promise((r) => buffer.addEventListener("updateend", r, { once: true }));
      }
    };
  };
  const tracks = [await play(TRACKS.picture, picture), await play(TRACKS.sound, sound)];
  await Promise.all(tracks.map((run) => run()));
  if (source.readyState === "open") source.endOfStream();
  video.play().catch(() => {});
}

/** Pieces of one file, asked for with Range headers. */
export const ranges = (url, size = 200_000) =>
  async function* () {
    for (let from = 0, total = Infinity; from < total; from += size) {
      const res = await fetch(url, { headers: { Range: `bytes=${from}-${from + size - 1}` } });
      total = Number(res.headers.get("content-range").split("/")[1]);
      yield await res.arrayBuffer();
    }
  };

/** A file per piece. */
export const files = (urls, get = async (url) => (await fetch(url)).arrayBuffer()) =>
  async function* () {
    for (const url of urls) yield await get(url);
  };

/** The addresses of a clip's DASH pieces, without the manifest that lists them. */
export const pieces = (clip, seconds, track, base = "/m") => [`${base}/${clip}/init-stream${track}.m4s`, ...Array.from({ length: Math.ceil(seconds / 2) }, (_, i) => `${base}/${clip}/chunk-stream${track}-${String(i + 1).padStart(5, "0")}.m4s`)];

/** Tells the test that the page is as it should be: all of `videos` play. */
export async function ready(...videos) {
  for (const v of videos) while (v.readyState < 2 || (v.currentTime === 0 && !v.paused)) await wait(50);
  document.documentElement.dataset.ready = "yes";
}
