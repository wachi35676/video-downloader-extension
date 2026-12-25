// From the pieces a player was given to one film: which frames, in which order.
//
// The unit for the picture is a group: a key frame and what follows until the
// next one. It can be cut short anywhere, but not begin in the middle. Sound
// can be cut at every frame.

const SLACK = 0.06; // s: less than two frames apart is "right after"
const NEARLY = 0.15; // s: how far a player puts a piece from where it belongs
const same = (a, b) => Math.abs(a - b) < 0.002;

/**
 * @typedef {object} Group
 * @property {number} quality
 * @property {number} start  when its first frame is shown
 * @property {number} end    when its last frame is over
 * @property {{ run: Run, from: number, to: number }[]} parts  frames from..to of these runs, in decoding order
 */

/**
 * In "sequence" mode the browser puts one piece behind the other, and after a
 * jump the player says where that goes on. It takes that from its list: 2.000 s,
 * for a sound that begins at 1.941 s. A recording has to jump, so there would be
 * little gaps in the sound that nobody has heard in the page. The pieces know
 * better: those of one film have one clock. So all that were moved by nearly the
 * same get the shift that most of the picture has. If the seams are worse then,
 * there was a break in the clock itself, and it stays as the browser had it.
 * @param {Run[]} runs  changed in place
 * @param {{ offset: number }[]} pieces  film.pieces; changed, too
 */
export function straighten(runs, pieces) {
  const frames = new Map(); // shift -> how many frames have it; the picture counts before the sound
  for (const { type, piece, at } of runs) frames.set(pieces[piece].offset, (frames.get(pieces[piece].offset) ?? 0) + at.length * (type === "video" ? 1e6 : 1));
  const shifts = [...frames.keys()].sort((a, b) => frames.get(b) - frames.get(a));
  const right = new Map(shifts.map((shift) => [shift, shifts.find((other) => Math.abs(other - shift) < NEARLY)]));
  const by = ({ piece: n }) => right.get(pieces[n].offset) - pieces[n].offset;
  if (!runs.some(by) || seams(runs, by) >= seams(runs, () => 0)) return;
  for (const run of runs) {
    const more = by(run);
    for (let i = 0; i < run.at.length; i++) run.at[i] += more;
  }
  for (const n of new Set(runs.map((run) => run.piece))) pieces[n].offset = right.get(pieces[n].offset);
}

/** Seconds of little gaps and overlaps between one piece and the next, if each were moved `by` so much. */
function seams(runs, by) {
  let sum = 0;
  for (const list of Map.groupBy(runs, (run) => run.type).values()) {
    let end = -Infinity;
    const places = list.map((run) => [run.at.reduce((a, b) => Math.min(a, b)) + by(run), run.at.reduce((most, at, i) => Math.max(most, at + run.lasts[i]), -Infinity) + by(run)]);
    for (const [from, to] of places.sort((a, b) => a[0] - b[0])) {
      const off = Math.abs(from - end);
      if (!same(from, end) && off < 2 * NEARLY) sum += off;
      end = Math.max(end, to);
    }
  }
  return sum;
}

/** Picture: cuts runs into groups. Runs in the order they arrived, all of one SourceBuffer. */
export function groupsOf(runs) {
  const groups = [];
  let last = null; // the group that the next piece may carry on
  for (const run of runs) {
    const n = run.at.length;
    let i = 0;
    // A piece need not begin with a key frame (low-latency streams are cut finer).
    while (i < n && !run.key[i]) i++;
    if (i > 0 && last && last.quality === run.quality && Math.abs(Math.min(...run.at.subarray(0, i)) - last.end) < SLACK) extend(last, run, 0, i);
    while (i < n) {
      let j = i + 1;
      while (j < n && !run.key[j]) j++;
      last = { quality: run.quality, start: Infinity, end: -Infinity, parts: [] };
      extend(last, run, i, j);
      groups.push(last);
      i = j;
    }
  }
  return groups;
}

function extend(group, run, from, to) {
  group.parts.push({ run, from, to });
  for (let i = from; i < to; i++) {
    group.start = Math.min(group.start, run.at[i]);
    group.end = Math.max(group.end, run.at[i] + run.lasts[i]);
  }
}

