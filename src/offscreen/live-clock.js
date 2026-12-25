// One clock for a live picture and its sound, when each has a playlist of its
// own.
//
// Mediabunny lays a playlist's first segment where its sequence number says,
// and so forgets how far picture and sound lie apart (half a second is usual).
// What it does heed are dates (EXT-X-PROGRAM-DATE-TIME). So it is given the
// playlists with dates of ours: the media's own clock, as if it had started in
// 1970. They stand at the first segment, and wherever the numbers or the clock
// jump.

import { near, openSegment } from "./join.js";
import { Segments } from "./segments.js";

const ROOM = 3600; // a media clock may start a little below zero
const APART = 10; // further than this, picture and sound do not share a clock
const CLOSE = 2; // how well a clock has to fit to be the one meant
const CUTS = 4; // the last ones in the first window; each costs a request

/** The line that puts the next segment at `seconds`. */
export const dateLine = (seconds) => `#EXT-X-PROGRAM-DATE-TIME:${new Date(Math.round((ROOM + seconds) * 1000)).toISOString()}`;

/** When a segment sets in on the media's own clock, as Mediabunny sees it: { time, wraps }. */
export async function startOf(net, segment) {
  const own = net.branch(); // when a request fails for good, it takes its net with it
  const { input, base, wraps } = openSegment(await new Segments(own, [[segment]]).get(segment), segment);
  return { time: base + (await input.getFirstTimestamp()), wraps };
}

// The playlist with `dates` (sequence number -> seconds) instead of its own.
export function redate(text, dates) {
  let sequence = Number(text.match(/^[ \t]*#EXT-X-MEDIA-SEQUENCE:[ \t]*(\d+)/m)?.[1] ?? 0);
  const lines = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#EXT-X-PROGRAM-DATE-TIME")) continue;
    if (line.startsWith("#EXTINF") && dates.has(sequence)) lines.push(dateLine(dates.get(sequence)));
    if (!line.startsWith("#")) sequence++;
    lines.push(line);
  }
  return lines.join("\n") + "\n";
}

/**
 * `lists`: { picture, sound } as { url, text, segments } (see plan.js). Gives a
 * function that takes "picture" or "sound" and that playlist as it is by now,
 * and returns the text for Mediabunny.
 */
export function onOneClock(net, lists) {
  const shifts = [0]; // what the times of each part get added; picture and sound use the same
  const state = { picture: { next: null }, sound: { next: null } }; // next sequence number, its place `at`, its `shift`

  // Where the two set in, or null: then the playlists stay as they are.
  const first = Promise.all([lists.picture, lists.sound].map(({ segments }) => startOf(net, segments[0]))).then(
    ([picture, sound]) => {
      const time = near(sound.time, picture.time, sound.wraps);
      return Math.abs(time - picture.time) < APART ? { picture: picture.time, sound: time } : null;
    }
  );
  first.catch(() => {});

  async function datesOf(kind, segments, starts) {
    const s = state[kind];
    const dates = new Map();
    const cuts = segments.filter((segment) => segment.spliced);
    const recent = new Set(s.next == null ? cuts.slice(-CUTS) : cuts);
    for (const segment of segments) {
      if (s.next == null) {
        Object.assign(s, { at: starts[kind], shift: 0 });
        dates.set(segment.sequence, s.at);
      } else if (segment.sequence < s.next) continue;
      else if (segment.sequence > s.next || recent.has(segment)) {
        const start = await startOf(net, segment).catch(() => null);
        if (start) {
          const placed = (shift) => near(start.time + shift, s.at, start.wraps);
          // Behind a gap the clock runs on, unless it has gone back.
          if (recent.has(segment) || placed(s.shift) < s.at - CLOSE) {
            let shift = shifts.findLast((x) => Math.abs(placed(x) - s.at) < CLOSE);
            if (shift == null) shifts.push((shift = s.at - start.time));
            s.shift = shift;
          }
          s.at = placed(s.shift);
          dates.set(segment.sequence, s.at);
        }
      }
      s.at += segment.duration;
      s.next = segment.sequence + 1;
    }
    return dates;
  }

  return async (kind, { text, segments }) => {
    const starts = await first.catch(() => null);
    return starts ? redate(text, await datesOf(kind, segments, starts)) : text;
  };
}
