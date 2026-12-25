// Toolbar popup: lists the videos on the current page (all frames) with a
// thumbnail, title and details so the right one can be picked, plus the
// downloads in progress.
//
// Which file or stream belongs to which video is decided in seen.js, the same
// way as for a click on a video's own button. Streams that no video claims are
// listed too, without a picture.

import { cookiesFor, fetchFor, mayAsk } from "./address.js";
import { BUILD } from "./dist/build.js";
import * as off from "./off.js";
import { clean, failures, hostOf, pageOf, reportText } from "./report.js";
import { isStreamUrl, sameStream, seen, unclaimed } from "./seen.js";

// ?tabId= targets a specific tab when the popup is opened as a page (debugging).
const tabIdParam = Number(new URLSearchParams(location.search).get("tabId"));
const tab = tabIdParam ? await chrome.tabs.get(tabIdParam) : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
const $ = (id) => document.getElementById(id);
const msg = (key, ...substitutions) => chrome.i18n.getMessage(key, substitutions.map(String));

document.documentElement.lang = chrome.i18n.getUILanguage();
for (const node of document.querySelectorAll("[data-i18n]")) node.textContent = msg(node.dataset.i18n);

// --- Page inspection ------------------------------------------------------------

// Runs inside each frame. The content script (src/button/inspect.js) describes
// the videos, as it does for a click on the button of one.
function listVideos() {
  const page = globalThis.videoButton;
  const list = page?.list();
  // #if youtube
  // YouTube's main player; its other <video>s are hover previews.
  const main = location.pathname.startsWith("/shorts/") ? "#shorts-player" : "#movie_player";
  for (const v of list?.videos ?? []) v.youtubeMain = !!page.elements()[v.place]?.closest(main);
  // #endif
  return list;
}

async function inspectFrames() {
  const ask = () => withTimeout(chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: listVideos, injectImmediately: true })).catch(() => []);
  const frames = await ask();
  // A page that was open before the extension was installed or updated has no
  // content script yet.
  const without = frames.filter((f) => !f.result);
  if (!without.length) return frames;
  const add = async ({ frameId }) => {
    if (STORE_EDITION && onYouTube(await inFrame(frameId, () => location.href).catch(() => ""))) return; // no button there
    await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [frameId] }, files: ["dist/button.js"] }).catch(() => {});
  };
  await withTimeout(Promise.all(without.map(add))).catch(() => {});
  return (await ask()).filter((f) => f.result);
}

