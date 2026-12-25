// Whose stream is it? Decides from facts alone, so it can be tested without a
// browser (test/unit/generic-match.test.mjs).
//
// First goes out what contradicts the player: another length, or asked for
// only when the player already had its film. If several films are left, what
// speaks for each is compared. Facts come before hints, and facts that
// contradict each other decide nothing: then the answer is "can't tell".
// Saving a neighbour's video is worse than saving none.

import { bare, sameStream } from "./manifests.js";

const SLACK = 400; // ms between clocks
const LEAD = 2000; // ms before a player loads in which the page may already ask for its manifest

const near = (stream, seconds) => Math.abs(stream.duration - seconds) <= Math.max(1.5, seconds * 0.015, stream.slop ?? 0);
export const sameLength = (a, b, slack = Math.max(0.6, b * 0.01)) => a > 0 && b > 0 && Math.abs(a - b) <= slack;

/** What rules `stream` out for a player that loaded like `load`, or null. */
export function clash(stream, load) {
  if (stream.first && load.ready && stream.first > load.ready + SLACK) return "late";
  if (stream.unknown) return null;
  if (load.live || load.growing) return stream.live ? null : "length";
  // Players of a live stream may show a length, too: the one so far.
  if (stream.live || !load.duration || !stream.duration) return null;
  return near(stream, load.duration) ? null : "length";
}

// Seconds between the lengths of stream and player. null: no saying.
const off = (stream, load) => (stream.unknown || stream.live || !stream.duration || !load.duration ? null : Math.abs(stream.duration - load.duration));

// Is the picture one of the sizes the stream comes in? null: no saying.
function fits(stream, { width, height }) {
  if (!width || !height || !stream.sizes?.length || stream.sizes.some((s) => !s.width)) return null;
  const alike = (a, b) => Math.abs(a - b) <= Math.max(8, b * 0.03);
  return stream.sizes.some((s) => alike(s.width, width) && alike(s.height, height));
}

const merge = (spans) => {
  const out = [];
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    if (out.length && from <= out.at(-1)[1] + 0.1) out.at(-1)[1] = Math.max(out.at(-1)[1], to);
    else out.push([from, to]);
  }
  return out;
};
const sum = (spans) => spans.reduce((n, [from, to]) => n + to - from, 0);

/**
 * How well what this frame fetched of `stream` agrees with what the player has
 * buffered: 1 the very same seconds, 0 none of them. null: no saying.
 */
export function agrees(stream, video, requests = video.requests) {
  if (!stream.pieces?.length || !video.buffered?.length || !requests?.length) return null;
  const byAddress = new Map(stream.pieces.filter((p) => p.url).map((p) => [p.url, p]));
  if (byAddress.size && byAddress.size < stream.pieces.length / 2) return null; // one address for many pieces
  const patterns = stream.pieces.filter((p) => p.match);
  const spans = [];
  for (const { url } of requests) {
    const address = bare(url);
    let piece = byAddress.get(address);
    for (const p of piece ? [] : patterns) {
      const found = address.match(p.match);
      if (found) piece = p.at(found.groups ?? {});
      if (piece) break;
    }
    if (piece) spans.push([piece.from, piece.to]);
  }
  const fetched = merge(spans);
  const held = merge(video.buffered);
  let common = 0;
  for (const [a, b] of fetched) for (const [c, d] of held) common += Math.max(0, Math.min(b, d) - Math.max(a, c));
  const either = sum(fetched) + sum(held) - common;
  return either > 0 ? common / either : null;
}

const words = (url) => bare(url).split("/").slice(3);
const stem = (url) => words(url).at(-1).replace(/\.\w+$/, "").toLowerCase();
// Words in an address that name the format, not the film.
const FORMAT = /^(master|index|main|playlist|manifest|stream|video|prog_index|chunklist|hls|dash|cmaf|fmp4|mp4|ts|clear|media|default|v?\d{1,2}s?|\d{3,4}p|)(\.\w+)*$/i;

