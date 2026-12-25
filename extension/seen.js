// Which file or stream does this <video> play?
//
// For the button on the video (save.js) and the toolbar popup (popup.js), on
// every site that has no script of its own. Neither the page nor the browser
// says which address feeds which player, so this collects what it could be:
//
//   - what the element says of itself: its address, its length, the size of its
//     picture, what it has buffered, when it began to load (src/button/inspect.js)
//   - what the tab was seen loading (background.js), and what is in it (manifests.js)
//   - what the page's own player object says, if one can be found (in-page.js)
//
// and lets the facts decide (match.js). When they do not, there is no answer.

import { fetchFor, isWeb, mayAsk } from "./address.js";
import { askPlayers, dropParts, findInside, joinParts, keepPart, measure, openBlob, readPart, readTexts, run } from "./in-page.js";
import { look, LookError } from "./look.js";
import { bare, formatOf, isManifest, isStreamType, isStreamUrl, namedSound, names, parseManifest, sameStream } from "./manifests.js";
import { exactly, fetchedFiles, match, sameFilm, sameLength, wholeFilms } from "./match.js";

export { isStreamType, isStreamUrl, sameStream } from "./manifests.js";

const MAX_READ = 16; // manifests read for one answer about a live stream (some have a new address every second)
const MAX_FILMS = 32; // … about any other, those asked for nearest to when its player began first
const MAX_WALL = 96; // … if so many were asked for within the same few seconds: a page full of clips
const MAX_TEXTS = 300_000; // characters of manifests an option may carry just in case
const isInline = (url) => /^data:[^,]*(mpegurl|dash)/i.test(url);
const EXTENSIONS = { "video/webm": ".webm", "video/quicktime": ".mov", "video/x-matroska": ".mkv", "video/ogg": ".ogv" };

/**
 * Everything that can be offered for a video, best first. Each option is this
 * very video as far as anyone can tell; when nobody can, there is none.
 *
 *   { kind: "file", url, ext?, size?, duration?, width?, height? }   `url` may be a blob: address of the page
 *   { kind: "stream", url, live?, duration?, lines?, texts? }        `texts`: { address: manifest }, the page's own copy
 *   { kind: "media", url, candidates, duration }                     picture and sound apart, or in several qualities
 *   { kind: "page", url, duration? }                                 only the page can load it: see readInPage()
 *
 * @param {VideoInfo} video what inspect() said
 * @param {Map} [cache] manifests already read (address -> text), for asking about several videos of a frame
 * @returns {Promise<{ options: Option[], title: string|null, why: string|null, streams: Stream[] }>}
 *   why: the message (_locales) that says why there is nothing
 */
export async function seen(video, tabId, frameId, documentId, cache = new Map()) {
  const frame = { tabId, frameId, cache, url: video.frameUrl };
  const [title, said] = await Promise.all([nameFor(video, frame), run(frame, askPlayers, [video.path ?? null, video.src], { world: "MAIN" })]);
  // What is only written in a page of the internet must not lead into the
  // person's own network. (What its player loaded, the browser let it load.)
  const allowed = ({ url }) => (/^(blob|data):/i.test(url) ? true : mayAsk(url, video.frameUrl));
  const hints = [...(said ?? []).map((h) => ({ ...h, by: "player" })), ...(video.addresses ?? [])].filter(allowed);
  const { options = [], streams = [], why } = await find(video, frame, documentId, hints);
  const answer = { options, title, why: options.length ? null : (why ?? "seenNothing"), streams };
  // #if dev
  globalThis.lastSeen = { video, hints, ...answer }; // for test/e2e/generic.mjs
  // #endif
  return answer;
}

/**
 * Only what the player itself is at: the file at its own address, or the data
 * behind it that the page holds. For a video that its site's own script has
 * named, when every address from there failed: nothing else may be saved in its
 * place, however well it seems to match.
 */
export async function ownFile(video, tabId, frameId, documentId) {
  const frame = { tabId, frameId };
  if (video.camera) return { options: [] };
  if (isWeb(video.src)) return { options: atAddress(video, await recorded(video, frame, documentId)) };
  const held = await heldBy(video, frame);
  return { options: held?.option && !video.protected ? [held.option] : [] };
}