// Marks a video on the page while its entry is hovered in the popup.
function highlightVideo(place, on) {
  document.getElementById("__bvdl_highlight")?.remove();
  cancelAnimationFrame(globalThis.__bvdlHighlightFrame);
  if (!on) return;
  const v = globalThis.videoButton?.elements()[place];
  if (!v) return;
  v.scrollIntoView({ block: "nearest", inline: "nearest" });
  const box = document.createElement("div");
  box.id = "__bvdl_highlight";
  box.style.cssText =
    "position:fixed;z-index:2147483647;pointer-events:none;border:3px solid #2f6fde;border-radius:6px;box-shadow:0 0 0 9999px rgba(0,0,0,.35);transition:all .1s";
  document.documentElement.append(box);
  const follow = () => {
    const r = v.getBoundingClientRect();
    Object.assign(box.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    globalThis.__bvdlHighlightFrame = requestAnimationFrame(follow);
  };
  follow();
}

// --- Collecting entries -----------------------------------------------------

// #if youtube
// YouTube serves no manifest (SABR); the offscreen document downloads it the
// way yt-dlp does, given just the video's address.
function youtubeVideoId(frameUrl) {
  const u = new URL(frameUrl);
  if (u.pathname === "/watch") return u.searchParams.get("v");
  return u.pathname.match(/^\/(shorts|live|embed)\/([\w-]{11})(?:\/|$)/)?.[2] ?? null;
}

// Runs in the frame. Its player knows which video it plays and whether it is
// live; the address (e.g. /@channel/live) and the <video> may not say.
function readYouTubePlayer() {
  const player = document.getElementById(location.pathname.startsWith("/shorts/") ? "shorts-player" : "movie_player");
  const loaded = player?.getPlayerResponse?.()?.videoDetails;
  const playing = player?.getVideoData?.();
  // An advert in front is a video of its own.
  const id = player?.classList.contains("ad-showing") ? loaded?.videoId : (playing?.video_id ?? loaded?.videoId);
  // "1080p60" -> 1080. What the ordinary player shows can be had only in 360p
  // when it is longer than a minute (src/offscreen/youtube.js says why).
  const isSmallOnly = player?.id === "movie_player" && Number(loaded?.lengthSeconds) > 60;
  const levels = (player?.getAvailableQualityData?.() ?? []).map((q) => parseInt(q.qualityLabel, 10)).filter((n) => n > 0 && (n <= 360 || !isSmallOnly));
  return id ? { id, live: playing?.isLive === true, levels } : null;
}
// #endif

// The store edition doesn't handle YouTube (Chrome Web Store policy): it says
// so rather than listing players it cannot save. The build sets this to true
// for that edition.
const STORE_EDITION = false;
const YOUTUBE_HOST = /(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be)$/;
const onYouTube = (url) => {
  try {
    return YOUTUBE_HOST.test(new URL(url).hostname);
  } catch {
    return false;
  }
};

// Distinct resolutions, best first.
const levelsOf = (lines) => [...new Set(lines.filter((n) => n > 0))].sort((a, b) => b - a);

// A frame that never answers (e.g. a stalled ad iframe) must not hang the popup.
const withTimeout = (promise, ms = 10_000) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms))]);

async function inFrame(frameId, func, args = []) {
  const [result] = await withTimeout(chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [frameId] }, func, args }));
  return result?.result;
}

// --- Ads -------------------------------------------------------------------
// Pre-roll ads are separate videos/streams on the same page. They are flagged
// and sorted last rather than hidden, since the guess can be wrong.

const AD_URL =
  /(^|[./])(2mdn\.net|doubleclick\.net|googlesyndication\.com|googleadservices\.com|imasdk\.googleapis\.com|adnxs\.com|amazon-adsystem\.com|fwmrm\.net|springserve|spotxchange|innovid|teads|tremorhub|smartadserver)|[/._-](cm-ad|ads?|adserver|vast|preroll)[/._-]/i;
const urlLooksLikeAd = (...urls) => urls.some((u) => u && AD_URL.test(u));

// Live sorts above everything; unknown length sorts below known lengths.
const lengthKey = (seconds) => (seconds === Infinity ? 1e12 : seconds ?? 0);

// How many plain files of a frame are looked at closely. The rest of a wall of
// clips is offered as it plays.
const THOROUGH = 8;

/** The best way to save `video`, as the button on it would do it. */
async function entryFor(video, frame, closely) {
  const plain = /^https?:/.test(video.src) && !isStreamUrl(video.src);
  const found =
    plain && !closely
      ? { options: [{ kind: "file", url: video.src }], title: video.title }
      : await seen(video, tab.id, frame.frameId, frame.documentId, frame.cache);
  const [option] = found.options;
  const streams = found.streams ?? [];
  const manifest = option?.kind === "stream" ? (streams.find((s) => s.url === option.url) ?? streams[0]) : null;
  return { kind: "missing", why: found.why, ...option, video, title: found.title, manifest, streams };
}

let inspected = []; // the frames as they were then, for "Copy details"

