// Is what was laid out here what the browser played? It says itself which
// stretches each SourceBuffer held. When the two do not agree, something about
// this player was misread, and its file would be wrong in a way that nobody
// sees before it is watched. Then there is no file.

import { gaps, join, without } from "../../page/capture/ranges.js";

const LOOSE = 0.6; // s: picture and sound of one buffer do not end together, and it only counts what has both
const TIGHT = 0.2; // s

const long = (ranges, than) => ranges.filter(([a, b]) => b - a > than);

/**
 * @param {import("./film.js").Film} film
 * @param {{ type, line, holes }[]} tracks  see plan() in join.js
 * @param {Map<number, [number, number][]>} held  buffer -> all it ever held, as the browser says
 * @returns {string[]} what does not agree
 */
export function differences(film, tracks, held) {
  const out = [];
  for (const { type, line } of tracks) {
    const buffers = new Set(line.flatMap(({ group }) => group.parts.map(({ run }) => film.pieces[run.piece].buffer)));
    const theirs = join([...buffers].flatMap((id) => held.get(id) ?? []), TIGHT);
    const ours = join(line.map(({ from, to }) => [from, to]), TIGHT);
    if (!theirs.length || !ours.length) continue;
    const [start, end] = [ours[0][0], ours.at(-1)[1]];
    // Inside: exactly. At both ends: about.
    const inside = (ranges) => ranges.map(([a, b]) => [Math.max(a, start), Math.min(b, end)]).filter(([a, b]) => b > a);
    const less = long(ours.reduce((rest, [a, b]) => without(rest, a, b), inside(theirs)), TIGHT);
    const more = long(theirs.reduce((rest, [a, b]) => without(rest, a, b), ours), LOOSE);
    const beyond = long(ours.reduce((rest, [a, b]) => without(rest, a, b), theirs), LOOSE);
    if (less.length || beyond.length) out.push(`${type}: the browser had ${JSON.stringify([...less, ...beyond])}`);
    if (more.length) out.push(`${type}: the browser did not have ${JSON.stringify(more)}`);
  }
  return out;
}

/** What of a film of `duration` seconds is not there: stretches that are missing in any track. */
export function missing(tracks, duration, hole) {
  return gaps(tracks.map(({ line }) => line.map(({ from, to }) => [from, to])), duration, hole);
}
