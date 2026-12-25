// A name for a video, for its file: the video's own label, the caption or
// heading next to it when the page shows several, else the page's headline.
// Always without the site's name.

const clean = (text) => text?.replace(/\s+/g, " ").trim().slice(0, 150) || null;
const letters = (text) => (text ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

// Player UIs label their containers ("Video Player", "Playing in
// picture-in-picture"), so container labels are never used and such generic
// labels on the <video> itself are ignored.
const GENERIC =
  /^(untitled|video|videos|video \d+|video player|embedded video|html5 video|player|media|movie|clip|live|play|pause|stop|mute|unmute|replay|watch|play video|pause video|watch video|video thumbnail|click to play|loading|index|home|embed|iframe|stream|background|hero|動画|動画プレーヤー|プレーヤー|埋め込み動画)\W*$|\bplayer\W*$|\b(video|embed(ded)?|media|stream) (player|iframe|frame)\b|picture-in-picture|^playing\b|^(jw|video\.?js|brightcove|kaltura|dailymotion|vimeo|wistia|vidyard|cloudflare|bunny)\b[\w .]*(player|stream|embed)\b/i;

const label = (text) => {
  const t = clean(text);
  return t && t.length > 1 && !GENERIC.test(t) && !/^(https?:)?\/\//.test(t) ? t : null;
};

const meta = (name) => clean(document.querySelector(`meta[property="${name}"], meta[name="${name}"]`)?.content);

// What this site calls itself. Many say it nowhere but in the tab's title,
// after the headline: "Five minute bread | The Baker's Notebook".
function siteNames() {
  const host = location.hostname.replace(/^www\d*\./, "").split(".");
  const short = host.length > 2 && host.at(-2).length <= 3 ? host.at(-3) : host.at(-2); // bbc.co.uk
  const heads = document.querySelectorAll("h1");
  const added = afterHeadline(document.title, [meta("og:title"), meta("twitter:title"), heads.length === 1 ? heads[0].textContent : null]);
  return [meta("og:site_name"), meta("application-name"), added, short, host.join(".")].filter(Boolean).map(letters).filter((n) => n.length > 1);
}

/** What `title` has after one of these headlines and a mark, or null. */
export function afterHeadline(title, headlines) {
  const all = clean(title) ?? "";
  for (const headline of headlines.map(clean)) {
    if (!headline || headline.length < 4 || !all.startsWith(headline)) continue;
    const added = all.slice(headline.length).match(/^\s*[-|–—:·•»›]\s*(.+)$/)?.[1];
    if (added && added.split(" ").length <= 6) return added;
  }
  return null;
}

const EXTRA_SITES = /^(哔哩哔哩|ニコニコ動画)$/;

/** A title without an unread count, "… | Site", "Site - …" and "… on Site". */
export function siteless(title, names = siteNames()) {
  let t = clean(title?.replace(/^\s*\(\d+\+?\)\s*/, ""));
  if (!t) return null;
  const is = (part) => names.includes(letters(part)) || EXTRA_SITES.test(part.trim());
  // "CNN Politics", "BBC News": the site's name with a word or two around it.
  const about = (part) => is(part) || (part.trim().split(/\s+/).length <= 4 && names.some((n) => n.length > 2 && letters(part).includes(n)));
  for (let i = 0; i < 3; i++) {
    const on = i === 0 && t.match(/^(.+?) on (\S+)$/);
    const end = t.match(/^(.+?)\s*[-|_–—:･・/·•»›]\s*([^-|_–—:･・/·•»›]+)$/);
    const start = t.match(/^([^-|–—:·•»›]+?)\s*[-|–—:·•»›]\s+(.+)$/);
    if (on && is(on[2])) t = on[1];
    else if (end && about(end[2])) t = end[1];
    else if (start && is(start[1])) t = start[2];
    else break;
  }
  t = t.replace(/^Watch\s+["“](.+)["”]$/, "$1");
  return is(t) ? null : clean(t);
}

// The page's headline. Pages that replace their content in place (Twitch)
// leave the og: tags of the first page they showed; og:url then names another
// page, and the tab's title is the current one. That is also the better one
// where a headline of the page says the same (Pinterest), and where the og:
// tags only say whose post it is (Tumblr).
function headline(names) {
  const path = (url) => {
    try {
      return new URL(url, location.href).pathname.replace(/\/$/, "");
    } catch {
      return null;
    }
  };
  const at = document.querySelector('meta[property="og:url"]')?.content;
  const og = !at || path(at) === path(location.href) ? label(siteless(meta("og:title"), names)) : null;
  const tab = label(siteless(document.title, names));
  const heads = [...document.querySelectorAll("h1")];
  const shown = tab && heads.some((h) => letters(h.textContent) === letters(tab));
  const vague = /^(post|video|photo|clip|reel) by\b/i.test(og ?? "");
  return ((shown || vague) && tab) || (og ?? tab ?? (heads.length === 1 ? label(heads[0].textContent) : null));
}

const big = (r) => r.width > 100 && r.height > 60;
const covers = (a, b) => {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return w > 0 && h > 0 && (w * h) / Math.min(a.width * a.height, b.width * b.height) > 0.5;
};

const CAPTIONS = "figcaption, h1, h2, h3, h4, h5, h6, [data-e2e='video-desc'], [itemprop='name'], [class*='title' i]:not(script, style, svg *), [class*='caption' i]:not(script, style, track)";
const CONTROLS = "button, [role='button'], [role='slider'], [role='menu'], [class*='control' i], [class*='tooltip' i], [class^='vjs-'], [class^='jw-'], [class^='plyr__']";

// The caption or heading that goes with `element` (a video, or the frame one
// is in), among others like it (`rivals`).
function captionOf(element, rivals) {
  const seen = (node) => node.getClientRects().length > 0;
  const text = (node) => (node.contains(element) || node.closest(CONTROLS) || !seen(node) ? null : label(node.textContent));
  let box = element;
  for (let depth = 0; depth < 12; depth++) {
    const up = box.parentElement ?? (box.getRootNode() instanceof ShadowRoot ? box.getRootNode().host : null);
    if (!up || up.localName === "html") break;
    const shared = rivals.some((v) => up.contains(v));
    if (!shared) {
      for (const node of up.querySelectorAll(CAPTIONS)) {
        const t = text(node);
        if (t) return t;
      }
    } else {
      // Several in this box: the nearest one above that is not another's, else none of them.
      const isTheirs = (node) => {
        for (let n = node; n !== up; n = n.parentElement) if (rivals.some((v) => n.contains(v))) return true;
        return false;
      };
      let near = null;
      for (const node of up.querySelectorAll(CAPTIONS)) {
        if (!(node.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING)) break;
        near = text(node) && !isTheirs(node) ? node : near;
      }
      if (near) return text(near);
      // No heading at all (posts in a feed): the words that go with it.
      const words = [...box.querySelectorAll("p, blockquote, [dir='auto'], [lang]")].map(text).filter((t) => t && t.split(" ").length > 2);
      if (words.length) return words.sort((a, b) => b.length - a.length)[0];
      if (depth > 6) break;
    }
    box = up;
  }
  return null;
}

/**
 * Names for a video, or (without one) for the page.
 * @returns {{ title: string|null, own: string|null, near: string|null, page: string|null, document: string|null }}
 */
export function titlesFor(video) {
  const names = siteNames();
  const page = headline(names);
  const out = { title: page, own: null, near: null, page, document: clean(document.title) };
  if (!video) return out;
  const named = video.getAttribute("aria-labelledby") && document.getElementById(video.getAttribute("aria-labelledby"))?.textContent;
  out.own = label(video.getAttribute("title")) ?? label(video.getAttribute("aria-label")) ?? label(video.dataset.title) ?? label(named);
  // An advert laid over a player is not another video of the page.
  const here = video.getBoundingClientRect();
  const rivals = [...document.querySelectorAll("video")].filter((v) => v !== video && big(v.getBoundingClientRect()) && !covers(v.getBoundingClientRect(), here));
  const listing = location.pathname === "/" || !page;
  if (rivals.length || listing) out.near = captionOf(video, rivals);
  out.title = out.own ?? out.near ?? page;
  return out;
}

/** The same for a player in a frame of this page, found by the frame's address. */
export function titlesForFrame(address) {
  const frames = [...document.querySelectorAll("iframe")].filter((f) => big(f.getBoundingClientRect()));
  const frame = frames.find((f) => f.src === address) ?? frames.find((f) => f.src.split(/[?#]/)[0] === address.split(/[?#]/)[0]) ?? (frames.length === 1 ? frames[0] : null);
  const out = titlesFor(null);
  if (!frame) return out;
  out.own = label(frame.title);
  const rivals = [...frames.filter((f) => f !== frame && new URL(f.src || "about:blank", location.href).host === new URL(frame.src || "about:blank", location.href).host), ...[...document.querySelectorAll("video")].filter((v) => big(v.getBoundingClientRect()))];
  if (rivals.length || location.pathname === "/" || !out.page) out.near = captionOf(frame, rivals);
  out.title = (rivals.length ? out.own : null) ?? out.near ?? out.page ?? out.own;
  return out;
}
