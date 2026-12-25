// Functions that seen.js runs inside a page's frame, only after somebody asked
// for a video. chrome.scripting copies each one over by its text, so none may
// use anything from outside itself. They only read: nothing here changes the
// page. Most run in the extension's own world, where the page cannot see them;
// those marked MAIN need the page's own.
//
// What they ask the network for ends in "#t=0": the server never sees that, but
// background.js and src/button/inspect.js do, and do not take it for something
// the page's player asked for. (An ordinary way to say "from the start".)

/** Runs one of these in a frame. Null when the frame is gone, refuses, or takes too long. */
export async function run({ tabId, frameId }, func, args = [], { world = "ISOLATED", limit = 10_000 } = {}) {
  const call = chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, func, args, world, injectImmediately: true });
  let timer;
  const late = new Promise((resolve) => (timer = setTimeout(resolve, limit, null)));
  const results = await Promise.race([call, late]).catch(() => null);
  clearTimeout(timer);
  return results?.[0]?.result ?? null;
}

/**
 * Manifests as the page itself got them, from the browser's cache: that costs
 * no second request, and it works for addresses that are good for one only.
 * With `again` it asks the server anew instead, to see whether it would answer.
 * Null for a refusal, "" for a server that does not answer at all. In the
 * page's own world the mark is left out: a service worker of the page would see it.
 */