async function collectEntries() {
  const frames = (await inspectFrames()).map(({ frameId, documentId, result }) => ({ frameId, documentId, ...result, cache: new Map() }));
  inspected = frames;
  for (const f of frames) {
    f.videos = f.videos.map((v) => ({ ...v, requests: f.requests, frameId: f.frameId }));
    // Embedded YouTube players are left out of the store edition.
    if (STORE_EDITION) f.videos = f.videos.filter((v) => !onYouTube(v.frameUrl));
  }
  const lists = await Promise.all(
    frames.map(async (frame) => {
      const { frameId } = frame;
      const largest = [...frame.videos].sort((a, b) => b.visible - a.visible || b.area - a.area).slice(0, THOROUGH);
      const own = [];
      // One after the other: they share what was read, and the page's time.
      for (const v of frame.videos) {
        // #if youtube
        if (v.streamed && onYouTube(v.frameUrl)) {
          // Hover previews (of other videos) linger in the page; only the main
          // player is this page's (or embed's) video.
          if (v.youtubeMain && !own.some((e) => e.kind === "youtube")) own.push({ kind: "youtube", video: v });
          continue;
        }
        // #endif
        if (v.src || v.area > 0) own.push(await entryFor(v, frame, largest.includes(v)));
      }
      // What no player claims: a player that keeps its <video> to itself, or
      // several of which nobody can tell whose stream is whose.
      const claimed = own.flatMap((e) => e.streams ?? []);
      for (const manifest of await unclaimed(tab.id, frame, claimed)) {
        // A live stream no player shows, next to one that a player does, is left
        // over from an earlier view (e.g. a featured channel before navigating).
        if (manifest.live && claimed.length) continue;
        own.push({ kind: "stream", url: manifest.url, manifest, title: frameId ? frame.title : null });
      }
      return own;
    })
  );
  // The same film in two places of the page is one download.
  let entries = lists.flat();
  entries = entries.filter((e, i) => !e.url || !entries.slice(0, i).some((other) => other.kind === e.kind && (e.kind === "stream" ? sameStream(other.url, e.url) : other.url === e.url)));

  // #if youtube
  for (const e of entries.filter((e) => e.kind === "youtube")) {
    const target = { tabId: tab.id, frameIds: [e.video.frameId] };
    const data = await withTimeout(chrome.scripting.executeScript({ target, world: "MAIN", func: readYouTubePlayer })).then(([r]) => r?.result, () => null);
    const id = data?.id || youtubeVideoId(e.video.frameUrl);
    if (id) Object.assign(e, { url: `https://www.youtube.com/watch?v=${id}`, levels: levelsOf(data?.levels ?? []) });
    if (data?.live) e.why = "yt_errLive";
    if (!id || data?.live) e.kind = "missing";
  }
  // #endif

  let topTitle = frames.find((f) => f.frameId === 0)?.title || tab.title;
  // #if youtube
  topTitle = topTitle?.replace(/ - YouTube$/, "");
  // #endif
  for (const e of entries) e.title = e.title || topTitle || "video";
  // "Stream not found" only helps when nothing on the page can be saved;
  // next to a downloadable entry it is a leftover player or a preview.
  if (entries.some((e) => e.kind !== "missing")) entries = entries.filter((e) => e.kind !== "missing" || e.why === "seenProtected");

  // Listing pages show related videos as small silent looping previews (or
  // hidden ones, waiting for a hover). Next to a bigger player they are not
  // what the user came for. Feeds of same-sized videos (TikTok, Reels) keep
  // all of theirs.
  const largest = Map.groupBy(entries.filter((e) => e.video), (e) => e.video.frameId);
  const isPreview = (e) => {
    const v = e.video;
    if (!v || v.streamed) return false;
    const biggest = Math.max(...largest.get(v.frameId).map((o) => o.video.area));
    return v.area === 0 ? biggest > 0 : v.silentLoop && v.area < biggest / 2;
  };
  if (entries.some((e) => !isPreview(e))) entries = entries.filter((e) => !isPreview(e));

  // Same title for several entries: number them so they can be told apart.
  const counts = Map.groupBy(entries, (e) => e.title);
  for (const group of counts.values()) if (group.length > 1) group.forEach((e, i) => (e.title = `${e.title} (${i + 1})`));

  // A stream's own length beats the <video> element's: during an in-player
  // pre-roll the element reports the ad's duration.
  for (const e of entries) {
    const m = e.manifest;
    e.duration = m?.live || e.video?.live ? Infinity : m?.duration || e.duration || e.video?.duration || null;
  }
  // A pre-roll plays on top of the main player: a short video covering a much
  // longer one in the same frame. Short clips elsewhere on the page are not ads.
  const overlap = (a, b) => {
    const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return w > 0 && h > 0 && (w * h) / Math.min(a.w * a.h, b.w * b.h) > 0.5;
  };
  const coversLonger = (e) =>
    e.duration != null &&
    e.duration <= 60 &&
    e.video?.area > 0 &&
    entries.some(
      (o) =>
        o !== e &&
        o.video?.frameId === e.video.frameId &&
        o.video.area > 0 &&
        lengthKey(o.duration) >= 3 * e.duration &&
        overlap(e.video.rect, o.video.rect)
    );
  for (const e of entries) e.ad = urlLooksLikeAd(e.url, e.video?.src, e.video?.frameUrl) || coversLonger(e);
  // Main content first: not an ad, then playing, started, on screen (pages
  // also hold previews of other, often longer videos), then live/longest,
  // then largest.
  entries.sort(
    (a, b) =>
      a.ad - b.ad ||
      (b.video?.playing ?? 0) - (a.video?.playing ?? 0) ||
      (b.video?.started ?? 0) - (a.video?.started ?? 0) ||
      (b.video?.visible ?? 0) - (a.video?.visible ?? 0) ||
      lengthKey(b.duration) - lengthKey(a.duration) ||
      (b.video?.area ?? 0) - (a.video?.area ?? 0)
  );
  return entries;
}

