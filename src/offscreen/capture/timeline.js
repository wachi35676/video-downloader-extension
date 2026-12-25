// From the pieces a player was given to one film: which frames, in which order.
//
// The unit for the picture is a group: a key frame and what follows until the
// next one. It can be cut short anywhere, but not begin in the middle. Sound
// can be cut at every frame.

const SLACK = 0.06; // s: less than two frames apart is "right after"
const same = (a, b) => Math.abs(a - b) < 0.002;

/**
 * @typedef {object} Group
 * @property {number} quality
 * @property {number} start  when its first frame is shown
 * @property {number} end    when its last frame is over
 * @property {{ run: Run, from: number, to: number }[]} parts  frames from..to of these runs, in decoding order
 */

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