async function find(video, frame, documentId, hints) {
  if (video.camera) return { why: "seenCamera" };
  const record = await recorded(video, frame, documentId);
  if (!video.src) return notStarted(video, frame, hints);
  const isStream = isStreamUrl(video.src) || record.manifests.some((m) => m.url === video.src);
  if (isWeb(video.src) && !isStream) return { options: await filesFor(video, frame, hints, record) };
  const held = await heldBy(video, frame);
  if (held?.option) return video.protected ? { why: "seenProtected" } : { options: [held.option] };
  const found = await streamsFor(video, frame, hints, record, held?.text);
  // There is a player, but it was never started (Wikipedia).
  const isEmpty = !video.duration && !video.live && !video.width && !video.buffered?.length;
  return isEmpty && !found.options?.length && found.why !== "seenProtected" ? notStarted(video, frame, hints) : found;
}

// What a page holds behind the player's blob: address, if it can be read back:
// the whole film ({ option }), so nothing has to be loaded a second time, or a
// manifest ({ text }).
async function heldBy(video, frame) {
  if (!video.src.startsWith("blob:") || video.src === "blob:srcObject") return null;
  const held = await run(frame, openBlob, [video.src]);
  if (!held || held.text || /^text|json/.test(held.type)) return held;
  return { option: { kind: "file", url: video.src, ext: EXTENSIONS[held.type] ?? ".mp4", size: held.size, ...lengthOf(video) } };
}

const lengthOf = ({ duration }) => (duration ? { duration } : {});

// --- What was loaded -------------------------------------------------------------

const originOf = (url) => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

// `from`: who asked, "own" for the player's own frame. `first` null: nobody knows when.
function note(manifests, r, from) {
  const same = manifests.find((m) => sameStream(m.url, r.url));
  if (!same) return void manifests.push({ url: r.url, first: r.first, time: r.time, from, elsewhere: from !== "own", inside: !!r.inside });
  if (r.time >= same.time) same.url = r.url;
  if (from === "own") Object.assign(same, { from, elsewhere: false });
  Object.assign(same, { first: same.first && r.first ? Math.min(same.first, r.first) : (same.first ?? r.first), time: Math.max(same.time, r.time), inside: same.inside || !!r.inside });
}

/**
 * What the tab was seen loading that could belong to `video`: what the browser
 * reported (background.js) and what the frame itself remembers. The same
 * stream under a new token is one entry, with the latest address and the time
 * it was first asked for.
 */
export async function recorded(video, { tabId, frameId }, documentId) {
  const { streams = {}, media = {} } = await chrome.storage.session.get(["streams", "media"]);
  // A frame that went on to another page keeps its number, not its documentId.
  const mine = (r) => (r.documentId && documentId ? r.documentId === documentId : r.frameId === frameId);
  const gone = (r) => !mine(r) && (r.frameId === frameId || r.old);
  const worker = (r) => r.initiator === originOf(video.frameUrl) && r.time >= video.opened;

  const manifests = [];
  for (const r of streams[tabId] ?? []) if (!gone(r)) note(manifests, r, mine(r) ? "own" : (r.documentId ?? r.frameId));
  // A worker outlives the page: it may have asked for this in an earlier one, too.
  for (const r of streams.workers ?? []) if (worker(r)) note(manifests, { ...r, first: r.first >= video.opened ? r.first : null }, "worker");
  for (const r of video.requests ?? []) if (isStreamUrl(r.url) || isStreamType(r.type)) note(manifests, { ...r, time: r.last }, "own");

  return { manifests, files: [...(media[tabId] ?? []).filter(mine), ...(media.workers ?? []).filter(worker)] };
}

/**
 * For the popup, which lists what it cannot place too: the streams a frame
 * at `url` loaded in its present view and that none of its videos claims (`claimed`).
 */
