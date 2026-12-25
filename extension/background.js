// The service worker. Edge stops it when nothing happens and starts it again
// with the next event, so what must last is in chrome.storage.session.
//
//   save.js        clicks on a video's own button and in the popup, until each
//                  has its file; everything about downloads hangs on it
//   capture.js     loads a page once more with a recorder in it, when no other
//                  way led to the video and the person has said yes
//   fresh.js       a new build in the extension's folder, and pages that were
//                  open before the extension was
//   this file      what every tab loads: streams and media files, so that a
//                  player that shows only a blob: address can be saved too

import "./capture.js";
import "./save.js";
import "./fresh.js";
import { isStreamType, isStreamUrl, sameStream } from "./seen.js"; // which stream is whose

// --- Stream detection ---------------------------------------------------
// Players that use MSE expose only a blob: URL, so remember every HLS/DASH
// manifest each tab loads. seen.js finds the one that belongs to a video when
// the user asks for a download.
//
// Players without a manifest (TikTok, bilibili, Instagram, …) fetch whole
// media files piece by piece, by Range header or by byte-range query
// parameters. Those files are remembered too ("media"), with their total
// size; the offscreen document later picks the ones matching the player.
//
// Kept per tab. A page's service worker and shared workers load for all of
// its tabs at once, so the browser names no tab for those: they are kept
// under "workers", with the origin they belong to.

const sessionLocks = {};
// Read-modify-write of one storage.session key, serialized per key.
function withSession(key, fn) {
  const run = (sessionLocks[key] ?? Promise.resolve()).then(async () => {
    const { [key]: value = {} } = await chrome.storage.session.get(key);
    fn(value);
    await chrome.storage.session.set({ [key]: value });
  });
  sessionLocks[key] = run.catch(() => {});
  return run;
}
const withStreams = (fn) => withSession("streams", fn);
const withMedia = (fn) => withSession("media", fn);

// Query parameters some CDNs (Facebook, Instagram) use instead of a Range header.
const BYTE_RANGE_PARAMS = ["bytestart", "byteend", "range"];
// Small enough for a short clip's audio track; segments that slip through are
// dropped later because their length does not match the player's.
const MIN_MEDIA_FILE = 32 * 1024;

function mediaFile(d, type) {
  if (/mpegurl|dash\+xml|mp2t/i.test(type)) return null;
  const url = new URL(d.url);
  const isMedia = /^(video|audio)\//i.test(type) || (/octet-stream/i.test(type) && /\.(mp4|m4s|m4a|m4v|webm)$/i.test(url.pathname));
  if (!isMedia || /\.ts$/i.test(url.pathname)) return null;
  const header = (name) => d.responseHeaders?.find((h) => h.name.toLowerCase() === name)?.value;
  const size = Number(header("content-range")?.split("/")[1]) || (d.statusCode === 200 ? Number(header("content-length")) : 0);
  if (!(size >= MIN_MEDIA_FILE)) return null;
  const inAddress = BYTE_RANGE_PARAMS.filter((p) => url.searchParams.has(p));
  for (const p of inAddress) url.searchParams.delete(p);
  // `ranged`: asked for in parts, so it is a whole film and not one of many pieces.
  return { ...recordOf(d, type), url: url.href, size, ranged: d.statusCode === 206 || inAddress.length > 0 };
}

// `first` and `time` are when it was first and last requested. A frame that
// goes on to another page keeps its frameId but gets another documentId.
const recordOf = (d, type) => ({
  url: d.url,
  frameId: d.frameId,
  documentId: d.documentId,
  initiator: d.initiator,
  type: type.split(";")[0],
  first: d.timeStamp,
  time: d.timeStamp,
});

const MAX_RECORDED = 40;

