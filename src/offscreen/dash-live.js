// Live DASH. Mediabunny follows HLS playlists, but knows no DASH. So it gets
// playlists that are written here, at made-up addresses, with the real
// addresses of the segments in them. Whenever it asks for one again, the
// manifest is asked for again.

import { Count, children, choose, periodsOf, read, segmentsOf } from "./dash.js";
import { UserError } from "./errors.js";
import { dateLine, startOf } from "./live-clock.js";
import { patiently } from "./net.js";

const VIRTUAL = "https://bvdl.invalid/";
const FRESH_MS = 1000; // one answer does for the playlists of picture and sound
const KEPT = 1000; // segments that may be listed again after they were gone
const FILES_READ = 4; // for their times, of those that a window starts with
const CLOSE = 0.05; // seconds

const placeOf = (s) => `${s.part}|${Math.round(s.time * 1000)}`;
const addressOf = (s) => `${s.url}|${s.offset}`;

/**
 * Gives the segments of a live window numbers that stay. The manifest's own
 * often count from the window's start: for a reader of HLS nothing would change.
 *
 * A segment is known again by its place in time. Its address does not always
 * stay the same: Facebook now and then writes all of them another way, others
 * sign them anew each time. It only has to do where every window starts at zero.
 */
export class Window {
  #numbers = new Map(); // of each place and each address
  #cuts = []; // the numbers of those that begin a period
  #next = 0;
  #newest = null;
  #before = []; // the last window
  #timeless = false;

