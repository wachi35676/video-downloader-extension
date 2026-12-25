// Whose stream is it? Decides from facts alone, so it can be tested without a
// browser (test/unit/generic-match.test.mjs).
//
// First goes out what contradicts the player: another length, or asked for
// only when the player already had its film. If several films are left, what
// speaks for each is compared. Facts come before hints, and facts that
// contradict each other decide nothing: then the answer is "can't tell".
// Saving a neighbour's video is worse than saving none.

import { bare, namedSound, names, sameQuery, sameStream } from "./manifests.js";

const SLACK = 400; // ms between clocks
const LEAD = 2000; // ms before a player loads in which the page may already ask for its manifest

export const sameLength = (a, b, slack) => a > 0 && b > 0 && Math.abs(a - b) <= slack;

// A length can be a second off and still be right, in a manifest and in a
// player. That is good enough for one film and one player. The next clip of a
// feed and the next episode are as near as that, too: as soon as there are
// more, the length has to fit exactly.
const near = (stream, seconds) => sameLength(stream.duration, seconds, Math.max(1.5, seconds * 0.015, stream.slop ?? 0));
export const exactly = (stream, seconds) => Math.max(0.35, Math.min(1, seconds * 0.003), stream.slop ?? 0);

const onAir = (load) => load.live || load.growing;

/** What rules `stream` out for a player that loaded like `load`, or null. */
export function clash(stream, load) {
  if (stream.first && load.ready && stream.first > load.ready + SLACK) return "late";
  if (stream.unknown) return null;
  if (load.growing) return stream.live ? null : "length";
  // Without an end, or not ready. (The first is a live stream, or a film that
  // nobody told the player the length of: Steam. That takes proof, see match().)
  if (!load.duration) return null;
  // The player of a live stream shows how much of it there was when it began,
  // which is what the playlist lists; after its next look that grows.
  if (stream.live) return sameLength(stream.duration, load.duration, Math.max(20, 4 * (stream.step ?? 0))) ? null : "length";
  return !stream.duration || near(stream, load.duration) ? null : "length";
}

// Seconds between the lengths of stream and player. null: no saying.
const off = (stream, load) => (stream.unknown || stream.live || !stream.duration || !load.duration ? null : Math.abs(stream.duration - load.duration));