// The same film under two addresses: the HLS and the DASH version, another
// server's copy, the parts of a master nobody could read.
function sameFilm(a, b, unread) {
  if (sameStream(a.url, b.url)) return true;
  if (a.children.some((c) => sameStream(c.url, b.url)) || b.children.some((c) => sameStream(c.url, a.url))) return true;
  if (a.unknown || b.unknown || a.live !== b.live) return false;
  if (!a.live && !(a.duration && b.duration && Math.abs(a.duration - b.duration) < 0.5)) return false;
  if (a.children.some((c) => b.children.some((d) => bare(c.url) === bare(d.url)))) return true;
  if (a.pieces[0]?.url && a.pieces[0].url === b.pieces[0]?.url) return true;
  const [p, q] = [words(a.url), words(b.url)];
  const folder = p.slice(0, -1).join("/") === q.slice(0, -1).join("/");
  if (folder && a.type !== b.type && (stem(a.url) === stem(b.url) || (FORMAT.test(p.at(-1)) && FORMAT.test(q.at(-1))))) return true;
  // "720p.m3u8" and "480p.m3u8" side by side, after a master that could not be read.
  const nameless = (u) => stem(u).replace(/\d+/g, "");
  if (folder && unread && !a.master && !b.master && nameless(a.url) === nameless(b.url)) return true;
  // The same long id, and otherwise only words about the format.
  const id = p.findLast((w) => w.length >= 10 && /\d/.test(w));
  return !!id && q.includes(id) && [...p.filter((w) => !q.includes(w)), ...q.filter((w) => !p.includes(w))].every((w) => FORMAT.test(w));
}

// Each rule compares two films: above zero speaks for the first, below for the
// second, zero for neither.
const sure = (d, least) => (Math.abs(d) >= least ? d : 0);
const yes = (a, b) => (a == null || b == null ? 0 : a - b);
const FACTS = [
  // The seconds in the buffer are the seconds that were fetched.
  (a, b) => sure(yes(a.agrees, b.agrees), 0.4),
  // The length. A readable manifest that fits beats one nobody could read.
  (a, b) => ((a.off == null) !== (b.off == null) ? (a.off == null ? -1 : 1) : a.off == null ? 0 : sure(b.off - a.off, Math.max(a.settled, 3 * Math.min(a.off, b.off)))),
  // The size of the picture.
  (a, b) => yes(a.fits, b.fits),
];
const HINTS = [
  (a, b) => a.named - b.named, // the player says so, but nobody could read it
  (a, b) => a.own - b.own, // asked for by the player's own frame
  (a, b) => b.theirs - a.theirs, // could be another player's
  (a, b) => a.began - b.began, // asked for while this player was loading
  (a, b) => sure(yes(a.lately, b.lately), 0.4), // the pieces, counting only those asked for since then
  (a, b) => yes(a.touched, b.touched), // any of its files was read at all
];

function beats(a, b) {
  for (const rules of [FACTS, HINTS]) {
    const votes = rules.map((rule) => Math.sign(rule(a, b)));
    const [pro, contra] = [votes.includes(1), votes.includes(-1)];
    if (pro || contra) return pro && !contra;
  }
  return false;
}

/**
 * Without subtitles, and without the playlists that a master names: they are
 * parts of it, not videos of their own. Live sites (Twitch) rotate those addresses, so next to a live
 * master any other live playlist is one of its parts too.
 */
export function wholeFilms(streams) {
  const children = streams.flatMap((s) => s.children);
  const liveMaster = streams.some((s) => s.master && s.live);
  return streams.filter((s) => s.master || !(s.text || children.some((c) => sameStream(c.url, s.url)) || (liveMaster && s.live && s.type === "HLS" && !s.named)));
}

/**
 * Picks the stream(s) `video` plays.
 * @param {VideoInfo} video from inspect() (src/button/inspect.js)
 * @param {Stream[]} streams parsed manifests, each with `first` and `time` (when it was first
 *   and last asked for), `named` (the page's player says it plays this one) and `elsewhere`
 *   (loaded by another frame or by a worker)
 * @returns {{ streams: Stream[], why: string|null }} all in `streams` are this same film, best first
 */