// --- Rendering -------------------------------------------------------------------

function formatTime(seconds) {
  if (seconds == null || !Number.isFinite(seconds)) return null;
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

function formatBytes(bytes) {
  if (!bytes) return null;
  const units = ["B", "KB", "MB", "GB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** i).toFixed(i >= 2 ? 1 : 0)} ${units[i]}`;
}

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
}

function tags(entry) {
  const v = entry.video;
  const m = entry.manifest;
  const out = [];
  // #if youtube
  if (entry.kind === "youtube") out.push(["YouTube"]);
  // #endif
  if (entry.kind === "file") out.push([(entry.ext ?? new URL(entry.url).pathname).match(/\.(\w{2,4})$/)?.[1]?.toUpperCase() ?? msg("tagVideo")]);
  if (m) out.push([m.type]);
  if (entry.duration === Infinity) out.push([msg("tagLive"), "warn"]);
  else {
    const time = formatTime(entry.duration);
    if (time) out.push([time]);
  }
  if (entry.ad) out.push([msg("tagAd"), "warn"]);
  if (m?.aes) out.push(["AES-128"]);
  if (entry.why === "seenProtected") out.push([msg("tagDrm"), "warn"]);
  if (v?.playing) out.push([msg("tagPlaying"), "playing"]);
  if (v && v.frameId !== 0) out.push([msg("tagEmbedded", new URL(v.frameUrl).hostname)]);
  return out.map(([text, cls]) => el("span", { className: `tag ${cls ?? ""}`, textContent: text }));
}

// --- Quality ------------------------------------------------------------------
// The menu lists the resolutions the video really has, best first, then audio
// only. The choice is remembered as "best", "audio", or a maximum ("720"),
// which picks the best resolution up to it on other videos. "best" is what the
// button on the video saves: the most lines in H.264, which plays everywhere;
// more lines may be on offer in other formats.

let qualityChoice = "best";
try {
  qualityChoice = (await chrome.storage.local.get("quality")).quality ?? "best";
} catch {}

const qualityFor = (choice) =>
  choice === "audio" ? { audioOnly: true } : choice === "best" ? undefined : { maxLines: Number(choice) };

function qualitySelect(entry) {
  // Resolutions on offer: a manifest's variants, or else the one the player
  // shows (a file, or media files it fetched).
  let levels = entry.manifest?.levels ?? [];
  // #if youtube
  // YouTube: its player's quality list.
  if (entry.kind === "youtube") levels = entry.levels ?? [];
  // #endif
  const lines = Math.min(entry.width ?? entry.video?.width, entry.height ?? entry.video?.height) || entry.lines;
  if (!levels.length && lines) levels = [lines];
  const usual = entry.manifest?.lines || levels[0];
  const label = (c) => (c === "audio" ? msg("qualityAudio") : c === "best" ? (usual ? `${usual}p` : msg("qualityBest")) : `${c}p`);
  // What only the page itself can read is taken as it is.
  const inPage = entry.kind === "page" || entry.url?.startsWith("blob:");
  const value = (n) => (n == null || n === usual ? "best" : String(n));
  const choices = [...(levels.length ? levels.map(value) : ["best"]), ...(inPage ? [] : ["audio"])];
  const select = el("select", { className: "quality", title: msg("qualityTip") }, ...choices.map((c) => el("option", { value: c, textContent: label(c) })));
  // A remembered maximum picks the best level up to it, else the smallest.
  const max = Number(qualityChoice);
  const wanted = max ? value(levels.find((n) => n <= max) ?? levels.at(-1)) : qualityChoice;
  select.value = choices.includes(wanted) ? wanted : "best";
  select.addEventListener("change", () => {
    qualityChoice = select.value;
    chrome.storage.local.set({ quality: qualityChoice }).catch(() => {});
  });
  return select;
}

/**
 * The picture at an address that the page wrote. Loaded by the popup itself it
 * would be asked for with all cookies, and in the person's own network too; so
 * it comes the way a video does (address.js).
 */
async function pictureAt(url, { frameUrl }) {
  if (/^data:image\//i.test(url)) return url.replace(/"/g, "%22"); // it goes into CSS
  const picture = await (await fetchFor(frameUrl, url, { signal: AbortSignal.timeout(10_000) })).blob();
  if (!picture.type.startsWith("image/")) throw new Error("no picture");
  return URL.createObjectURL(picture);
}

function renderEntry(entry) {
  const v = entry.video;
  const thumb = el("div", { className: "thumb" });
  const placeholder = () => thumb.replaceChildren(entry.manifest?.type ?? "VIDEO");
  if (v?.thumb) {
    pictureAt(v.thumb, v).then((url) => (thumb.style.backgroundImage = `url("${url}")`), placeholder);
  } else if (entry.kind === "file" && v && mayAsk(entry.url, v.frameUrl) && cookiesFor(entry.url, v.frameUrl) === "include") {
    // Cross-origin frames can't be copied out of the page, but the popup can
    // show the file itself, if it is the page's own (this sends cookies).
    // Falls back to the placeholder if it won't load.
    const preview = el("video", { muted: true, preload: "metadata", src: `${entry.url}#t=1` });
    preview.addEventListener("error", placeholder);
    thumb.append(preview);
  } else {
    placeholder();
  }

  const title = el("input", { className: "title", value: entry.title, title: msg("titleTooltip") });
  const live = entry.duration === Infinity;
  // Live streams: record from now, or from the oldest part the stream still
  // keeps (its DVR window, which may not reach the very start).
  const buttons = live
    ? [
        el("button", { textContent: msg("btnRecordNow"), title: msg("btnRecordNowTip") }),
        el("button", {
          className: "secondary",
          textContent: msg("btnRecordRewind"),
          title: msg("btnRecordRewindTip"),
        }),
      ]
    : [el("button", { textContent: msg("btnDownload") })];
  const note = el("span", { className: "note" });
  if (entry.kind === "missing") {
    note.textContent = msg(["seenProtected", "seenUnsure", "seenPieces", "seenCamera"].includes(entry.why) ? entry.why : "noteNoStream");
    // #if youtube
    if (entry.why === "yt_errLive") note.textContent = msg("yt_errLive");
    // #endif
  }
  const quality = qualitySelect(entry);
  if (entry.kind === "missing") [...buttons, quality].forEach((b) => (b.disabled = true));

  buttons.forEach((button, i) =>
    button.addEventListener("click", async () => {
      buttons.forEach((b) => (b.disabled = true));
      const { added } = await chrome.runtime.sendMessage({
        type: "enqueue-one",
        job: {
          // A blob: address goes straight to the browser's downloads.
          kind: entry.url.startsWith("blob:") ? "direct" : entry.kind,
          url: entry.url,
          ext: entry.ext,
          texts: entry.texts,
          documentUrl: v?.frameUrl ?? tab.url,
          pageUrl: tab.url,
          title: title.value.trim() || entry.title,
          sourceTabId: tab.id,
          frameId: v?.frameId,
          liveFrom: live ? (i === 0 ? "now" : "start") : undefined,
          quality: qualityFor(quality.value),
          candidates: entry.candidates,
          duration: entry.video?.duration,
          // #if youtube
          // "Best" is the resolution the menu shows, whatever codec it takes. The
          // button on the video saves H.264, which has no more than 1080p.
          ...(entry.kind === "youtube" && quality.value === "best" && entry.levels[0] && { quality: { maxLines: entry.levels[0] } }),
          // #endif
        },
      });
      note.textContent = msg(added ? "noteAdded" : "noteAlreadyAdded");
    })
  );

  const item = el(
    "div",
    { className: "item" },
    thumb,
    el("div", { className: "body" }, title, el("div", { className: "meta" }, ...tags(entry)), el("div", { className: "actions" }, ...buttons, quality, note))
  );
  if (v) {
    item.addEventListener("mouseenter", () => inFrame(v.frameId, highlightVideo, [v.place, true]).catch(() => {}));
    item.addEventListener("mouseleave", () => inFrame(v.frameId, highlightVideo, [v.place, false]).catch(() => {}));
  }
  return item;
}

async function renderVideos() {
  const list = $("videos");
  if (STORE_EDITION && onYouTube(tab.url)) {
    list.replaceChildren(el("div", { className: "empty", textContent: msg("unsupportedYouTube") }));
    return;
  }
  const entries = await collectEntries();
  $("videos-heading").textContent = msg("videosHeadingCount", entries.length);
  list.replaceChildren(...(entries.length ? entries.map(renderEntry) : [el("div", { className: "empty", textContent: msg("noVideos") })]));
  if (entries.every((e) => e.kind === "missing")) await noteNothing(entries.map((e) => e.why).filter(Boolean));
}

// --- When something went wrong ------------------------------------------------------
// After a failed save, or when there is nothing here that could be saved: a text
// about it, to be sent to us by hand (report.js).

const site = off.siteOf(tab.url);
let nothing = null; // what was seen of a page without a video

async function noteNothing(reasons) {
  if (!site) return; // a page of the browser's own
  const { streams = {}, media = {} } = await chrome.storage.session.get(["streams", "media"]);
  const loaded = (lists, kind) => (lists[tab.id] ?? []).map((s) => `${kind} ${hostOf(s.url)}`);
  nothing = {
    page: pageOf(tab.url),
    frames: inspected.filter((f) => f.frameId !== 0).map((f) => hostOf(f.url) || "?"),
    videos: [...inspected.flatMap((f) => f.videos.map((v) => `${hostOf(v.src) || "no address"} ${v.width || 0}x${v.height || 0}`)), ...reasons.map(clean)],
    streams: [...loaded(streams, "stream"), ...loaded(media, "media")],
  };
  await renderReport();
}

const HOUR = 3_600_000;

async function renderReport() {
  // Those of this site. On another one, where the person may be about to tell us, the latest.
  const all = await failures();
  const here = all.filter((one) => site && off.siteOf(one.page) === site);
  const list = here.length || nothing ? here : all.slice(0, 1).filter((one) => Date.now() - one.at < HOUR);
  $("report").hidden = !list.length && !nothing;
  if ($("report").hidden) return;
  const { fullVersionList = [] } = (await navigator.userAgentData?.getHighEntropyValues(["fullVersionList"])) ?? {};
  const edge = fullVersionList.find((one) => one.brand === "Microsoft Edge")?.version ?? "?";
  $("report-what").textContent = nothing ? msg("reportNothing") : msg("reportFailed", off.siteOf(list[0].page) || "?");
  $("report-text").textContent = reportText({ version: chrome.runtime.getManifest().version, build: BUILD, edge }, list, nothing);
}

$("copy").addEventListener("click", async () => {
  const done = await navigator.clipboard.writeText($("report-text").textContent).then(() => true, () => false);
  $("copied").textContent = msg(done ? "noteCopied" : "noteNotCopied");
  if (!done) $("report").querySelector("details").open = true;
});

// --- The button on videos, on or off --------------------------------------------------

function renderSwitches(setting) {
  $("on-everywhere").checked = !setting.everywhere;
  $("on-site").checked = !off.isOff(setting, site);
  $("on-site").disabled = setting.everywhere;
}

async function change(how) {
  await off.store(how(await off.load()));
}

// The store edition has no button on YouTube.
$("site-switch").hidden = !site || (STORE_EDITION && onYouTube(tab.url));
$("site-name").textContent = msg("switchSite", site);
$("on-site").addEventListener("change", (e) => change((setting) => off.withSite(setting, site, e.target.checked)));
$("on-everywhere").addEventListener("change", (e) => change((setting) => ({ ...setting, everywhere: !e.target.checked })));
off.follow(renderSwitches);
renderSwitches(await off.load());

// --- Jobs ------------------------------------------------------------------

const progress = new Map(); // job url -> latest stream-progress message

async function renderJobs() {
  const { queue = [], active = {} } = await chrome.storage.session.get(["queue", "active"]);
  const rows = [
    ...Object.entries(active).map(([key, entry]) => ({ key, job: entry.job, entry })),
    ...queue.map((job) => ({ key: job.url, job, waiting: true })),
  ];
  $("jobs-section").hidden = !rows.length;
  const nodes = [];
  for (const row of rows) {
    const bar = el("div", { className: "bar" }, el("div"));
    const status = el("span", { className: "note" });
    let action = null;
    if (row.waiting) {
      bar.classList.add("waiting");
      status.textContent = msg("statusWaiting");
    } else if (row.entry.live) {
      bar.classList.add("live");
      const p = progress.get(row.key);
      status.textContent = [msg("statusRecording"), formatTime(p?.seconds ?? 0), formatBytes(p?.bytes)].filter(Boolean).join(" · ");
      action = el("button", { className: "stop", textContent: msg("btnStopSave") });
      action.addEventListener("click", () => {
        action.disabled = true;
        chrome.runtime.sendMessage({ type: "stop-live", key: row.key });
      });
    } else if (row.entry.downloadId != null) {
      const [d] = await chrome.downloads.search({ id: row.entry.downloadId });
      const ratio = d?.totalBytes > 0 ? d.bytesReceived / d.totalBytes : 0;
      bar.firstChild.style.width = `${Math.round(ratio * 100)}%`;
      status.textContent = d?.totalBytes > 0 ? `${Math.round(ratio * 100)}%` : msg("statusSaving");
    } else {
      const p = progress.get(row.key);
      bar.firstChild.style.width = `${Math.round((p?.progress ?? 0) * 100)}%`;
      status.textContent = p ? [`${Math.round(p.progress * 100)}%`, formatBytes(p.bytes)].filter(Boolean).join(" · ") : msg("statusPreparing");
    }
    const right = action ? el("div", { className: "actions" }, status, action) : status;
    nodes.push(el("div", { className: "job" }, el("span", { className: "name", textContent: row.job.title, title: row.job.title }), right, bar));
  }
  $("jobs").replaceChildren(...nodes);
}

chrome.runtime.onMessage.addListener((message) => {
  if (message.type === "stream-progress") {
    progress.set(message.key, message);
    renderJobs();
  }
});
chrome.storage.session.onChanged.addListener((changes) => {
  if (changes.active || changes.queue) renderJobs();
});
chrome.storage.local.onChanged.addListener((changes) => changes.failures && renderReport()); // a save has just failed
setInterval(renderJobs, 1000); // file download progress comes from chrome.downloads

renderJobs();
renderReport();
renderVideos().catch((e) => {
  console.error(e);
  noteNothing([String(e)]);
  $("videos").replaceChildren(el("div", { className: "empty", textContent: msg("unavailable") }));
});
