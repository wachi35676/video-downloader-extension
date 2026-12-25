// Media addresses written into the page: the <source>s of a player, attributes
// that players read their settings from (data-src, data-mp4, data-config,
// data-setup …), a download link in the same box, and what the page tells
// search engines about its video.
//
// These are only hints. `by` says where each was found, nearest first; whether
// it really is the clicked video is decided in extension/seen.js.

const MEDIA = /\.(mp4|m4v|webm|mov|ogv|m3u8|mpd)(?=[?#&]|$)/i;
const MAX_FOUND = 100;

const absolute = (value) => {
  try {
    const url = new URL(value.trim(), document.baseURI);
    return /^(https?|blob|data):$/.test(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
};

/** "1080p", "HD", "1920x1080" (or a bare "1080") -> lines; 0 when it does not say. */
export function linesIn(label) {
  const text = String(label ?? "");
  const pair = text.match(/\b(\d{3,4})\s*[x×]\s*(\d{3,4})\b/);
  if (pair) return Math.min(+pair[1], +pair[2]);
  const lines = Number((text.match(/(?<!\d)(\d{3,4})p\d*\b/i) ?? text.match(/^\s*(\d{3,4})\s*$/))?.[1]) || 0;
  if (lines >= 100 && lines <= 4320) return lines;
  return /\b(4k|uhd)\b/i.test(text) ? 2160 : /\bfhd\b/i.test(text) ? 1080 : /\bhd\b/i.test(text) ? 720 : /\bsd\b/i.test(text) ? 480 : 0;
}

const decoded = (text) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text; // "100%.mp4"
  }
};

/** The same from a file's address: ".../clip_720p.mp4", ".../1080/clip.mp4". */
export function linesInAddress(url) {
  const path = decoded(url.replace(/[?#].*/, "")).split("/").slice(-3).join("/");
  const named = path.match(/(?<![a-z\d])(\d{3,4})p(?![a-z])/i) ?? path.match(/(?<!\d)(?:\d{3,4})x(\d{3,4})(?!\d)/i) ?? path.match(/(?:^|[/_.-])(240|360|480|540|576|720|1080|1440|2160)(?=[/_.-])/);
  return Number(named?.[1]) || 0;
}

const LABELS = ["size", "res", "label", "title", "data-quality", "data-res", "data-label", "quality"];
const labelled = (element) => LABELS.reduce((lines, name) => lines || linesIn(element.getAttribute(name)), 0);

// Settings objects: any string that is a media address, with what its
// neighbours say about it.
function* inSettings(root) {
  const stack = [root];
  for (let n = 0; stack.length && n < 5000; n++) {
    const value = stack.pop();
    if (!value || typeof value !== "object") continue;
    for (const [key, child] of Object.entries(value)) {
      if (child && typeof child === "object") stack.push(child);
      if (typeof child !== "string" || child.length > 4000) continue;
      const type = value.type ?? value.mimeType ?? value.mime;
      if (!MEDIA.test(child) && !(/^(src|file|url|contentUrl)$/i.test(key) && /^(https?:)?\/\//.test(child) && /^video\/|mpegurl|dash\+xml/i.test(type ?? ""))) continue;
      yield {
        url: child,
        type: typeof type === "string" ? type : "",
        lines: Number(value.height) || ["label", "quality", "res", "resolution", "size"].reduce((lines, k) => lines || linesIn(typeof value[k] === "object" ? "" : value[k]), 0) || linesIn(key),
      };
    }
  }
}

const json = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const isoSeconds = (value) => {
  const m = String(value ?? "").match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?)?$/i);
  return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0) || null : null;
};

/** What the page tells search engines about its videos (schema.org VideoObject). */
export function describedVideos() {
  const found = [];
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    const stack = [json(script.textContent)];
    for (let n = 0; stack.length && n < 3000; n++) {
      const value = stack.pop();
      if (!value || typeof value !== "object") continue;
      if ([value["@type"]].flat().includes("VideoObject")) {
        const text = (x) => (typeof x === "string" ? x : null);
        found.push({ name: text(value.name), url: text(value.contentUrl), duration: isoSeconds(value.duration), poster: text([value.thumbnailUrl].flat()[0]) });
      }
      stack.push(...Object.values(value).filter((x) => x && typeof x === "object"));
    }
  }
  return found;
}

// What the page says without saying which player it is for: about its video to
// others, and in the settings inside its own scripts (for a player that has
// not asked for anything yet). Read once for all videos of a list.
let read = null;
function onPage() {
  if (read && performance.now() - read.at < 1000) return read.found;
  const found = [];
  for (const v of describedVideos()) found.push({ url: v.url, by: "page", duration: v.duration });
  for (const m of document.querySelectorAll('meta[property="og:video"], meta[property="og:video:url"], meta[property="og:video:secure_url"], meta[name="twitter:player:stream"]')) {
    if (MEDIA.test(m.content)) found.push({ url: m.content, by: "page" });
  }
  for (const script of document.querySelectorAll("script:not([src])")) {
    if (script.textContent.length > 2_000_000) continue;
    for (const [text] of script.textContent.matchAll(/(?:https?:)?(?:\\?\/|\\u002[fF]){2}[^"'`\s<>()]+?\.(?:mp4|m3u8|mpd)(?:\?[^"'`\s<>()]*)?/g)) {
      found.push({ url: text.replace(/\\u002[fF]/g, "/").replace(/\\u0026/g, "&").replace(/&amp;/g, "&").replace(/\\/g, ""), by: "script" });
      if (found.length > 500) break;
    }
  }
  read = { found, at: performance.now() };
  return found;
}

/**
 * @param {HTMLVideoElement} video
 * @param {string} src what it plays now
 * @returns {{ url: string, type: string, lines: number, by: string, duration?: number }[]}
 */
export function addressesNear(video, src) {
  const found = new Map();
  const add = (value, by, { type = "", lines = 0, duration } = {}) => {
    if (typeof value !== "string" || !value || found.size >= MAX_FOUND) return;
    const url = absolute(value);
    if (!url || found.has(url)) return;
    found.set(url, { url, type, lines: lines || linesInAddress(url), by, ...(duration && { duration }) });
  };

  // <source>s count only while the element really plays one of them: an
  // address set by script makes the browser ignore them, and a page that
  // redraws itself may already have written the next video's.
  const sources = [...video.querySelectorAll("source")];
  if (!src || (!video.hasAttribute("src") && sources.some((s) => s.src === src))) {
    for (const s of sources) add(s.getAttribute("src"), "source", { type: s.type, lines: labelled(s) || linesIn(s.media) });
  }
  for (const s of sources) if (!s.src) add(s.dataset.src ?? s.dataset.lazySrc, "attribute", { type: s.type, lines: labelled(s) });

  // Attributes of the player and of the boxes that hold it and no other video.
  // What a box with several says (the settings of a carousel) is about all of them.
  let box = video;
  let alone = true;
  for (let depth = 0; box && depth < 12 && !/^(body|html)$/.test(box.localName); depth++) {
    alone &&= box === video || box.querySelectorAll("video").length < 2;
    for (const { name, value } of box.attributes) {
      if (!name.startsWith("data-") && !(box !== video && /^(src|file|hls|stream|source|video-?src|mp4)$/.test(name))) continue;
      if (value.length > 500_000) continue;
      if (/^\s*[[{]/.test(value)) for (const a of inSettings(json(value))) add(a.url, alone ? "attribute" : "page", a);
      else if (!alone) continue;
      else if (MEDIA.test(value) || (box === video && /^data-(video-?|hd-?|sd-?|lazy-?)?(src|url|mp4|hls)$/.test(name) && /^(https?:)?\/|^blob:|^data:/.test(value))) add(value, "attribute", { lines: linesIn(name) });
    }
    if (alone && depth && depth < 7) for (const a of box.querySelectorAll("a[href]")) if (/\.(mp4|m4v|webm|mov)(?=[?#]|$)/i.test(a.href)) add(a.href, "link", { lines: linesIn(a.textContent) });
    box = box.parentElement ?? (box.getRootNode() instanceof ShadowRoot ? box.getRootNode().host : null);
  }

  for (const { url, by, duration } of onPage()) if (by === "page" || !/^https?:/.test(src)) add(url, by, { duration });
  return [...found.values()];
}