export function match(video, streams) {
  let left = wholeFilms(streams).filter((s) => !clash(s, video));
  if (left.some((s) => s.named && !s.unknown)) left = left.filter((s) => s.named);
  // From another frame, or from a worker nobody can place: only with proof.
  left = left.filter((s) => !s.elsewhere || s.named || off(s, video) != null || (s.live && (video.live || video.growing)));
  if (!left.length) return { streams: [], why: null };

  // One film each, with the best that can be said for any of its addresses.
  const others = (video.others ?? []).filter((o) => o.streamed !== false);
  const unread = streams.some((s) => s.unknown);
  const films = [];
  for (const s of left) {
    const film = films.find((f) => f.some((other) => sameFilm(other, s, unread)));
    if (film) film.push(s);
    else films.push([s]);
  }

  const since = video.since ? video.since - LEAD : null;
  const lately = since && video.requests?.filter((r) => r.last >= since);
  // Once everything is loaded, a player corrects its length to what it got.
  const settled = video.duration && video.buffered?.at(-1)?.[1] > video.duration - 0.5 ? 0.5 : 0.04;
  const most = (values, pick = Math.max) => (values.some((v) => v != null) ? pick(...values.filter((v) => v != null)) : null);
  const judged = films.map((film) => {
    const known = film.filter((s) => !s.unknown);
    const offs = most(film.map((s) => off(s, video)), Math.min);
    return {
      film,
      settled,
      off: offs,
      agrees: most(film.map((s) => agrees(s, video))),
      lately: lately ? most(film.map((s) => agrees(s, video, lately))) : null,
      fits: most(film.map((s) => fits(s, video))),
      named: film.some((s) => s.named),
      own: film.some((s) => !s.elsewhere),
      touched: most(film.map((s) => (s.files?.length ? +video.requests?.some((r) => s.files.includes(bare(r.url))) : null))),
      began: since ? most(film.map((s) => (s.first >= since ? 2 : s.time >= since ? 1 : 0))) : 0,
      // Another player of this frame was loading when this was asked for, and
      // nothing speaks against it being that one's …
      theirs: others.some((o) => o.since && known.some((s) => s.first && s.first >= o.since - LEAD && !clash(s, o))),
      // … or its length is clearly the other one's.
      surelyTheirs: offs != null && others.some((o) => known.some((s) => !clash(s, o) && off(s, o) != null && off(s, o) + Math.max(0.1, settled) < offs)),
    };
  });

  let best = judged.find((a) => judged.every((b) => a === b || beats(a, b)));
  if (!best && video.since && !others.length) {
    // This frame has had one player only: whatever fits it to the tenth of a
    // second, and that nothing speaks against, is its film (on another server).
    const tied = judged.filter((a) => a.own && a.off != null && !judged.some((b) => beats(b, a)));
    const offs = tied.flatMap((t) => t.film.map((s) => s.duration));
    if (tied.length && Math.max(...offs) - Math.min(...offs) < 0.1) best = { film: tied.flatMap((t) => t.film) };
  }
  if (!best) return { streams: [], why: "seenUnsure" };
  if (best.surelyTheirs) return { streams: [], why: null };
  // Feeds load the next clips ahead, and those are often about as long. Where
  // there are several players, a stream has to be as long as this one's film.
  const exact = Math.max(0.35, video.duration * 0.003, ...best.film.map((s) => s.slop ?? 0));
  if (others.length && best.off > exact) return { streams: [], why: "seenUnsure" };
  return { streams: best.film.sort((a, b) => a.unknown - b.unknown || b.master - a.master || b.lines - a.lines || b.time - a.time), why: null };
}

/**
 * Whole files that a player without a manifest fetched in parts (Range
 * requests). The offscreen document keeps those as long as the player's film;
 * here goes out what cannot be this film whatever its length.
 * @returns {{ files: object[], why: string|null }}
 */
export function fetchedFiles(video, files) {
  if (!(video.duration > 0)) return { files: [], why: null };
  const nameless = (url) => bare(url).replace(/\d+/g, "#");
  // Numbered pieces: many addresses that differ only in a number, each fetched once.
  const piece = (f) => !f.ranged && files.filter((g) => !g.ranged && nameless(g.url) === nameless(f.url)).length > 2;
  const rate = (f) => (f.size * 8) / video.duration;
  const possible = files.filter((f) => !piece(f) && rate(f) > 8_000 && rate(f) < 400e6);
  const late = (f) => video.ready && f.first > video.ready + SLACK;
  const early = possible.filter((f) => !late(f));
  // Another player of this frame has a film of the same length: only what
  // this one asked for, and not at a time when the other was asking too.
  const twins = (video.others ?? []).filter((o) => o.streamed && sameLength(o.duration, video.duration));
  if (twins.length) {
    const asking = (load, f) => load.since && f.first >= load.since - 500 && (!load.ready || f.first <= load.ready + SLACK);
    const ours = early.filter((f) => asking(video, f) && !twins.some((t) => asking(t, f)));
    return { files: ours, why: ours.length || !early.length ? null : "seenUnsure" };
  }
  // A better quality the player went over to later lies next to the first one.
  const folder = (f) => bare(f.url).replace(/[^/]*$/, "");
  const more = possible.filter((f) => late(f) && early.some((e) => folder(e) === folder(f)));
  return { files: [...early, ...more], why: !possible.length && files.some(piece) ? "seenPieces" : null };
}