// Is the picture one of the sizes the stream comes in? null: no saying.
function fits(stream, { width, height }) {
  if (!width || !height || !stream.sizes?.length || stream.sizes.some((s) => !s.width)) return null;
  const alike = (a, b) => Math.abs(a - b) <= Math.max(8, b * 0.03);
  const high = stream.sizes.filter((s) => alike(s.height, height));
  // Another width at the same height: some write how a picture is stored (1440x1080), not how it is shown.
  return high.length ? high.some((s) => alike(s.width, width)) || null : false;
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
 * buffered: 1 the very same seconds, 0 none of them. null: no saying. (Of a
 * live stream never: its player counts from the moment it began.)
 */
export function agrees(stream, video, requests = video.requests) {
  if (stream.live || !stream.pieces?.length || !video.buffered?.length || !requests?.length) return null;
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

// --- One film under several addresses -------------------------------------------------

const words = (url) => bare(url).split("/").slice(3).map((w, i, all) => (i === all.length - 1 ? w.replace(/\.\w+$/, "") : w).toLowerCase());
// Words in an address that name the format, not the film. (A bare number does not: "/live/2/" is another room.)
const FORMAT = /^(master|index|main|playlist|manifest|stream|video|prog_index|chunklist|((hls|dash|cmaf|fmp4|mp4|m3u8|ts)[-_]?)+|clear|media|default|v\d{1,2}|\d{3,4}p|)(\.\w+)*$/;
const SIZE = /(?<!\d)(\d{3,4}x\d{3,4}|(144|240|360|480|540|576|720|1080|1440|2160)p?|\d{3,5}k)(?!\d)/g;

/**
 * Are these the same film: the HLS and the DASH version, another server's
 * copy, the parts of a master nobody could read (`unread`)?
 */
export function sameFilm(a, b, unread = false) {
  if (sameStream(a.url, b.url) || names(a, b.url) || names(b, a.url)) return true;
  if (a.unknown || b.unknown || a.live !== b.live) return false;
  if (!a.live && !sameLength(a.duration, b.duration, 0.5)) return false;
  if (a.children.some((c) => b.children.some((d) => sameStream(c.url, d.url)))) return true;
  // The same pieces. A live playlist moves on, but two that were read together have some in common.
  const shared = (a.live ? a.pieces : a.pieces.slice(0, 1)).some((p) => p.url && (b.live ? b.pieces : b.pieces.slice(0, 1)).some((q) => q.url === p.url));
  if (shared && sameQuery(a.opening, b.opening)) return true;
  // The rest is likeness, and rooms, cameras and "?video=…" are as like as that.
  if (a.live || bare(a.url) === bare(b.url)) return false;
  const [p, q] = [words(a.url), words(b.url)];
  const plain = (w) => FORMAT.test(w);
  if (p.join("/") === q.join("/")) return !p.every(plain); // on another server
  const folder = p.slice(0, -1).join("/") === q.slice(0, -1).join("/");
  // "720p.m3u8" and "480p.m3u8" side by side, after a master that could not be read.
  if (folder && unread && !a.master && !b.master && p.at(-1).replace(SIZE, "") === q.at(-1).replace(SIZE, "")) return true;
  // Something in common that names the film (a long id, if it is not HLS here
  // and DASH there), and otherwise only words about the format.
  const both = p.filter((w) => q.includes(w));
  const named = a.type !== b.type ? folder || both.some((w) => !plain(w)) : both.some((w) => w.length >= 10 && /\d/.test(w));
  return named && [...p, ...q].every((w) => both.includes(w) || plain(w));
}

/**
 * Only whole films: without subtitles and the like, and without the playlists
 * that a master names, which are parts of it. Live sites (Twitch) rotate those
 * addresses, so any live playlist that the same player asked for
 * (`together`) is a part of its live master, too.
 */
export function wholeFilms(streams, together = () => true) {
  const isPart = (s) => streams.some((m) => m.master && (names(m, s.url) || (m.live && s.live && s.type === "HLS" && !s.named && together(m, s))));
  return streams.filter((s) => s.master || !(s.aside || isPart(s)));
}

// --- Comparing ----------------------------------------------------------------------

// Each rule compares two films: above zero speaks for the first, below for the
// second, zero for neither.
const sure = (d, least) => (Math.abs(d) >= least ? d : 0);
const yes = (a, b) => (a == null || b == null ? 0 : a - b);
// One that could be read next to one that could not: to the frame as long as
// the player's film it is that, and a bit off it is another one.
const alone = ({ off, exact, settled, slop }) => (off <= Math.max(settled, slop) ? 1 : off > exact ? -1 : 0);
const FACTS = [
  // The seconds in the buffer are the seconds that were fetched.
  (a, b) => sure(yes(a.agrees, b.agrees), 0.4),
  // The length. (Of a live stream there is none to compare.)
  (a, b) => {
    if (a.live || b.live || (a.off == null && b.off == null)) return 0;
    if (a.off == null) return -alone(b);
    return b.off == null ? alone(a) : sure(b.off - a.off, Math.max(a.settled, 3 * Math.min(a.off, b.off)));
  },
  // The size of the picture.
  (a, b) => yes(a.fits, b.fits),
];
const HINTS = [
  (a, b) => a.named - b.named, // the player says so, but nobody could read it
  (a, b) => a.own - b.own, // asked for by the player's own frame
];
const CLOCK = [
  (a, b) => !!b.theirs.length - !!a.theirs.length, // could be another player's
  (a, b) => a.began - b.began, // asked for while this player was loading
  (a, b) => sure(yes(a.lately, b.lately), 0.4), // the pieces, counting only those asked for since then
  (a, b) => yes(a.touched, b.touched), // any of its files was read at all
];

function beats(a, b, hints) {
  for (const rules of [FACTS, hints]) {
    const votes = rules.map((rule) => Math.sign(rule(a, b)));
    const [pro, contra] = [votes.includes(1), votes.includes(-1)];
    if (pro || contra) return pro && !contra;
  }
  return false;
}

/**
 * Players that began one after the other, each asking for its own film: the
 * first film is the first player's, and so on. Only when all took about as
 * long to ask, compared to the time between them; else it is no pattern.
 * @returns {(film: Stream[]) => object|undefined} whose it is
 */
function inTurn(films, loads) {
  const first = (film) => Math.min(...film.map((s) => s.first || Infinity));
  const asked = films.toSorted((a, b) => first(a) - first(b));
  const began = loads.toSorted((a, b) => a.since - b.since);
  if (asked.length !== began.length || began.length < 2 || !began[0].since) return () => {};
  const delays = asked.map((f, i) => first(f) - began[i].since);
  const apart = Math.min(...began.slice(1).map((l, i) => l.since - began[i].since));
  if (!(Math.max(...delays) - Math.min(...delays) < apart / 2)) return () => {};
  return (film) => began[asked.findIndex((f) => f.includes(film[0]))];
}

/**
 * Picks the stream(s) `video` plays.
 * @param {VideoInfo} video from inspect() (src/button/inspect.js)
 * @param {Stream[]} streams parsed manifests, each with `first` and `time` (when it was first
 *   and last asked for), `from` (who asked), `elsewhere` (that was another frame or a worker)
 *   and `named` (the page's player says it plays this one)
 * @returns {{ streams: Stream[], why: string|null }} all in `streams` are this same film, best first
 */
export function match(video, streams) {
  const unsure = { streams: [], why: "seenUnsure" };
  const others = (video.others ?? []).filter((o) => o.streamed !== false);
  const loads = [video, ...others].filter((l) => l.since);
  const nearest = (s) => loads.reduce((a, b) => (Math.abs(b.since - s.first) < Math.abs(a.since - s.first) ? b : a));
  const films = wholeFilms(streams, (a, b) => !!video.since && a.from === b.from && nearest(a) === nearest(b));

  const since = video.since ? video.since - LEAD : null;
  const lately = since && video.requests?.filter((r) => r.last >= since);
  let left = films.filter((s) => !clash(s, video));
  // A player without an end is on an ordinary film only if what it holds is
  // what was fetched of that film since it began.
  const isRead = (s, asked = lately ?? video.requests ?? []) => (s.files?.length ? asked.some((r) => s.files.includes(bare(r.url))) : agrees(s, video, asked) >= 0.5);
  if (video.live) left = left.filter((s) => s.live || s.unknown || s.named || isRead(s));
  // Grown, and yet finished: a broadcast that is over by now, or a film whose
  // length the player corrected when it got to the end.
  if (!left.length && video.growing) left = films.filter((s) => !s.live && s.time >= video.since - LEAD && !clash(s, { ...video, growing: false }));
  if (left.some((s) => s.named && !s.unknown)) left = left.filter((s) => s.named);
  // From another frame, or from a worker nobody can place: only with proof.
  const proven = (s) => (s.live ? onAir(video) && !(s.first < video.since - LEAD) : off(s, video) != null && off(s, video) <= exactly(s, video.duration));
  left = left.filter((s) => !s.elsewhere || s.named || proven(s));
  // Its sound on its own, when the master that names both could not be read.
  if (video.width) left = left.filter((s) => !s.sound);
  if (video.width && !left.every((s) => namedSound(s.url))) left = left.filter((s) => s.master || !namedSound(s.url));
  if (!left.length) return { streams: [], why: null };

  // One film each, …
  const unread = streams.some((s) => s.unknown);
  const byFilm = (all) => {
    const groups = [];
    for (const s of all) {
      const group = groups.find((g) => g.some((other) => sameFilm(other, s, unread)));
      if (group) group.push(s);
      else groups.push([s]);
    }
    return groups;
  };
  // The players of this very length, and all the films this frame has for them.
  const twins = [video, ...others.filter((o) => sameLength(o.duration, video.duration, 0.35))];
  const fitting = films.filter((s) => (!s.elsewhere || s.from === "worker") && off(s, video) != null && off(s, video) <= exactly(s, video.duration));
  const whose = inTurn(byFilm(fitting), twins);

  // Once everything is loaded, a player corrects its length to what it got.
  const settled = video.duration && video.buffered?.at(-1)?.[1] > video.duration - 0.5 ? 0.5 : 0.04;
  const most = (values, pick = Math.max) => (values.some((v) => v != null) ? pick(...values.filter((v) => v != null)) : null);
  // … with the best that can be said for any of its addresses.
  const judged = byFilm(left).map((film) => {
    const offs = most(film.map((s) => off(s, video)), Math.min);
    const owner = whose(film);
    return {
      film,
      settled,
      live: film.some((s) => s.live),
      off: offs,
      exact: Math.max(...film.map((s) => exactly(s, video.duration))),
      slop: Math.max(...film.map((s) => s.slop ?? 0)),
      agrees: most(film.map((s) => agrees(s, video))),
      lately: lately ? most(film.map((s) => agrees(s, video, lately))) : null,
      fits: most(film.map((s) => fits(s, video))),
      named: film.some((s) => s.named),
      own: film.some((s) => !s.elsewhere),
      touched: most(film.map((s) => (s.files?.length ? +!!video.requests?.some((r) => s.files.includes(bare(r.url))) : null))),
      began: since ? most(film.map((s) => (s.first >= since ? 2 : s.time >= since ? 1 : 0))) : 0,
      // The players of this frame that were loading when this was asked for,
      // if nothing speaks against it being that one's …
      theirs: owner ? [owner].filter((l) => l !== video) : others.filter((o) => o.since && film.some((s) => s.first && s.first >= o.since - LEAD && !clash(s, o))),
      // … or its length is clearly the other one's.
      surelyTheirs: offs != null && others.some((o) => film.some((s) => !clash(s, o) && off(s, o) != null && off(s, o) + Math.max(0.1, settled) < offs)),
    };
  });

  // More films of this length than players that could have asked for them: the
  // next one was fetched ahead. Then it says nothing when each was asked for.
  const alike = video.growing ? [] : judged.filter((j) => !(video.live && j.live) && (!video.duration || (j.off != null && j.off <= j.exact)));
  const askers = [video, ...others.filter((o) => !o.live && alike.some((j) => j.film.some((s) => !clash(s, o))))];
  const hints = alike.length > askers.length ? HINTS : [...HINTS, ...CLOCK];
  let best = judged.find((a) => judged.every((b) => a === b || beats(a, b, hints)));
  if (!best && video.since && !others.length) {
    // This frame has had one player only, and what is left has to the frame the
    // same odd length: one film on two servers. (Clips of 8.0 s are many, and
    // nobody loads the same seconds twice.)
    const tied = judged.filter((a) => a.own && a.off != null && a.off <= a.exact && !judged.some((b) => beats(b, a, hints)));
    const lengths = tied.flatMap((t) => t.film.map((s) => s.duration));
    const odd = lengths.every((l) => Math.abs(l - Math.round(l)) > 0.05) && Math.max(...lengths) - Math.min(...lengths) < 0.1;
    if (odd && tied.filter((t) => t.agrees > 0).length < 2 && judged.every((b) => tied.includes(b) || tied.some((t) => beats(t, b, hints)))) best = { ...tied[0], film: tied.flatMap((t) => t.film) };
  }
  if (!best) return unsure;
  if (best.surelyTheirs) return { streams: [], why: null };

  // Is it another player's after all? That one had just begun when this was
  // asked for and this one had not; or this one cannot say how long its film is.
  const neighbours = others.filter((o) => o.player == null || o.player !== video.player);
  const taken = best.theirs.some((o) => neighbours.includes(o));
  if (taken && !best.named && (!best.began || !(video.duration || (video.live && best.live)))) return unsure;
  // The next film, then? Unless the seconds of this one are in the buffer, and
  // it is no neighbour that fetched them.
  const fetched = best.agrees >= 0.5 && !neighbours.some((o) => best.film.some((s) => !clash(s, o)));
  if ((others.length || judged.length > 1) && best.off > best.exact && !fetched) return unsure;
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
  const twins = (video.others ?? []).filter((o) => o.streamed && sameLength(o.duration, video.duration, Math.max(0.6, video.duration * 0.01)));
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