  /** { segments, number, cuts, fresh }: `number` is that of the first; `fresh` are those never listed before. */
  slide(segments) {
    if (!segments.length) return { segments, number: this.#next, cuts: this.#cuts, fresh: [] };
    const last = segments.at(-1);
    const stands = this.#before.length && placeOf(this.#before[0]) === placeOf(segments[0]);
    if (stands && this.#before.findIndex((s) => addressOf(s) === addressOf(segments[0])) > 0) this.#timeless = true;
    this.#before = segments;

    let known = -1; // the last one that is
    let start = this.#next;
    for (const keyOf of this.#timeless ? [addressOf] : [placeOf, addressOf]) {
      known = segments.findLastIndex((s) => this.#numbers.has(keyOf(s)));
      if (known < 0) continue;
      start = this.#numbers.get(keyOf(segments[known])) - known;
      break;
    }
    // Everything unknown, but old: from a server that is far behind the others.
    if (known < 0 && !this.#timeless && last.time < this.#newest?.time) {
      known = segments.length - 1;
      start -= segments.length;
    }

    const fresh = segments.slice(known + 1);
    fresh.forEach((s, i) => {
      if (this.#newest && s.part !== this.#newest.part) this.#cuts.push(start + known + 1 + i);
      this.#newest = s;
    });
    segments.forEach((s, i) => {
      this.#numbers.set(placeOf(s), start + i);
      this.#numbers.set(addressOf(s), start + i);
    });
    for (const [key, number] of this.#numbers) {
      if (number >= start - KEPT) break;
      this.#numbers.delete(key);
    }
    this.#next = Math.max(this.#next, start + segments.length);
    // What came before the first one ever listed has no number.
    const without = Math.max(0, -start);
    return { segments: segments.slice(without), number: start + without, cuts: this.#cuts, fresh };
  }
}

const attr = (value) => `"${String(value).replace(/"/g, "")}"`;
const range = (r) => `${r.length}@${r.offset}`;

function masterPlaylist({ picture, sound }) {
  const main = picture ?? sound;
  const codecs = [picture?.codecs, sound?.codecs].filter(Boolean).join(",");
  const about = [`BANDWIDTH=${main.bandwidth || 1}`];
  if (codecs) about.push(`CODECS=${attr(codecs)}`);
  if (main.width && main.height) about.push(`RESOLUTION=${main.width}x${main.height}`);
  if (picture && sound) about.push(`AUDIO="sound"`);
  return [
    "#EXTM3U",
    "#EXT-X-INDEPENDENT-SEGMENTS",
    ...(picture && sound ? [`#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="sound",NAME="sound",DEFAULT=YES,AUTOSELECT=YES,URI="sound.m3u8"`] : []),
    `#EXT-X-STREAM-INF:${about.join(",")}`,
    picture ? "picture.m3u8" : "sound.m3u8",
  ].join("\n");
}

/** `dates` (segment -> seconds): see live-clock.js. */
export function mediaPlaylist({ segments, number, cuts }, dates, over) {
  const lines = [
    "#EXTM3U",
    "#EXT-X-VERSION:7",
    `#EXT-X-TARGETDURATION:${Math.round(segments.reduce((longest, s) => Math.max(longest, s.duration), 1))}`,
    `#EXT-X-MEDIA-SEQUENCE:${number}`,
    `#EXT-X-DISCONTINUITY-SEQUENCE:${cuts.filter((n) => n <= number).length}`,
  ];
  let map = null;
  segments.forEach((s, i) => {
    if (i && cuts.includes(number + i)) lines.push("#EXT-X-DISCONTINUITY");
    const { url, length } = s.map ?? {};
    const needed = url && `#EXT-X-MAP:URI=${attr(url)}${length == null ? "" : `,BYTERANGE=${attr(range(s.map))}`}`;
    if (needed && needed !== map) lines.push((map = needed));
    if (dates?.has(s)) lines.push(dateLine(dates.get(s)));
    lines.push(`#EXTINF:${s.duration.toFixed(6)},`);
    if (s.length != null) lines.push(`#EXT-X-BYTERANGE:${range(s)}`);
    lines.push(s.url);
  });
  if (over) lines.push("#EXT-X-ENDLIST");
  return lines.join("\n") + "\n";
}

/**
 * The playlists for a live manifest: address -> function for { url, text }, the
 * playlist as it is now. The first is the one that names the others.
 */
export function dashPlaylists(net, manifest, quality) {
  let address = manifest.url;
  let ahead = 0; // the server's clock against ours, in milliseconds
  let like = null; // what was taken at first; the stream stays with that
  const shifts = [0]; // what the times of each part get added; picture and sound use the same
  const kinds = {
    // Of the last one listed: when it ends, its part, and that part's shift.
    picture: { window: new Window(), end: null, part: null, shift: 0 },
    sound: { window: new Window(), end: null, part: null, shift: 0 },
  };

  let given = manifest; // good for the first time
  async function load() {
    const { url, text, date, at } = given ?? (await net.text(address, { fresh: true }));
    given = null;
    if (date) ahead = date - at;
    const now = (Date.now() + ahead) / 1000;
    const mpd = read(text);
    const [moved] = children(mpd, "Location");
    if (moved && URL.canParse(moved.textContent.trim(), url)) address = new URL(moved.textContent.trim(), url).href;
    const over = mpd.getAttribute("type") !== "dynamic";
    const periods = periodsOf(mpd, url, { NOW: Date.now(), clientOffset: ahead });
    // The next advert may be announced already.
    const started = periods.filter(([{ info }]) => over || (info.attributes.availabilityStartTime ?? 0) + (info.attributes.periodStart ?? 0) <= now);
    if (!started.length) throw new UserError("errMpdNoTracks");
    const chosen = choose(started, quality, started.length - 1, like);
    like ??= chosen.at(-1);
    if (!like.picture && !like.sound) throw new UserError("errMpdNoTracks");
    const count = new Count();
    // Known by its start: a period's place in the list changes.
    const listed = async (kind) =>
      (await Promise.all(chosen.map((c) => segmentsOf(net, c[kind], count, over ? null : now)))).flatMap((segments, i) => {
        const part = chosen[i][kind]?.info.attributes.periodStart ?? 0;
        return segments.map((s) => ({ ...s, part }));
      });
    const [picture, sound] = await Promise.all([listed("picture"), listed("sound")]);
    return { picture, sound, over };
  }

  const ask = patiently(net, load, (last) => ({ ...last, over: true }));
  let newest = ask();
  newest.catch(() => {}); // nobody may be listening yet
  let cameAt = Date.now();
  const latest = () => {
    if (Date.now() - cameAt > FRESH_MS) {
      cameAt = Infinity; // whoever asks meanwhile waits for the same one
      newest = ask().finally(() => (cameAt = Date.now()));
    }
    return newest;
  };

  // A date for each segment that does not simply follow the one before it. What
  // its file says is exact; the manifest may be off by a few frames.
  async function datesOf(state, fresh) {
    const jumps = [];
    for (const s of fresh) {
      const gap = s.time + state.shift - state.end;
      const cut = s.part !== state.part;
      if (state.end != null && gap < (cut ? -CLOSE : -s.duration / 2)) {
        // The clock has gone back, but the recording goes on.
        let shift = shifts.findLast((x) => Math.abs(s.time + x - state.end) < CLOSE);
        if (shift == null) shifts.push((shift = state.end - s.time));
        state.shift = shift;
        jumps.push([s, shift]);
      } else if (state.end == null || cut || gap > s.duration / 2) jumps.push([s, state.shift]);
      Object.assign(state, { end: s.time + state.shift + s.duration, part: s.part });
    }
    const read = [jumps[0], ...jumps.slice(1).slice(-FILES_READ)];
    const times = jumps.map(async (jump) => {
      const [s, shift] = jump;
      const start = read.includes(jump) ? await startOf(net, { ...s, shift: s.shift + s.part }).catch(() => null) : null;
      return [s, shift + (start && Math.abs(start.time - s.time) < 10 ? start.time : s.time)];
    });
    return new Map(await Promise.all(times));
  }

  async function playlist(kind) {
    const answer = await latest();
    const window = kinds[kind].window.slide(answer[kind]);
    return mediaPlaylist(window, like.picture && like.sound ? await datesOf(kinds[kind], window.fresh) : null, answer.over);
  }

  const texts = {
    "master.m3u8": () => latest().then(() => masterPlaylist(like)),
    "picture.m3u8": () => playlist("picture"),
    "sound.m3u8": () => playlist("sound"),
  };
  return new Map(Object.entries(texts).map(([name, text]) => [VIRTUAL + name, async () => ({ url: VIRTUAL + name, text: await text() })]));
}
