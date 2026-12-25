// The surroundings of the hidden copy of a page.
//
// The copy sits in a frame of the extension's offscreen document, which is
// never painted. So the browser never calls requestAnimationFrame there, never
// says what is in view, and a player that waits for either waits for ever.
// The first part stands in for that. The rest keeps the copy to itself: it
// must not be heard, and must not change what the site remembers about the
// person (volume, position, "watching in another tab").
//
// All of this only ever runs in the hidden copy, never in a page somebody
// looks at.

import { after, afterSet } from "./record.js";

const own = (object, name) => Object.getOwnPropertyDescriptor(object, name);
const later = window.setTimeout.bind(window); // before the page wraps it

export function setTheStage({ h264Only = false, cookies = null, referrer = null } = {}) {
  standInForPainting();
  standInForLooking();
  const silent = silence();
  if (h264Only) offerOnlyH264();
  leaveNoTrace(cookies);
  if (referrer != null) Object.defineProperty(Document.prototype, "referrer", { ...own(Document.prototype, "referrer"), get: () => referrer });
  document.hasFocus = () => true;
  return silent;
}

// --- Painting ------------------------------------------------------------------

const FRAME = 33; // ms; half the usual rate is plenty for a page nobody sees

function standInForPainting() {
  let id = 0;
  let due = 0;
  let waiting = new Map();
  let running = new Map();
  const frame = () => {
    due = 0;
    [running, waiting] = [waiting, new Map()];
    const now = performance.now();
    for (const [n, callback] of running) {
      running.delete(n);
      try {
        callback(now);
      } catch (e) {
        reportError(e);
      }
    }
  };
  window.requestAnimationFrame = (callback) => {
    waiting.set(++id, callback);
    due ||= later(frame, FRAME);
    return id;
  };
  window.cancelAnimationFrame = (n) => {
    waiting.delete(n);
    running.delete(n);
  };

  const video = HTMLVideoElement.prototype;
  if (!video.requestVideoFrameCallback) return;
  const asked = new Map();
  video.requestVideoFrameCallback = function (callback) {
    const n = ++id;
    const before = this.currentTime;
    const look = () => {
      if (this.currentTime === before) return void asked.set(n, later(look, FRAME));
      asked.delete(n);
      const now = performance.now();
      callback(now, { presentationTime: now, expectedDisplayTime: now, width: this.videoWidth, height: this.videoHeight, mediaTime: this.currentTime, presentedFrames: n });
    };
    asked.set(n, later(look, FRAME));
    return n;
  };
  video.cancelVideoFrameCallback = (n) => {
    clearTimeout(asked.get(n));
    asked.delete(n);
  };
}

// --- What is in view, and how big it is ------------------------------------------

const LOOK = 200; // ms

