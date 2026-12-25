// What the second way of saving a YouTube video goes by
// (src/offscreen/youtube-backup.js): the requests of the page's own player,
// kept whole as they go by, and what that player holds about a video.

import { fields, readRequest, REAL } from "./youtube-token.js";

const KEEP = 16; // playbacks per tab; one takes about 4 kB
const MOST = 64 * 1024; // bytes in a request; they have about 2 kB

const base64 = (bytes) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));

/** Has it the player's real token? The first request for a video names no files yet, so readRequest() leaves it out. */
function hasRealToken(body) {
  try {
    const context = Object.fromEntries(fields(body))[19];
    return Object.fromEntries(fields(context))[2]?.length >= REAL;
  } catch {
    return false;
  }
}

/**
 * A request of the player as it is kept: { playback, url, body, files, real };
 * null if it is of another kind. `playback` is the address's own name for the
 * video, new each time a page loads it; `files` are those it speaks of.
 */
export function wholeRequest(address, body) {
  const url = new URL(address).searchParams;
  const playback = url.get("id");
  if (url.get("sabr") !== "1" || !playback || !body?.length || body.length > MOST) return null;
  return { playback, url: address, body: base64(body), files: readRequest(address, body)?.files ?? [], real: hasRealToken(body) };
}

/** `list` (oldest first) with `request` in it: the newest of each playback, but none without the real token instead of one with it. */
export function keep(list, request) {
  const before = list.find((r) => r.playback === request.playback);
  const files = [...new Set([...(before?.files ?? []), ...request.files])];
  const best = before?.real && !request.real ? before : request;
  return [...list.filter((r) => r !== before), { ...best, files }].slice(-KEEP);
}

const isValid = ({ url }) => Number(new URL(url).searchParams.get("expire")) * 1000 > Date.now();

/** The newest request for the video with this `playback` or these `files`, one with the real token first; or null. */
export function requestFor(list = [], { playback, files = [] }) {
  const mine = list.filter((r) => (r.playback === playback || r.files.some((file) => files.includes(file))) && isValid(r));
  return mine.findLast((r) => r.real) ?? mine.at(-1) ?? null;
}

/**
 * Runs in the page: what its player holds about video `id`, or null. `short`:
 * it is the player of the Shorts feed; `advert`: one is playing in front;
 * `whole`: it has all of the video; `more`: it will ask for more.
 */
export function readPlayer(id) {
  for (const player of document.querySelectorAll(".html5-video-player")) {
    let reply;
    try {
      reply = player.getPlayerResponse?.();
    } catch {}
    if (reply?.videoDetails?.videoId !== id) continue;
    const { playabilityStatus: status, videoDetails: details, streamingData: data } = reply;
    const advert = player.classList.contains("ad-showing");
    const video = player.querySelector("video");
    const whole = !advert && video?.buffered.length === 1 && video.buffered.start(0) < 0.5 && video.buffered.end(0) > video.duration - 0.5;
    return {
      status: status?.status ?? "",
      reason: status?.reason ?? "",
      seconds: Number(details.lengthSeconds) || 0,
      live: !!details.isLive,
      short: player.id === "shorts-player",
      media: data?.serverAbrStreamingUrl ?? "",
      formats: data?.adaptiveFormats ?? [],
      advert,
      whole,
      more: advert || !(whole || video?.paused),
    };
  }
  return null;
}