export async function unclaimed(tabId, { frameId, documentId, url, cache }, claimed) {
  const { streams = {} } = await chrome.storage.session.get("streams");
  const manifests = [];
  for (const r of streams[tabId] ?? []) if (r.frameId === frameId && r.documentId === documentId && !r.old) note(manifests, r, "own");
  const isClaimed = (m) => claimed.some((s) => sameStream(s.url, m.url) || names(s, m.url));
  // Parts of a claimed stream, whose addresses have changed since.
  const partOf = (m) => claimed.some((s) => s.master && !m.master && s.live === m.live && (s.live || sameLength(s.duration, m.duration, 0.1)));
  const parsed = await readAll({ tabId, frameId, url, cache }, manifests.filter((m) => !isClaimed(m)).slice(-MAX_READ));
  return wholeFilms(parsed).filter((m) => !m.unknown && !partOf(m));
}

// The same as readTexts() in the page, by the extension itself, which may ask
// where the page may not. These addresses are the page's word, and what happens
// next depends on the answer: so it is asked for as a video is (address.js),
// with the person's cookies only on the page's own site.
async function readHere(urls, documentUrl) {
  const get = async (url) => {
    try {
      const res = await fetchFor(documentUrl, url, { cache: "force-cache", signal: AbortSignal.timeout(6000) });
      return res.ok ? (await res.text()).slice(0, 16_000_000) : null;
    } catch (e) {
      return e.name === "TimeoutError" ? "" : null;
    }
  };
  return Promise.all(urls.map(get));
}

/**
 * Reads manifests ({ url, first, time, … }, or with their `text`) and what
 * their variants say: the length, the encryption and the pieces of a master are
 * in there. `odd`: there is an answer at the address, but it is no manifest.
 */
async function readAll(frame, entries, requests = []) {
  const { cache } = frame;
  for (const e of entries) if (e.text) cache.set(e.url, e.text);
  const keep = (urls, texts) => urls.filter((url, i) => (texts?.[i] == null ? true : void cache.set(url, texts[i])));
  const read = async (urls) => {
    let missing = [...new Set(urls)].filter((url) => url && !cache.has(url));
    if (!missing.length) return;
    // In the frame that loaded them: its Referer, its cookies, its cache.
    missing = keep(missing, await run(frame, readTexts, [missing]));
    // The page's service worker may be the only one who knows them.
    const inside = missing.filter((url) => entries.some((e) => e.url === url && e.inside));
    if (inside.length) keep(inside, await run(frame, readTexts, [inside, { mark: "" }], { world: "MAIN" }));
    missing = missing.filter((url) => !cache.has(url));
    if (missing.length) keep(missing, await readHere(missing, frame.url));
  };
  const parse = (url) => parseManifest(url, isManifest(cache.get(url) ?? "") ? cache.get(url) : null);

  await read(entries.map((e) => e.url));
  const streams = entries.map(({ text, ...e }) => ({ named: false, elsewhere: false, first: null, time: 0, ...e, ...parse(e.url), odd: !!cache.get(e.url) && !isManifest(cache.get(e.url)) }));
  // The variants the player took, else the first.
  const taken = (master) => {
    const films = master.children.filter((c) => c.video);
    const used = films.filter((c) => [...requests, ...entries].some((r) => names({ children: [c] }, r.url)));
    return (used.length ? used.slice(0, 3) : films.slice(0, 1)).map((c) => c.url);
  };
  const masters = streams.filter((s) => s.master);
  // Players of signed streams add the signature to the variants, which the
  // master names without. First as the player asked for them, then as written,
  // then with the master's own.
  for (const { url } of masters.flatMap((m) => m.children)) {
    const asked = entries.find((e) => cache.has(e.url) && bare(e.url) === url);
    if (asked && !cache.has(url)) cache.set(url, cache.get(asked.url));
  }
  await read(masters.flatMap(taken));
  const signed = masters.flatMap((m) => {
    const { origin, search } = new URL(m.url);
    return search ? taken(m).filter((url) => !cache.has(url) && !url.includes("?") && originOf(url) === origin).map((url) => [url, url + search]) : [];
  });
  await read(signed.map(([, url]) => url));
  for (const [url, full] of signed) if (cache.has(full)) cache.set(url, cache.get(full));
  for (const m of masters) {
    const variants = taken(m).map(parse).filter((v) => !v.unknown);
    if (!variants.length) continue;
    const [v] = variants;
    Object.assign(m, { live: v.live, duration: v.duration, slop: v.slop, step: v.step, opening: v.opening, formats: m.formats.length ? m.formats : v.formats, aes: m.aes || v.aes, drm: m.drm || v.drm, pieces: variants.flatMap((x) => x.pieces), files: variants.flatMap((x) => x.files) });
  }
  for (const s of streams) {
    const used = [s.url, ...s.children.map((c) => c.url)].filter((url) => isManifest(cache.get(url) ?? ""));
    s.texts = Object.fromEntries(used.map((url) => [url, cache.get(url)]));
  }
  return streams;
}