// Over the limit, what belongs to an earlier page or view goes first. Then
// thin out the biggest host + directory, oldest first: live players (Twitch)
// request each playlist under a fresh URL, and that flood must not push out
// the master playlist requested once.
function trim(list) {
  while (list.length > MAX_RECORDED) {
    const dir = (s) => s.url.replace(/[?#].*/, "").replace(/[^/]*$/, "");
    const old = list.filter((s) => s.old);
    const groups = Map.groupBy(old.length ? old : list, dir);
    const biggest = [...groups.values()].sort((a, b) => b.length - a.length)[0];
    const oldest = biggest.reduce((a, b) => (a.time <= b.time ? a : b));
    list.splice(list.indexOf(oldest), 1);
  }
  return list;
}

chrome.webRequest.onHeadersReceived.addListener(
  (d) => {
    // Without a tab: a worker of a page, or this extension's own downloads.
    const owner = d.tabId >= 0 ? d.tabId : /^https?:/.test(d.initiator ?? "") ? "workers" : null;
    if (owner == null || d.statusCode >= 400) return;
    const type = d.responseHeaders?.find((h) => h.name.toLowerCase() === "content-type")?.value ?? "";
    if (isStreamType(type) || isStreamUrl(d.url)) {
      withStreams((streams) => {
        const list = (streams[owner] ??= []);
        // A refetch, also under a new token (live playlists), is the same
        // stream: keep when it was first requested, take the latest URL.
        const seen = list.find((s) => s.frameId === d.frameId && s.documentId === d.documentId && s.initiator === d.initiator && sameStream(s.url, d.url));
        if (seen) return void Object.assign(seen, { url: d.url, time: d.timeStamp });
        list.push(recordOf(d, type));
        trim(list);
      });
      return;
    }
    const file = mediaFile(d, type);
    if (!file) return;
    withMedia((media) => {
      // Most recently fetched first: the playing video keeps fetching.
      const list = media[owner] ?? [];
      const seen = list.find((m) => m.url === file.url && m.documentId === file.documentId);
      if (seen) Object.assign(file, { first: seen.first, ranged: seen.ranged || file.ranged });
      media[owner] = trim([file, ...list.filter((m) => m !== seen)]);
    });
  },
  { urls: ["<all_urls>"], types: ["xmlhttprequest", "media", "other"] },
  ["responseHeaders"]
);

// Another page, or another view of a single-page app (X, Instagram, …), which
// changes the URL without loading a page: what was first requested before
// that is `old`. The old view's player may go on requesting its stream for a
// moment (Twitch's featured channel); a couple of seconds of slack keeps the
// requests a new view makes just before the change.
//
// Only a mark, because neither event is certain to mean that the video is
// gone: a download link starts a main_frame request too, and long articles
// change the address while a video in them plays. seen.js knows better (each
// player's own clock); the popup hides old streams that no player claims.
function markOld(tabId) {
  const before = Date.now() - 2000;
  const mark = (lists) => {
    for (const s of lists[tabId] ?? []) if (s.first < before) s.old = true;
  };
  withStreams(mark);
  withMedia(mark);
}

chrome.webRequest.onBeforeRequest.addListener((d) => void (d.tabId >= 0 && markOld(d.tabId)), { urls: ["<all_urls>"], types: ["main_frame"] });
chrome.tabs.onUpdated.addListener((tabId, info) => void (info.url && markOld(tabId)));

chrome.tabs.onRemoved.addListener((tabId) => {
  withStreams((streams) => delete streams[tabId]);
  withMedia((media) => delete media[tabId]);
  // #if youtube
  withYouTubeBodies((bodies) => delete bodies[tabId]);
  // #endif
});

// #if youtube
// --- YouTube PO tokens ---------------------------------------------------
// YouTube's own player mints a PO token for the video it plays and sends it
// inside its SABR requests (POST googlevideo.com/videoplayback). Keep the
// latest few request bodies per tab; the offscreen document decodes them and
// reuses that token for the download. Nothing is forged.

let ytLock = Promise.resolve();
function withYouTubeBodies(fn) {
  const run = ytLock.then(async () => {
    const { ytBodies = {} } = await chrome.storage.session.get("ytBodies");
    fn(ytBodies);
    await chrome.storage.session.set({ ytBodies });
  });
  ytLock = run.catch(() => {});
  return run;
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

chrome.webRequest.onBeforeRequest.addListener(
  (d) => {
    const raw = d.requestBody?.raw?.[0]?.bytes;
    if (d.tabId < 0 || d.method !== "POST" || !raw || raw.byteLength > 65536) return;
    const body = toBase64(raw);
    // Kept per page URL (YouTube navigates in place; /@channel/live has no
    // video ID in it).
    chrome.tabs.get(d.tabId).then((tab) => {
      const page = tab.url ?? "";
      if (!/^https:\/\/(www|m)\.youtube\.com\//.test(page)) return;
      withYouTubeBodies((bodies) => {
        const list = (bodies[d.tabId] ?? []).filter((b) => b.page === page);
        list.push({ page, body });
        bodies[d.tabId] = list.slice(-4);
      });
    }, () => {});
  },
  { urls: ["https://*.googlevideo.com/videoplayback*"] },
  ["requestBody"]
);
// #endif

// #if dev
// --- Development bridge --------------------------------------------------
// extension/ only; packaged builds drop it. Pages on localhost drive the
// extension through chrome.runtime.sendMessage(<extension id>, { cmd, ... }),
// so it can be tested in a real, logged-in profile:
//   reload                              reload the extension
//   popup { tabId, click? }             open the popup for a tab, report its list;
//                                       click: { index, button, quality }
//   state { limit?, logs?, tabId? }     queue, active jobs, latest downloads, notifications,
//                                       progress, offscreen devLog() lines, a tab's streams
//   stop { key }                        stop a live recording and save it
//   remove-downloads { ids }            delete test downloads (file and entry)

const devPopups = new Map(); // id -> resolve(result)
const devProgress = {}; // job key -> latest stream-progress message
const devLogs = []; // offscreen devLog() lines and stream failures, newest last

chrome.runtime.onMessageExternal.addListener((m, sender, sendResponse) => {
  (async () => {
    switch (m.cmd) {
      case "reload":
        setTimeout(() => chrome.runtime.reload(), 100);
        return { ok: true };
      case "popup": {
        const id = crypto.randomUUID();
        const params = new URLSearchParams({ tabId: m.tabId, dev: id, click: JSON.stringify(m.click ?? null) });
        const result = new Promise((resolve) => devPopups.set(id, resolve));
        const tab = await chrome.tabs.create({ url: chrome.runtime.getURL(`popup.html?${params}`), active: false });
        const timeout = new Promise((resolve) => setTimeout(() => resolve({ error: "popup timeout" }), 60_000));
        const out = await Promise.race([result, timeout]);
        devPopups.delete(id);
        chrome.tabs.remove(tab.id).catch(() => {});
        return out;
      }
      case "state": {
        const downloads = await chrome.downloads.search({ orderBy: ["-startTime"], limit: m.limit ?? 10 });
        return {
          ...(await chrome.storage.session.get(["queue", "active"])),
          downloads: downloads.map((d) => ({ id: d.id, state: d.state, error: d.error, filename: d.filename, mime: d.mime, bytes: d.bytesReceived })),
          notifications: await chrome.notifications.getAll(),
          progress: devProgress,
          logs: devLogs.slice(-(m.logs ?? 20)),
          // A tab's recorded manifests and media files: [age in s, frame, host + path].
          ...(m.tabId != null && {
            streams: await Promise.all(
              ["streams", "media"].map(async (key) =>
                ((await chrome.storage.session.get(key))[key]?.[m.tabId] ?? []).map((s) => {
                  const u = new URL(s.url);
                  return [Math.round((Date.now() - s.time) / 1000), s.frameId, u.host + u.pathname.slice(0, 60)];
                })
              )
            ),
          }),
        };
      }
      case "stop":
        await chrome.runtime.sendMessage({ target: "offscreen", type: "stop", key: m.key }).catch(() => {});
        return { ok: true };
      case "refetch": {
        // Fetch a tab's recorded streams whose URL contains m.match: status and start.
        const { streams = {} } = await chrome.storage.session.get("streams");
        const hits = (streams[m.tabId] ?? []).filter((s) => s.url.includes(m.match));
        return Promise.all(
          hits.map(async (s) => {
            const res = await fetch(s.url, { credentials: "include" }).catch((e) => ({ status: String(e) }));
            const text = res.text ? await res.text() : "";
            return { age: Math.round((Date.now() - s.time) / 1000), status: res.status, start: text.slice(0, 160) };
          })
        );
      }
      case "remove-downloads":
        for (const id of m.ids) {
          await chrome.downloads.removeFile(id).catch(() => {});
          await chrome.downloads.erase({ id });
        }
        return { ok: true };
      default:
        return { error: `unknown cmd ${m.cmd}` };
    }
  })().then(sendResponse, (e) => sendResponse({ error: String(e) }));
  return true;
});

chrome.runtime.onMessage.addListener((m) => {
  if (m.type === "stream-progress") devProgress[m.key] = { progress: m.progress, seconds: Math.round(m.seconds), bytes: m.bytes };
  if (m.type === "dev-log") devLogs.push(m.text);
  if (m.type === "stream-failed") devLogs.push(`failed: ${JSON.stringify(m.error)}`);
  if (devLogs.length > 200) devLogs.splice(0, devLogs.length - 200);
  if (m.type === "dev-popup") devPopups.get(m.id)?.(m.result);
});
// #endif
