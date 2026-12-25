// Stretches of time: [[from, to], …] in seconds, in order.

/** All of `a` and `b` as one list; stretches closer together than `slack` become one. */
export function join(ranges, slack = 0) {
  const out = [];
  for (const [from, to] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && from <= last[1] + slack) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

/** `ranges` without the stretch from `from` to `to`. */
export function without(ranges, from, to) {
  return ranges.flatMap(([a, b]) => (b <= from || a >= to ? [[a, b]] : [[a, from], [to, b]].filter(([x, y]) => y > x)));
}

export const covers = (ranges, moment) => ranges.some(([a, b]) => a <= moment && b >= moment);

/**
 * What is still missing of a film of `duration` seconds, given what each of its
 * SourceBuffers has had. Its picture and sound rarely start and stop at the very
 * same moment, so the first and last `EDGE` seconds may be missing. `ended`: the
 * player has said that there is nothing after what it gave.
 */
export function gaps(buffers, duration, hole, ended = false) {
  const EDGE = 0.6;
  const missing = [];
  for (const ranges of buffers) {
    const had = join(ranges, hole);
    let at = 0;
    for (const [a, b] of had) {
      if (a - at > (at === 0 ? EDGE : hole)) missing.push([at, a]);
      at = Math.max(at, b);
    }
    if (duration - at > EDGE && !(ended && had.length)) missing.push([at, duration]);
  }
  return join(missing);
}