// --- Files -----------------------------------------------------------------------

// The files are for sending to people, and many chat apps play MP4 with H.264
// and nothing else. Is it that, as far as type and name tell? (An MP4 that does
// not say what is in it has H.264.) Takes files, and streams from manifests.js.
function playsAnywhere({ url, type = "", formats }) {
  if (formats) return !formats.length || formats.includes("avc");
  if (/codecs\s*=/i.test(type)) return formatOf(type) === "avc";
  // Wikimedia has a tiny ".144p.mjpeg.mov" next to its .webm files.
  return !/webm|ogg|matroska|flv/i.test(type) && !/\.(webm|ogv|mkv|avi|flv)$|(hevc|[hx]265|av1|vp[89]|mjpeg|mpe?g4)(?![a-z\d])/i.test(bare(url));
}

const best = (a, b) => playsAnywhere(b) - playsAnywhere(a) || b.lines - a.lines;
// Several of one size and format under different names are a list of films (the
// episodes of a series), not one film in several qualities. But all <source>s
// of a player are its one film.
const noList = (found, alike) => found.filter((f) => !found.some((g) => g !== f && best(f, g) === 0 && !(f.by === "source" && g.by === "source") && !alike(f, g)));
const asFile = ({ url, width, height, duration }) => ({ kind: "file", url, ...(width && { width, height }), ...lengthOf({ duration }) });
const sameShape = (a, b) => !a.width || !b.width || Math.abs(a.width / a.height - b.width / b.height) < 0.05;

// How far an address written into the page is from the player: one of its own
// settings, or something the page says about "its video".
const NEAR = ["player", "source", "attribute", "link"];

/**
 * The same film in other files: qualities next to each other in <source>s or
 * in the player's settings, a download link. Only what is really there and as
 * long as what is playing: a series has episodes that differ by half a second.
 * The further from the player, the closer the length has to be.
 */
async function otherFiles(video, frame, hints, worthwhile = () => true) {
  const files = hints.filter((h) => isWeb(h.url) && h.url !== video.src && !isStreamUrl(h.url) && !isStreamType(h.type) && worthwhile(h));
  const tried = files.sort(best).slice(0, 5);
  const facts = tried.length ? await run(frame, measure, [tried.map((f) => f.url), video.duration ? 3000 : 6000]) : null;
  const slack = (f) => (NEAR.includes(f.by) ? 0.4 : 0.2);
  const fitting = tried
    .map((f, i) => ({ ...f, ...(facts?.[i] ?? { width: 0 }) }))
    .filter((f) => f.width > 0 && (!video.duration || (sameLength(f.duration, video.duration, slack(f)) && sameShape(f, video))))
    .map((f) => ({ ...f, lines: Math.min(f.width, f.height) }));
  const nameOf = (f) => bare(f.url).split("/").at(-1);
  return noList(fitting, (f, g) => nameOf(f) === nameOf(g)); // on another server
}

// The file at the player's own address, twice: loaded by the browser, and read
// by the page. When only the page's service worker answers for the address
// (Telegram, WhatsApp), nothing outside the page can load it. A player that has
// keys for protected videos may play others, too: the worker looks into a file
// and sees which it is, but not into what a page has read.
function atAddress(video, record) {
  const { src, width, height } = video;
  const inside = video.requests?.some((r) => r.url === src && r.inside) && !record.files.some((f) => bare(f.url) === bare(src));
  const options = [{ kind: "file", url: src, ...(width && { width, height }), ...lengthOf(video) }, { kind: "page", url: src, ...lengthOf(video) }];
  if (video.protected) return options.slice(0, 1);
  return inside ? options.reverse() : options;
}