export async function readTexts(urls, { again = false, mark = "#t=0" } = {}) {
  const get = async (url, credentials) => {
    try {
      const res = await fetch(url.replace(/#.*/s, "") + mark, { cache: again ? "no-store" : "force-cache", credentials, signal: AbortSignal.timeout(6000) });
      return res.ok ? (await res.text()).slice(0, 16_000_000) : null; // (two hours with signed addresses: 5 MB)
    } catch (e) {
      return e.name === "TimeoutError" ? "" : null; // it says nothing, and will not to anybody else
    }
  };
  return Promise.all(urls.map(async (url) => (await get(url, "same-origin")) ?? (await get(url, "include"))));
}

/**
 * What is behind a blob: address: the data the page holds, or null for a
 * MediaSource, which cannot be read back.
 */
export async function openBlob(url) {
  try {
    const res = await fetch(url);
    const reader = res.body.getReader();
    const { value } = await reader.read();
    reader.cancel();
    const head = new TextDecoder("latin1").decode(value.subarray(0, 64));
    if (/^\s*(#EXTM3U|<\?xml|<MPD)/.test(head)) return { text: await (await fetch(url)).text() };
    const type =
      head.slice(4, 8) === "ftyp"
        ? head.slice(8, 10) === "qt"
          ? "video/quicktime"
          : "video/mp4"
        : head.startsWith("\x1aE\xdf\xa3")
          ? "video/webm"
          : head.startsWith("OggS")
            ? "video/ogg"
            : (res.headers.get("content-type") ?? "");
    return { type, size: Number(res.headers.get("content-length")) || 0 };
  } catch {
    return null;
  }
}

/** Length and picture size of files, found out the way any player does: by loading their start. */
export async function measure(urls, limit) {
  const one = (url) =>
    new Promise((resolve) => {
      const video = document.createElement("video");
      const done = (answer) => {
        clearTimeout(timer);
        video.onloadedmetadata = video.onerror = null;
        video.removeAttribute("src");
        video.load();
        resolve(answer);
      };
      const timer = setTimeout(done, limit, null);
      video.preload = "metadata";
      video.muted = true;
      video.onloadedmetadata = () => done({ duration: Number.isFinite(video.duration) ? video.duration : null, width: video.videoWidth, height: video.videoHeight });
      video.onerror = () => done(null);
      video.src = url.startsWith("http") ? url.replace(/#.*/s, "") + "#t=0" : url;
    });
  return Promise.all(urls.map(one));
}

/** Manifests that came wrapped in something else: in JSON, or as text of any type. */
export async function findInside(urls) {
  const found = [];
  const whole = (t) => /^\s*(#EXTM3U|(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<MPD[\s>])/.test(t.slice(0, 2000));
  const unpack = (value) => {
    if (value.length < 20) return null;
    if (whole(value)) return value;
    try {
      const data = value.match(/^data:([^,]{0,120}),/)?.[1];
      const body = data != null && /mpegurl|dash\+xml/i.test(data) ? value.slice(value.indexOf(",") + 1) : value;
      const packed = data != null ? /;base64$/i.test(data) : /^(I0VYVE0z|PE1QR|PD94bW)[\w+/=\s-]+$/.test(value);
      const text = packed ? atob(body.replace(/-/g, "+").replace(/_/g, "/")) : data != null ? decodeURIComponent(body) : "";
      return whole(text) ? text : null;
    } catch {
      return null;
    }
  };
  const look = async (url) => {
    const res = await fetch(url.startsWith("http") ? url.replace(/#.*/s, "") + "#t=0" : url, { cache: "force-cache", signal: AbortSignal.timeout(5000) });
    const text = res.ok ? await res.text() : "";
    if (text.length > 16_000_000) return;
    const all = unpack(text);
    if (all) return void found.push({ from: url, text: all, whole: true });
    const stack = [JSON.parse(text)];
    for (let n = 0; stack.length && n < 50_000 && found.length < 20; n++) {
      const value = stack.pop();
      if (typeof value === "string") {
        const inside = unpack(value);
        if (inside) found.push({ from: url, text: inside });
      } else if (value && typeof value === "object") stack.push(...Object.values(value));
    }
  };
  await Promise.all(urls.map((url) => look(url).catch(() => {})));
  return found;
}

/**
 * MAIN. What the page's own player says it plays in this element. No list of
 * players: any object that holds this very <video> and an address counts
 * (hls.js, dash.js, Shaka, Plyr, Bitmovin …). Looked for on the element and the
 * boxes around it, in the React or Vue component that drew it, and among the
 * page's globals. JW Player and Video.js keep theirs behind functions.
 */
export function askPlayers(path, src) {
  let root = document;
  let video = null;
  for (let i = 0; path && i < path.length; i += 2) {
    video = root?.querySelectorAll(path[i + 1])[path[i]];
    root = video?.shadowRoot;
  }
  if (!video || (/^(https?|blob):/.test(src) && src !== "blob:srcObject" && (video.currentSrc || video.src) !== src)) return null;

  const until = performance.now() + 200;
  const found = new Map();
  const quietly = (f) => {
    try {
      return f();
    } catch {}
  };
  const own = (object, key) => quietly(() => Object.getOwnPropertyDescriptor(object, key)?.value);
  const linesIn = (more) => Number(own(more, "height")) || Number(String(own(more, "label") ?? own(more, "quality") ?? own(more, "size") ?? "").match(/(\d{3,4})/)?.[1]) || 0;
  const add = (value, more = {}, depth = 0) => {
    if (typeof value === "string") {
      if (value.length > 3_000_000 || !/^(https?:|\/|blob:|data:[^,]*(mpegurl|dash))/i.test(value)) return;
      const url = quietly(() => new URL(value, document.baseURI).href);
      if (url && !found.has(url)) found.set(url, { url, type: String(own(more, "type") ?? own(more, "mimeType") ?? ""), lines: linesIn(more) });
    } else if (Array.isArray(value) && depth < 3) value.slice(0, 30).forEach((v) => add(v, {}, depth + 1));
    else if (value && typeof value === "object" && depth < 3) for (const key of ["src", "file", "url", "sources", "allSources"]) if (own(value, key)) add(own(value, key), value, depth + 1);
  };

  // JW Player, Video.js (Brightcove, Kaltura and others are built on it).
  for (let box = video; box; box = box.parentElement ?? box.getRootNode().host) {
    const jw = box.classList?.contains("jwplayer") && quietly(() => window.jwplayer(box.id || box));
    if (jw) add(quietly(() => jw.getPlaylistItem()));
    const vjs = quietly(() => box.player);
    if (typeof quietly(() => vjs.currentSources) === "function") {
      add(quietly(() => vjs.currentSources()));
      add(quietly(() => vjs.currentSource()));
    }
  }

  const seen = new Set();
  const queue = [];
  const plan = (value, depth) => {
    if (!value || typeof value !== "object" || seen.has(value) || seen.size > 8000) return;
    if (value instanceof Node || value === window || ArrayBuffer.isView(value) || value instanceof ArrayBuffer || value instanceof Promise) return;
    seen.add(value);
    queue.push([value, depth]);
  };
  const isFunction = (object, key) => typeof quietly(() => object[key]) === "function";
  const visit = ([object, depth]) => {
    let holds = false;
    const keys = Array.isArray(object) ? [...object.keys()].slice(0, 60) : (quietly(() => Reflect.ownKeys(object).slice(0, 400)) ?? []);
    for (const key of keys) {
      const value = own(object, key);
      if (value === video) holds = true;
      else if (depth > 0) plan(value, depth - 1);
    }
    if (depth > 0 && (object instanceof Map || object instanceof Set)) for (const value of [...object.values()].slice(0, 60)) plan(value, depth - 1);
    for (const getter of ["getVideoElement", "getMediaElement"]) if (!holds && isFunction(object, getter)) holds = quietly(() => object[getter]()) === video;
    if (!holds) return;
    for (const getter of ["getSource", "getAssetUri", "getSrc"]) if (isFunction(object, getter)) add(quietly(() => object[getter]()));
    for (const key of ["url", "_url", "src", "_src", "source", "_source", "sources", "file", "currentSrc", "manifestUrl", "hlsUrl"]) add(own(object, key) ?? (/^(url|src|source)$/.test(key) ? quietly(() => object[key]) : undefined));
  };
  const drain = () => {
    while (queue.length && performance.now() < until) visit(queue.shift());
    queue.length = 0;
  };

  const isMedia = (value) => /\.(m3u8|mpd|mp4|webm|m4v|mov)\b/i.test(quietly(() => JSON.stringify(value)) ?? "");
  let steps = 0;
  for (let box = video; box && steps < 14; box = box.parentElement ?? box.getRootNode().host, steps++) {
    if (box !== video && box.querySelectorAll?.("video").length > 1) break;
    for (const key of Reflect.ownKeys(box)) {
      const value = own(box, key);
      if (typeof key === "string" && /^__reactFiber\$|^__reactInternalInstance\$/.test(key)) {
        for (let fiber = value, n = 0; box === video && fiber && n < 25; fiber = fiber.return, n++) {
          for (let hook = fiber.memoizedState, i = 0; hook && typeof hook === "object" && i < 40; hook = hook.next, i++) plan(hook.memoizedState, 2);
          plan(fiber.stateNode instanceof Node ? null : fiber.stateNode, 2);
          // Settings of a component count when they look like media: "url" may be a page.
          if (n < 8) for (const name of ["src", "url", "source", "sources", "hlsUrl", "videoUrl", "streamUrl", "manifestUrl"]) if (isMedia(own(fiber.memoizedProps, name))) add(own(fiber.memoizedProps, name));
        }
      } else if (key === "__vueParentComponent") {
        for (let c = value, n = 0; c && n < 8; c = c.parent, n++) for (const part of [c.setupState, c.data, c.ctx, c.refs]) plan(part, 2);
      } else if (key === "__vue__") {
        for (let c = value, n = 0; c && n < 8; c = c.$parent, n++) for (const part of [c._data, c]) plan(part, 2);
      } else if (typeof key !== "string" || !key.startsWith("__")) plan(value, 4);
    }
  }
  drain();
  if (!found.size) {
    for (const key of Object.getOwnPropertyNames(window)) {
      const value = own(window, key);
      plan(value, 3);
      // Libraries that keep a list of their players (videojs.players, Player.instances).
      if (typeof value === "function") for (const list of ["players", "instances"]) plan(own(value, list), 3);
    }
    drain();
  }
  return [...found.values()].filter((f) => f.url !== src).slice(0, 40);
}

// --- Reading a whole film in the page ---------------------------------------------

/** MAIN. The bytes from `from` on, at least `step` of them unless the film ends. */
export async function readPart(url, from, step) {
  const parts = [];
  let size = 0;
  let total = null;
  let type = "";
  try {
    while (size < step && (total == null || from + size < total)) {
      const res = await fetch(url, { headers: { Range: `bytes=${from + size}-` } });
      type = res.headers.get("content-type") ?? "";
      if (!res.ok || /^text\/|json/.test(type)) return null;
      const range = res.headers.get("content-range")?.match(/bytes (\d+)-\d+\/(\d+)/);
      if (res.status === 206 ? Number(range?.[1]) !== from + size : from + size > 0) return null; // not the part asked for
      const blob = await res.blob();
      if (!blob.size) return null;
      parts.push(blob);
      size += blob.size;
      total = range ? Number(range[2]) : size;
    }
    return { blob: URL.createObjectURL(new Blob(parts, { type })), size, total, type };
  } catch {
    return null;
  }
}

/**
 * Keeps a part in the extension's own world, out of the page's sight. Of the
 * first one it gives the beginning back (base64), to see what kind of file it is.
 */
export async function keepPart(id, url) {
  try {
    const blob = await (await fetch(url)).blob();
    URL.revokeObjectURL(url);
    const parts = ((globalThis.videoButtonParts ??= {})[id] ??= []);
    parts.push(blob);
    const start = parts.length > 1 ? [] : new Uint8Array(await blob.slice(0, 64 * 1024).arrayBuffer());
    return { start: btoa(Array.from(start, (byte) => String.fromCharCode(byte)).join("")) };
  } catch {
    return null;
  }
}

/** Lets go of them. */
export function dropParts(id) {
  delete globalThis.videoButtonParts?.[id];
}

/** One blob: address for all parts, for a download that starts right away. */
export function joinParts(id, type) {
  const parts = globalThis.videoButtonParts?.[id];
  if (!parts) return null;
  delete globalThis.videoButtonParts[id];
  const url = URL.createObjectURL(new Blob(parts, { type }));
  setTimeout(() => URL.revokeObjectURL(url), 300_000);
  return url;
}