/** Sound: stretches without a break. */
export function stretchesOf(runs) {
  const groups = [];
  for (const run of runs) {
    let from = 0;
    for (let i = 1; i <= run.at.length; i++) {
      if (i < run.at.length && Math.abs(run.at[i] - run.at[i - 1] - run.lasts[i - 1]) < SLACK) continue;
      const group = { quality: run.quality, start: Infinity, end: -Infinity, parts: [] };
      extend(group, run, from, i);
      groups.push(group);
      from = i;
    }
  }
  return groups;
}

/** Seconds each quality covers. */
export function coverage(groups) {
  const seconds = new Map();
  for (const [quality, list] of Map.groupBy(groups, (g) => g.quality)) {
    let end = -Infinity;
    let sum = 0;
    for (const g of list.sort((a, b) => a.start - b.start)) {
      sum += Math.max(0, g.end - Math.max(end, g.start));
      end = Math.max(end, g.end);
    }
    seconds.set(quality, sum);
  }
  return seconds;
}

/**
 * Lays the groups end to end: those of quality `main` wherever there are any,
 * the best of the others in between.
 * @param {Group[]} groups
 * @param {object} options
 * @param {number} options.main
 * @param {number[]} options.order  qualities, best first
 * @param {boolean} options.anywhere  can a group begin in its middle (sound)?
 * @returns {{ line: { group: Group, from: number, to: number }[], holes: [number, number][], strange: [number, number][] }}
 *   `strange`: stretches that are not in the main quality
 */
export function layOut(groups, { main, order, anywhere = false }) {
  const rank = new Map(order.map((quality, i) => [quality, quality === main ? -1 : i]));
  // Of two that begin together, only the better, then the longer one.
  const sorted = [...groups].sort((a, b) => (same(a.start, b.start) ? rank.get(a.quality) - rank.get(b.quality) || b.end - a.end : a.start - b.start));
  const list = sorted.filter((g, i) => !i || !sorted.slice(Math.max(0, i - 4), i).some((p) => same(p.start, g.start) && p.quality === g.quality));
  const line = [];
  const holes = [];
  const mains = list.filter((g) => g.quality === main);
  const others = list.filter((g) => g.quality !== main);
  let at = Math.min(...list.map((g) => g.start)); // the film is laid out up to here
  let now = null; // the group that lies there

  const put = (group) => {
    const from = anywhere ? Math.max(group.start, at) : group.start;
    if (now && from < at) line.at(-1).to = from; // cut the one before short
    if (now && from > at + SLACK) holes.push([at, from]);
    line.push({ group, from, to: group.end });
    now = group;
    at = group.end;
  };

  let m = 0; // next of mains, o: next of others
  let o = 0;
  for (;;) {
    const useful = (g) => g.end > at + 0.001 && (!now || g.start > now.start || anywhere);
    while (m < mains.length && !useful(mains[m])) m++;
    while (o < others.length && !useful(others[o])) o++;
    const next = mains[m];
    // A main group that follows at once, or begins inside a stand-in.
    if (next && (next.start <= at + SLACK || (now && now.quality !== main && next.start < at))) {
      put(next);
      continue;
    }
    // Something else for the time until then.
    const until = next?.start ?? Infinity;
    let best = null;
    for (let i = o; i < others.length && others[i].start < until - SLACK; i++) {
      const g = others[i];
      if (!useful(g)) continue;
      if (!best) best = g;
      else if (g.start > Math.max(at, best.start) + SLACK && best.start <= at + SLACK) break;
      else if (rank.get(g.quality) < rank.get(best.quality) || (rank.get(g.quality) === rank.get(best.quality) && g.start <= at + SLACK)) best = g;
    }
    if (best) {
      put(best);
      if (at > until) (line.at(-1).to = at = until);
      continue;
    }
    if (!next) break;
    put(next);
  }
  const strange = [];
  for (const { group, from, to } of line) {
    if (group.quality === main) continue;
    if (strange.length && strange.at(-1)[1] >= from - SLACK) strange.at(-1)[1] = to;
    else strange.push([from, to]);
  }
  return { line, holes, strange };
}

/** The frames of one laid-out group: { run, i }, in decoding order. */
export function* framesOf({ group, from, to }) {
  for (const part of group.parts) {
    for (let i = part.from; i < part.to; i++) {
      // By its middle: a sound frame that lies across a cut belongs to one side.
      const middle = part.run.at[i] + part.run.lasts[i] / 2;
      if (middle >= from && middle < to) yield { run: part.run, i };
    }
  }
}