function standInForLooking() {
  const observers = new Set();
  let due = 0;
  const look = () => {
    due = 0;
    // A frame that is only loaded when it comes into view never would be.
    for (const frame of document.querySelectorAll("iframe[loading=lazy]")) frame.loading = "eager";
    for (const observer of observers) observer.check();
    if (observers.size) due = later(look, LOOK);
  };
  const soon = () => {
    clearTimeout(due);
    due = later(look, 0);
  };

  class Observer {
    #callback;
    #targets = new Map(); // element -> what was last reported
    constructor(callback) {
      if (typeof callback !== "function") throw new TypeError("parameter 1 is not of type 'Function'.");
      this.#callback = callback;
      Object.defineProperty(this, "check", { value: () => this.#check() });
    }
    observe(target) {
      if (!this.#targets.has(target)) this.#targets.set(target, null);
      observers.add(this);
      soon();
    }
    unobserve(target) {
      this.#targets.delete(target);
    }
    disconnect() {
      this.#targets.clear();
      observers.delete(this);
    }
    takeRecords() {
      return [];
    }
    #check() {
      const entries = [];
      for (const [target, last] of this.#targets) {
        const { state, entry } = this._measure(target);
        if (state === last) continue;
        this.#targets.set(target, state);
        entries.push(entry());
      }
      if (!entries.length) return;
      try {
        this.#callback.call(this, entries, this);
      } catch (e) {
        reportError(e);
      }
    }
  }

  window.IntersectionObserver = class IntersectionObserver extends Observer {
    #margin;
    constructor(callback, { root = null, rootMargin = "0px", threshold = 0 } = {}) {
      super(callback);
      this.root = root;
      this.rootMargin = rootMargin || "0px";
      this.thresholds = [threshold].flat().map(Number).sort((a, b) => a - b);
      const [top, right = top, bottom = top, left = right] = this.rootMargin.trim().split(/\s+/);
      this.#margin = { top, right, bottom, left };
    }
    _measure(target) {
      const r = target.getBoundingClientRect();
      const view = this.root?.getBoundingClientRect?.() ?? new DOMRect(0, 0, innerWidth, innerHeight);
      const px = (value, whole) => (value.endsWith("%") ? (parseFloat(value) / 100) * whole : parseFloat(value)) || 0;
      const left = Math.max(r.left, view.left - px(this.#margin.left, view.width));
      const right = Math.min(r.right, view.right + px(this.#margin.right, view.width));
      const top = Math.max(r.top, view.top - px(this.#margin.top, view.height));
      const bottom = Math.min(r.bottom, view.bottom + px(this.#margin.bottom, view.height));
      const isIntersecting = right >= left && bottom >= top && target.getClientRects().length > 0;
      const area = r.width * r.height;
      const ratio = !isIntersecting ? 0 : area ? ((right - left) * (bottom - top)) / area : 1;
      return {
        state: `${isIntersecting} ${this.thresholds.filter((t) => ratio >= t).length}`,
        entry: () => ({
          target,
          time: performance.now(),
          isIntersecting,
          isVisible: isIntersecting,
          intersectionRatio: ratio,
          boundingClientRect: r,
          intersectionRect: isIntersecting ? new DOMRect(left, top, right - left, bottom - top) : new DOMRect(),
          rootBounds: view,
        }),
      };
    }
  };

  window.ResizeObserver = class ResizeObserver extends Observer {
    _measure(target) {
      const r = target.getBoundingClientRect();
      const style = getComputedStyle(target);
      const sum = (...names) => names.reduce((all, name) => all + (parseFloat(style[name]) || 0), 0);
      const width = Math.max(0, r.width - sum("paddingLeft", "paddingRight", "borderLeftWidth", "borderRightWidth"));
      const height = Math.max(0, r.height - sum("paddingTop", "paddingBottom", "borderTopWidth", "borderBottomWidth"));
      const size = (w, h) => [{ inlineSize: w, blockSize: h }];
      return {
        state: `${width} ${height}`,
        entry: () => ({
          target,
          contentRect: new DOMRect(parseFloat(style.paddingLeft) || 0, parseFloat(style.paddingTop) || 0, width, height),
          contentBoxSize: size(width, height),
          borderBoxSize: size(r.width, r.height),
          devicePixelContentBoxSize: size(width * devicePixelRatio, height * devicePixelRatio),
        }),
      };
    }
  };
  soon();
}

// --- Silence -------------------------------------------------------------------

/**
 * Nothing in the copy is ever heard, and the page does not know: it reads back
 * the volume it set. The speed we play at is hidden from it in the same way.
 * @returns {{ rate(video: HTMLMediaElement, value: number): void }}
 */
function silence() {
  const media = HTMLMediaElement.prototype;
  const muted = own(media, "muted");
  const rate = own(media, "playbackRate");
  const said = new WeakMap(); // element -> what the page believes
  const belief = (element) => said.get(element) ?? (said.set(element, {}), said.get(element));
  const mute = (element) => {
    if (muted.get.call(element)) return;
    belief(element).muted ??= false;
    muted.set.call(element, true);
  };
  Object.defineProperty(media, "muted", {
    ...muted,
    get() {
      return said.get(this)?.muted ?? muted.get.call(this);
    },
    set(value) {
      belief(this).muted = !!value;
      muted.set.call(this, true);
      later(() => this.dispatchEvent(new Event("volumechange")), 0);
    },
  });
  Object.defineProperty(media, "playbackRate", {
    ...rate,
    get() {
      return said.get(this)?.rate ?? rate.get.call(this);
    },
    set(value) {
      rate.set.call(this, value);
      delete belief(this).rate;
    },
  });
  media.play = new Proxy(media.play, {
    apply(target, self, args) {
      if (self instanceof HTMLMediaElement) mute(self);
      return Reflect.apply(target, self, args);
    },
  });
  afterSet(media, "src", (element) => mute(element));
  afterSet(media, "srcObject", (element) => mute(element));
  for (const type of ["loadstart", "play", "playing", "volumechange"]) {
    window.addEventListener(type, (e) => e.target instanceof HTMLMediaElement && mute(e.target), true);
  }
  // Sound that does not come from a media element.
  if (window.AudioContext) {
    window.AudioContext = new Proxy(window.AudioContext, {
      construct: (target, [options], self) => Reflect.construct(target, [{ ...options, sinkId: { type: "none" } }], self),
    });
  }
  if (window.speechSynthesis) speechSynthesis.speak = () => {};

  return {
    rate(video, value) {
      if (rate.get.call(video) === value) return;
      belief(video).rate ??= rate.get.call(video);
      const hide = (e) => e.stopImmediatePropagation();
      window.addEventListener("ratechange", hide, { capture: true, once: true });
      rate.set.call(video, value);
    },
  };
}

// --- H.264 and AAC, if the site has them -------------------------------------------

/**
 * The file is for sending to people, and chat apps play H.264 and AAC. Many
 * sites pick VP9, AV1 or HEVC when the browser says it can play them, so here
 * it says no.
 */
function offerOnlyH264() {
  const refused = (type) => /\b(vp0?[89]\b|vp09|av01|hev1|hvc1|dvh1|dvhe|dvav|dva1|opus|vorbis|flac|ec-3|ac-3|ac-4)/i.test(String(type));
  const instead = (object, name, no) => {
    const own = object?.[name];
    if (typeof own !== "function") return;
    object[name] = new Proxy(own, { apply: (target, self, args) => (refused(args[0]) ? no : Reflect.apply(target, self, args)) });
  };
  instead(MediaSource, "isTypeSupported", false);
  instead(HTMLMediaElement.prototype, "canPlayType", "");
  const capabilities = window.MediaCapabilities?.prototype;
  if (!capabilities) return;
  capabilities.decodingInfo = new Proxy(capabilities.decodingInfo, {
    apply(target, self, args) {
      const { video, audio } = args[0] ?? {};
      if (refused(video?.contentType ?? "") || refused(audio?.contentType ?? "")) return Promise.resolve({ supported: false, smooth: false, powerEfficient: false, configuration: args[0] });
      return Reflect.apply(target, self, args);
    },
  });
}

// --- No traces -------------------------------------------------------------------

/**
 * The copy sees the site's memory as the person's page does, but what it
 * writes is gone with it. Otherwise the site would remember "muted" and the
 * wrong position, and other tabs would hear that a video plays elsewhere.
 */
function leaveNoTrace(cookies) {
  for (const name of ["localStorage", "sessionStorage"]) {
    let real;
    try {
      real = window[name];
    } catch {
      continue; // not allowed here; the page gets the same error
    }
    if (!real) continue;
    const kept = memory(Object.entries(real));
    Object.defineProperty(window, name, { configurable: true, enumerable: true, get: () => kept });
  }

  // Script in a frame inside an extension page sees only some of the cookies
  // that its requests carry.
  const jar = new Map();
  const put = (text) => {
    const [pair, ...rest] = String(text).split(";");
    const at = pair.indexOf("=");
    const name = pair.slice(0, Math.max(at, 0)).trim();
    const gone = rest.some((r) => /^\s*max-age\s*=\s*(-|0\s*$)/i.test(r) || (/^\s*expires\s*=/i.test(r) && Date.parse(r.split("=")[1]) < Date.now()));
    if (gone) jar.delete(name);
    else jar.set(name, pair.slice(at + 1).trim());
  };
  const cookie = own(Document.prototype, "cookie");
  if (cookie) {
    for (const pair of (cookies ?? cookie.get.call(document)).split("; ")) if (pair) put(pair);
    Object.defineProperty(Document.prototype, "cookie", {
      ...cookie,
      get: () => Array.from(jar, ([name, value]) => (name ? `${name}=${value}` : value)).join("; "),
      set: put,
    });
  }

  if (window.BroadcastChannel) {
    window.BroadcastChannel = new Proxy(window.BroadcastChannel, {
      construct: (target, [name], self) => Reflect.construct(target, [`${name} (copy)`], self),
    });
  }
}

/** An object that behaves like localStorage and forgets everything. */
function memory(entries) {
  const items = new Map(entries.map(([key, value]) => [key, String(value)]));
  const methods = {
    getItem: (key) => items.get(String(key)) ?? null,
    setItem: (key, value) => void items.set(String(key), String(value)),
    removeItem: (key) => void items.delete(String(key)),
    clear: () => items.clear(),
    key: (n) => [...items.keys()][n] ?? null,
  };
  return new Proxy(Object.create(Storage.prototype), {
    get: (_, key) => (key === "length" ? items.size : (methods[key] ?? (typeof key === "symbol" ? Storage.prototype[key] : items.get(key)))),
    set: (_, key, value) => (items.set(String(key), String(value)), true),
    has: (_, key) => items.has(key) || key in methods || key === "length",
    deleteProperty: (_, key) => (items.delete(key), true),
    ownKeys: () => [...items.keys()],
    getOwnPropertyDescriptor: (_, key) => (items.has(key) ? { value: items.get(key), writable: true, enumerable: true, configurable: true } : undefined),
  });
}

export { after };