// A player with a plain address.
async function filesFor(video, frame, hints, record) {
  const type = hints.find((h) => h.url === video.src)?.type ?? "";
  const now = { url: video.src, type, lines: Math.min(video.width, video.height) };
  // Before the player knows its length, nothing tells the same film from the
  // next one, but that the <source>s of one player are all its film.
  const near = video.duration ? NEAR : ["source"];
  const better = (h) => near.includes(h.by) && best(h.lines ? h : { ...h, lines: Infinity }, now) < 0;
  // No others: whatever else is named here may be another film of the same length.
  const files = (await otherFiles(video, frame, hints, better)).filter((f) => best(f, now) < 0).sort(best);
  return [...files.map(asFile), ...atAddress(video, record)];
}

// Does the address carry the page's own id (".../clip_01J8RG…/playlist.m3u8" on
// the page of clip_01J8RG…)?
function sharesId(url, pageUrl) {
  const { pathname, searchParams } = new URL(pageUrl);
  return [...pathname.split(/[/.]/), ...searchParams.values()].some((word) => word.length >= 8 && /\d/.test(word) && url.includes(word));
}

// Nothing loaded yet: what is written into the page for this player counts if
// it is all one film. What is written elsewhere, only if there is no other player.
async function notStarted(video, frame, hints) {
  const near = hints.filter((h) => NEAR.includes(h.by));
  const far = video.count === 1 ? hints : [];
  for (const pool of [near, far.filter((h) => sharesId(h.url, video.frameUrl)), far]) {
    const manifests = pool.filter((h) => isStreamUrl(h.url) || isStreamType(h.type) || isInline(h.url)).slice(0, 8);
    const streams = wholeFilms(await readAll(frame, manifests.map(({ url }) => ({ url }))));
    // One that nobody could read may be the film, and the rest its trailer.
    if (streams.some((s) => s.unknown || (s.type === streams[0].type && !sameFilm(s, streams[0])))) continue;
    const files = await otherFiles(video, frame, pool);
    const lengths = [...streams, ...files].map((x) => (x.live ? "live" : x.duration));
    if (!lengths.length || !lengths.every((l) => l === lengths[0] || sameLength(l, lengths[0], 0.5))) continue;
    const clear = streams.filter((s) => !s.drm);
    if (streams.length && !clear.length && !files.length) return { why: "seenProtected", streams };
    return { streams: clear, options: [...files.map(asFile), ...(await streamOptions(frame, clear))] };
  }
  return { why: "seenNotStarted" };
}

// --- Streams ---------------------------------------------------------------------

// An address for a manifest that has none of its own (inside JSON, a data:
// address), to resolve what is in it against. Best is where the player found
// it to be: a request that ends the way the first segment is written.
function addressFor(text, video) {
  const first = text.split(/\r?\n/).find((l) => l.trim() && !/^\s*[#<]/.test(l))?.trim() ?? "";
  const tail = `/${bare(first).replace(/^\.?\//, "")}`;
  const asked = !/^https?:/.test(first) && tail.length > 1 ? video.requests?.find((r) => bare(r.url).endsWith(tail)) : null;
  const base = asked ? bare(asked.url).slice(0, 1 - tail.length) : isWeb(video.frameUrl) ? bare(video.frameUrl) : "https://manifest.invalid/";
  return new URL(`${crypto.randomUUID()}.${/^\s*#EXTM3U/.test(text) ? "m3u8" : "mpd"}`, base).href;
}

// Replies that may hold a manifest without saying so: what the page fetched as
// JSON or plain text before the player knew its film.
function repliesOf(video, from = 0, to = Infinity) {
  const likely = (r) => /playlist|manifest|m3u|mpd|hls|dash|master|stream|video|media|play|source|embed|config/i.test(r.url);
  const readable = (r) => /json|text\/plain|octet-stream|xml|binary|^$/i.test(r.type) || (/html|javascript/i.test(r.type) && likely(r));
  const isFile = (r) => /\.(ts|m4s|mp4|m4a|aac|webm|js|css|vtt|jpe?g|png|webp|svg|gif|wasm|woff2?)$/i.test(bare(r.url));
  return (video.requests ?? [])
    .filter((r) => /^(fetch|xmlhttprequest)$/.test(r.by) && r.size < 4_000_000 && readable(r) && !isFile(r) && !(video.ready && r.first > video.ready + 400) && r.last >= from && r.first <= to)
    .sort((a, b) => likely(b) - likely(a) || b.first - a.first)
    .slice(0, 8);
}

// Did the player load its film in pieces that nobody listed?
const inPieces = (video) => {
  const groups = Map.groupBy((video.requests ?? []).filter((r) => /\.(ts|m4s|mp4|m4v|m4a|aac|webm|cmf[va])$/i.test(bare(r.url)) || /^(video|audio)\//.test(r.type)), (r) => bare(r.url).replace(/\d+/g, "#"));
  return [...groups.values()].some((g) => g.length > 2);
};

// A player fed by script (MediaSource), or one that plays a manifest itself.
async function streamsFor(video, frame, hints, record, heldText) {
  const read = (entries) => readAll(frame, entries, video.requests);
  const manifests = [...record.manifests];
  const player = hints.filter((h) => h.by === "player").map((h) => h.url);
  for (const url of isWeb(video.src) ? [video.src, ...player] : player) {
    const known = manifests.find((m) => sameStream(m.url, url));
    if (known) known.named = true;
    else if (isStreamUrl(url)) manifests.push({ url, named: true });
    else if (isInline(url)) manifests.push(...unpacked(await run(frame, findInside, [[url]]), true));
    else if (url.startsWith("blob:") && url !== video.src) manifests.push(...unpacked([await run(frame, openBlob, [url])], true)); // put together by the page
  }
  if (heldText) manifests.push(...unpacked([{ text: heldText }], true));
  function unpacked(found, named = false) {
    return (found ?? [])
      .filter((f) => f?.text)
      .map(({ text, from, whole }) => {
        const reply = video.requests?.find((r) => r.url === from);
        const entry = { text, named, from: "own", ...(reply && { first: reply.first, time: reply.last }) };
        return whole && isWeb(from) ? { ...entry, url: from } : { ...entry, url: addressFor(text, video), made: true };
      });
  }
  const since = video.since ?? 0;
  // What was asked for when this player knew its film already is another
  // one's. Only if that is as long do both count: who began first? (match.js)
  const twins = (video.others ?? []).filter((o) => o.streamed && sameLength(o.duration, video.duration, 0.35));
  const until = video.ready ? Math.max(...[video, ...twins].map((l) => l.ready ?? Infinity)) + 400 : Infinity;
  const apart = (m) => Math.abs((m.first ?? since) - since);
  const possible = manifests
    .filter((m) => m.named || !(m.first > until))
    .sort((a, b) => !!b.named - !!a.named || !!a.elsewhere - !!b.elsewhere || apart(a) - apart(b))
    .filter((m, i) => i < MAX_READ || (!(video.live || video.growing) && (i < MAX_FILMS || apart(m) < 5000)))
    .slice(0, MAX_WALL);
  const written = (by) => hints.filter((h) => by.includes(h.by) && isStreamUrl(h.url) && !manifests.some((m) => sameStream(m.url, h.url))).map(({ url }) => ({ url, elsewhere: true }));

  let streams = await read([...possible, ...written(["attribute", "source"])]);
  let found = match(video, streams);
  // Nothing, or nothing that is certainly this one? Then it may have come
  // wrapped in something else, or be only written in the page.
  const certain = (s) => s && !s.unknown && (s.named || (!s.elsewhere && (s.live || !video.duration || sameLength(s.duration, video.duration, exactly(s, video.duration)))));
  if (!certain(found.streams[0])) {
    const replies = [...streams.filter((s) => s.odd && !s.elsewhere), ...repliesOf(video)].map((r) => r.url);
    const inside = (replies.length && (await run(frame, findInside, [[...new Set(replies)]]))) || [];
    const more = [...unpacked(inside), ...written(["page", "script"])].slice(0, MAX_READ);
    if (more.length) {
      streams = [...streams.filter((s) => !inside.some((f) => f.from === s.url)), ...(await read(more))];
      found = match(video, streams);
    }
  }

  // One size of a film, and no master that names it? The page may have got that
  // just before, under an address that does not say so, or inside JSON.
  const [one] = found.streams;
  if (one?.first && found.streams.every((s) => s.type === "HLS" && !s.master && !s.unknown && !s.live)) {
    const before = repliesOf(video, one.first - 5000, one.first + 100).slice(0, 4);
    const inside = before.length ? unpacked(await run(frame, findInside, [before.map((r) => r.url)])) : [];
    const isMaster = (m) => m.master && found.streams.some((s) => names(m, s.url));
    found.streams.unshift(...(await read(inside)).filter(isMaster).slice(0, 1));
  }
  // Or it is gone, but what it named still answers: then one of our own joins
  // the picture with its sound.
  const [picture] = found.streams;
  if (picture && !picture.live && picture.type === "HLS" && !found.streams.some((s) => s.master || s.unknown)) {
    const alike = (s) => [...s.url].findIndex((c, i) => c !== picture.url[i]); // how far the addresses are the same
    const sounds = streams.filter((s) => (s.sound || namedSound(s.url)) && s !== picture && s.from === picture.from && !s.master && !s.live && !s.drm && sameLength(s.duration, picture.duration, 1) && Math.abs(s.first - picture.first) < 5000);
    const [sound] = sounds.sort((a, b) => alike(b) - alike(a));
    if (sound) found.streams = await read(unpacked([{ text: `#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="a",DEFAULT=YES,URI="${sound.url}"\n#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="a"\n${picture.url}\n` }]));
  }

  const clear = found.streams.filter((s) => !s.drm);
  if (found.streams.length && !clear.length) return { why: "seenProtected", streams: found.streams };
  if (video.protected && !clear.some((s) => !s.unknown)) return { why: "seenProtected" };
  if (clear.length) clear.unshift(...(await betterStreams(video, frame, hints, clear[0], read)));
  const options = await streamOptions(frame, clear);

  // One plain file of the same film is simpler than a stream, if it is no smaller.
  const now = clear[0] ?? { formats: ["none"], lines: 0 };
  const simpler = (f) => best(f, now) <= 0;
  const film = { ...video, duration: video.duration ?? now.duration }; // (some players do not know it)
  const worthwhile = (h) => (h.by === "script" ? !options.length && !found.why : simpler({ ...h, lines: h.lines || Infinity }));
  const files = film.duration ? await otherFiles(film, frame, hints, worthwhile) : [];
  const good = files.filter((f) => playsAnywhere(f) && simpler(f));
  options.unshift(...good.map(asFile));
  options.push(...files.filter((f) => !good.includes(f)).map(asFile));

  const whole = fetchedFiles(video, record.files);
  const candidates = whole.files.slice(0, 8).map((f) => f.url);
  if (candidates.length) options.push({ kind: "media", url: candidates[0], candidates, duration: video.duration });
  return { options, streams: clear, why: found.why ?? whole.why ?? (inPieces(video) ? "seenPieces" : null) };
}

/**
 * The same film in another stream that the player's own settings name, or that
 * the page names in the same folder: in H.264 where the browser took AV1 (New
 * York Times, Steam), or in more lines.
 */
async function betterStreams(video, frame, hints, now, read) {
  const folder = (url) => bare(url).replace(/[^/]*$/, "");
  const beside = (h) => folder(h.url) === folder(now.url);
  const named = hints
    .filter((h) => (NEAR.includes(h.by) || beside(h)) && isWeb(h.url) && (isStreamUrl(h.url) || isStreamType(h.type)) && !sameStream(h.url, now.url))
    .sort((a, b) => beside(b) - beside(a));
  if (!named.length || now.unknown || now.live) return [];
  const mine = (s) => !s.unknown && !s.live && !s.drm && !s.aside && !s.sound && !names(now, s.url) && sameLength(s.duration, now.duration, Math.max(0.3, s.slop, now.slop));
  const others = (await read(named.slice(0, 6).map(({ url, by }) => ({ url, by })))).filter(mine);
  // A playlist of one size does not say which: the browser plays it, so ask that.
  const silent = others.filter((s) => !s.levels.length);
  const facts = silent.length ? await run(frame, measure, [silent.map((s) => s.url), 4000]) : [];
  silent.forEach((s, i) => facts?.[i]?.width && (s.levels = [(s.lines = Math.min(facts[i].width, facts[i].height))]));
  now = { ...now, lines: now.lines || Math.min(video.width, video.height) };
  return noList(others, sameFilm).filter((s) => best(s, now) < 0).sort((a, b) => best(a, b) || b.formats.length - a.formats.length);
}

async function streamOptions(frame, streams) {
  const options = await Promise.all(
    streams.slice(0, 4).map(async (s) => {
      const option = { kind: "stream", url: s.url, ...(s.live ? { live: true } : lengthOf(s)), ...(s.lines && { lines: s.lines }) };
      const own = { ...option, texts: s.texts };
      if (s.made) return [own];
      if (s.live || !s.texts[s.url]) return [option];
      // Good for one request only? Then the page's own copy has to do.
      const [again] = (await run(frame, readTexts, [[s.url], { again: true }])) ?? [];
      if (!isManifest(again ?? "")) return [own, option];
      return Object.values(s.texts).join("").length > MAX_TEXTS ? [option] : [option, own];
    })
  );
  return options.flat();
}

// --- Names -----------------------------------------------------------------------

// A video in a frame: its own page's title if that says something, else what
// the page around it calls it.
async function nameFor({ titles, title, frameUrl }, { tabId, frameId }) {
  if (!frameId || !titles || titles.own || titles.page) return title ?? null;
  const outer = await run({ tabId, frameId: 0 }, (address) => globalThis.videoButton?.titles(address), [frameUrl]);
  return outer?.title ?? titles.near ?? null;
}

// --- Reading in the page ------------------------------------------------------------

/**
 * For `page` options: loads an address the way the page's player does (one
 * range after the other), and returns a blob: address the browser can
 * download. In steps, so the worker stays awake and can report progress.
 * `check` is told what it is (see look.js) as soon as its beginning is there,
 * and may throw: nobody could look at it before.
 */
export async function readInPage({ tabId, frameId }, url, onProgress = () => {}, check = () => {}) {
  const STEP = 8 * 1024 * 1024;
  const frame = { tabId, frameId };
  const id = crypto.randomUUID();
  let at = 0;
  let total = Infinity;
  let type = "";
  let ext;
  try {
    while (at < total) {
      const part = await run(frame, readPart, [url, at, STEP], { world: "MAIN", limit: 60_000 });
      const kept = part?.size && (await run(frame, keepPart, [id, part.blob]));
      if (!kept) throw new Error(`the page could not read its video (${at} of ${total})`);
      ({ total, type } = part);
      if (kept.start) {
        const start = Uint8Array.from(atob(kept.start), (c) => c.charCodeAt(0));
        const headers = { "content-type": type, "content-range": `bytes 0-${start.length - 1}/${total}` };
        const found = await look(async ({ Range }) => (Range?.startsWith("bytes=0-") ? new Response(start, { status: 206, headers }) : new Response(null, { status: 416 })), url);
        if (found.kind !== "file") throw new LookError("notVideo");
        check(found);
        ({ ext } = found);
      }
      at += part.size;
      onProgress(at / total);
    }
    const blob = await run(frame, joinParts, [id, type]);
    if (!blob) throw new Error("the page could not read its video");
    return { url: blob, ext: ext ?? EXTENSIONS[type.split(";")[0]] ?? ".mp4" };
  } catch (e) {
    run(frame, dropParts, [id]);
    throw e;
  }
}
