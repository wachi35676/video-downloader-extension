// Joins picture and sound into one MP4, copied as they are.
//
// Every packet gets its place on one clock, which starts with the first whole
// picture. It is the media's own clock: the sound often has its own playlist,
// and that one may well start a little before or after the picture's. Where a
// stream was cut (a discontinuity), its clock starts anew; there the next part
// goes right behind the last one, picture and sound by the same amount.

import { ALL_FORMATS, BufferSource, EncodedPacket, EncodedPacketSink, Input, UnsupportedInputFormatError } from "mediabunny";
import { UserError, damaged } from "./errors.js";
import { mostFrom } from "./guard.js";
import { isLocked } from "./mp4.js";

const TS_WRAP = 2 ** 33 / 90_000; // MPEG-TS clocks start over after this many seconds

// --- Reading -------------------------------------------------------------

/** { kind, codec, config, matrix, language, id } of a Mediabunny track. */
export async function describe(track) {
  const kind = track.isVideoTrack() ? "video" : "audio";
  const [codec, config, language] = await Promise.all([track.getCodec(), track.getDecoderConfig(), track.getLanguageCode()]);
  const matrix = kind === "video" ? await track.getTransformationMatrix() : null;
  return { kind, id: track.id, codec, config, language: language === "und" ? null : language, matrix };
}

// AAC and MP3 segments without a container say when they start in an ID3 tag.
export function packedAudioStart(bytes) {
  if (String.fromCharCode(...bytes.subarray(0, 3)) !== "ID3") return null;
  const size = (i) => (bytes[i] << 21) | (bytes[i + 1] << 14) | (bytes[i + 2] << 7) | bytes[i + 3];
  const end = Math.min(bytes.length, 10 + size(6));
  const owner = "com.apple.streaming.transportStreamTimestamp";
  for (let at = 10; at + 10 < end; ) {
    const length = size(at + 4);
    const body = at + 10;
    if (String.fromCharCode(...bytes.subarray(at, at + 4)) === "PRIV" && String.fromCharCode(...bytes.subarray(body, body + owner.length)) === owner) {
      const clock = new DataView(bytes.buffer, bytes.byteOffset + body + owner.length + 1, 8).getBigUint64(0);
      return Number(clock & 0x1ffffffffn) / 90_000;
    }
    if (!length) break;
    at = body + length;
  }
  return null;
}

/**
 * A segment (see segments.js) as Mediabunny reads it: { input, size, base, isTs, wraps }.
 * `base` has to be added to its times; `wraps`: they start over now and then.
 */
export function openSegment({ bytes, init }, segment, initInput = null) {
  let whole = bytes;
  if (init) {
    whole = new Uint8Array(init.length + bytes.length);
    whole.set(init);
    whole.set(bytes, init.length);
  }
  if (isLocked(whole)) throw new UserError("errDrm");
  const packed = packedAudioStart(bytes);
  const isTs = whole[0] === 0x47;
  return {
    input: new Input({ source: new BufferSource(whole), formats: ALL_FORMATS, ...(isTs && initInput && { initInput }) }),
    size: whole.length,
    base: (packed ?? 0) + (segment.shift ?? 0),
    isTs,
    wraps: isTs || packed != null,
  };
}

async function packetsOf(track, base, most) {
  const sink = new EncodedPacketSink(track);
  const packets = [];
  let bytes = 0;
  for (let p = await sink.getFirstPacket(); p; p = await sink.getNextPacket(p)) {
    if ((bytes += p.byteLength) > most) throw new UserError("errDamaged");
    packets.push(base ? p.clone({ timestamp: p.timestamp + base }) : p);
  }
  return packets;
}

/** One playlist's segments, each opened once and dropped when it is used up. */
class Lane {
  #segments;
  #opened = new Map(); // index -> promise
  #used = new Map(); // index -> how many tracks are done with it
  #ids = {}; // the track of each kind that was taken first
  #earlier = null; // an opened TS segment, for later ones that lack the codec's data

  constructor(list, kinds, segments) {
    this.list = list;
    this.kinds = kinds;
    this.#segments = segments;
  }

  /** { video, audio, wraps }: each a described track with its `packets`, or null. */
  open(i) {
    if (!this.#opened.has(i)) {
      const opened = this.#open(this.list[i]).catch((e) => {
        throw damaged(e);
      });
      opened.catch(() => {});
      this.#opened.set(i, opened);
    }
    return this.#opened.get(i);
  }

  /** One track is done with it. When all of `kinds` are, its memory is freed. */
  release(i) {
    const used = (this.#used.get(i) ?? 0) + 1;
    this.#used.set(i, used);
    if (used < this.kinds.length) return;
    this.#opened.delete(i);
    this.#segments.release(this.list[i]);
  }

  async #open(segment) {
    const got = await this.#segments.get(segment);
    if (!got.bytes.length) return { video: null, audio: null, wraps: false };
    const { input, size, base, isTs, wraps } = openSegment(got, segment, this.#earlier);
    const found = { video: null, audio: null, wraps };
    const tracks = await input.getTracks().catch((e) => {
      if (segment.key) throw new UserError("errEncrypted", e.message); // the wrong key gives noise
      // Some servers send a web page once the address has expired.
      throw e instanceof UnsupportedInputFormatError ? new UserError("errNotVideo") : e;
    });
    for (const kind of this.kinds) {
      const same = tracks.filter((t) => t.type === kind);
      const track = same.find((t) => t.id === this.#ids[kind]) ?? same[0];
      if (!track) continue;
      this.#ids[kind] ??= track.id;
      found[kind] = { ...(await describe(track)), packets: await packetsOf(track, base, mostFrom(size)) };
      if (!found[kind].codec || !found[kind].packets.length) found[kind] = null;
    }
    if (isTs) this.#earlier ??= input;
    return found;
  }
}

// --- The clock -----------------------------------------------------------

/** `time`, or if its clock wraps, the nearest to `reference` of all that it may stand for. */
export const near = (time, reference, wraps) => (wraps ? time + TS_WRAP * Math.round((reference - time) / TS_WRAP) : time);

// Decoding can only start with a key frame, and the few pictures shown before
// it but sent after it need ones that are not there.
function fromKeyFrame(packets) {
  const key = packets.findIndex((p) => p.type === "key");
  return key < 0 ? [] : packets.slice(key).filter((p) => p.timestamp >= packets[key].timestamp);
}

/**
 * Where a run of packets starts and ends: { first, last, end }, in seconds of
 * its own clock. `alone`: how long a picture stays that has none beside it.
 */
function span(packets, alone = 0) {
  let first = Infinity;
  let last = -Infinity;
  let end = -Infinity;
  for (const p of packets) {
    first = Math.min(first, p.timestamp);
    last = Math.max(last, p.timestamp);
    end = Math.max(end, p.timestamp + p.duration);
  }
  // Some containers do not say how long the last picture stays.
  if (end <= last) end = last + (packets.length > 1 ? (last - first) / (packets.length - 1) : alone);
  return { first, last, end };
}

/**
 * Where each segment of the leading track goes. That is the picture, or the
 * sound when there is no picture. at(i) gives
 *   offset   seconds to add to the media's own times, null: leave it out
 *   start, end, raw   where it lies in the file, and where it started in its
 *            own times; those of the last segment that had something
 *   empty    nothing of the leading track in it
 *   fresh    a new clock: decoding starts anew
 */
class Clock {
  #places = [];

  /** `fits(track)`: can it go into the file's track? */
  constructor(lane, kind, fits) {
    Object.assign(this, { lane, kind, fits });
  }

  at(i) {
    return (this.#places[i] ??= this.#place(i));
  }

  async #place(i) {
    const { list } = this.lane;
    const before = i > 0 ? await this.at(i - 1) : { index: null, offset: null, start: 0, end: 0, raw: 0 };
    const { [this.kind]: track, wraps } = await this.lane.open(i);
    const started = before.index != null;
    let fresh = !started || list[before.index].part !== list[i].part;
    const nothing = { ...before, offset: fresh || track ? null : before.offset, empty: true };
    if (!track || !this.fits(track)) return nothing;

    if (!fresh) {
      const own = span(track.packets, list[i].duration);
      const raw = near(own.first, before.raw, wraps);
      const offset = before.offset ?? before.start - before.raw;
      const start = raw + offset;
      const planned = list[i].start - list[before.index].start;
      // A clock that jumps without notice, unless the playlist has the same
      // gap, or segments that reach into the next one.
      fresh = Math.abs(start - before.end) > 0.25 && Math.abs(start - before.start - planned) > Math.max(1, list[i].duration / 2);
      if (!fresh) return { index: i, offset: offset + raw - own.first, start, end: start + own.end - own.first, raw };
    }
    const packets = this.kind === "video" ? fromKeyFrame(track.packets) : track.packets;
    if (!packets.length) return nothing;
    const own = span(packets, list[i].duration);
    const start = started ? before.end : 0;
    return { index: i, offset: start - own.first, start, end: start + own.end - own.first, raw: own.first, fresh: true };
  }
}

/** Parts of a list: [{ part, from, to, start, duration }] by index and playlist time. */
function partsOf(list) {
  const parts = [];
  list.forEach((s, i) => {
    if (parts.at(-1)?.part !== s.part) parts.push({ part: s.part, from: i, to: i, start: s.start, duration: 0 });
    parts.at(-1).to = i;
    parts.at(-1).duration += s.duration;
  });
  return parts;
}

/**
 * For each segment of the sound: { index, time } of the picture's segment that
 * plays with it and the playlist time there; null when the picture has no such
 * part. The two lists' own durations may be rounded differently, so times
 * compare by how far into the part they are. `time` is null where a list does
 * not say how long its segments are.
 */
export function matchLists(sound, picture) {
  const theirs = partsOf(picture);
  const ours = partsOf(sound);
  const byPart = new Map(theirs.toReversed().map((q) => [q.part, q]));
  const common = ours.some((p) => byPart.has(p.part));
  const partner = (p, n) => byPart.get(p.part) ?? (!common && ours.length === theirs.length ? theirs[n] : null);
  return ours.flatMap((p, n) => {
    const q = partner(p, n);
    if (q && !(q.duration && p.duration)) return sound.slice(p.from, p.to + 1).map(() => ({ index: q.from, time: null }));
    const scale = q ? q.duration / p.duration : 1;
    let index = q?.from;
    return sound.slice(p.from, p.to + 1).map((s) => {
      if (!q) return null;
      const time = q.start + (s.start - p.start) * scale;
      while (index < q.to && picture[index + 1].start <= time + 0.01) index++;
      return { index, time };
    });
  });
}

// --- The sound -----------------------------------------------------------

// A frame of silence, AAC-LC, by number of channels.
const SILENCE = {
  1: [0x01, 0x18, 0x20, 0x07],
  2: [0x21, 0x10, 0x04, 0x60, 0x8c, 0x1c],
};

const MOST_SILENCE = 3600; // more, in seconds, is a clock gone wrong; it stays a gap

const RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

// How many channels the frames themselves have; HE-AAC v2 makes two of one.
// AudioSpecificConfig: 5 bits of type, 4 of rate (15: 24 more follow), 4 of channels.
function channelsOf({ description, numberOfChannels }) {
  if (!description) return numberOfChannels;
  const bytes = new Uint8Array(description.buffer ?? description, description.byteOffset ?? 0, description.byteLength);
  const explicitRate = (((bytes[0] & 7) << 1) | (bytes[1] >> 7)) === 15;
  return bytes[0] >> 3 === 31 ? null : (bytes[explicitRate ? 4 : 1] >> 3) & 15;
}

/** A silent AAC frame that fits the track, or null. */
export function silentFrame({ codec, config }) {
  const frame = codec === "aac" && SILENCE[channelsOf(config)];
  // No other rate exists, and one of 16 MHz would make an hour 56 million frames.
  const rate = RATES.indexOf(config.sampleRate);
  if (!frame || rate < 0) return null;
  if (config.description) return Uint8Array.from(frame);
  // Frames from MPEG-TS and .aac carry an ADTS header each; all must.
  const length = frame.length + 7;
  const profile = 1; // LC
  const channels = config.numberOfChannels;
  return Uint8Array.from([
    0xff,
    0xf1,
    (profile << 6) | (rate << 2) | (channels >> 2),
    ((channels & 3) << 6) | (length >> 11),
    (length >> 3) & 0xff,
    ((length & 7) << 5) | 0x1f,
    0xfc,
    ...frame,
  ]);
}

/**
 * Sound frames all last the same, and many players just play them one after
 * the other. So they are laid end to end, which also irons out rounded times;
 * where frames are missing goes silence, and frames that come twice go. Three
 * quarters of a frame count as missing: that puts the next one a quarter off
 * the other way, far enough from having to be corrected back.
 */
class SoundLine {
  #next = null;
  #silent;
  #quiet = MOST_SILENCE; // seconds that may still be filled

  constructor(track) {
    this.config = track.config;
    this.codec = track.codec;
    this.#silent = silentFrame(track);
  }

  // The exact length of a frame, which containers round to their own clock.
  #length(packet) {
    if (this.codec !== "aac") return packet.duration;
    const frames = Math.max(1, Math.round((packet.duration * this.config.sampleRate) / 1024));
    return (frames * 1024) / this.config.sampleRate;
  }

  /** The packets to write for one that belongs at `time`. */
  *place(packet, time) {
    const length = this.#length(packet);
    this.#next ??= time;
    let drift = time - this.#next;
    if (!length) this.#next = Math.max(time, this.#next);
    else if (drift <= -0.75 * length) return;
    else if (drift >= 0.75 * length && (!this.#silent || drift > this.#quiet)) this.#next = time;
    else {
      this.#quiet -= Math.max(0, drift);
      for (; drift >= 0.75 * length; drift -= length) {
        yield new EncodedPacket(this.#silent, "key", this.#next, length);
        this.#next += length;
      }
    }
    yield packet.clone({ timestamp: this.#next, duration: length });
    this.#next += length;
  }
}

// --- Joining -------------------------------------------------------------

// The segment that is most typical: the first of the longest stretch with one
// clock and one init section. What comes before it may be an advert.
function typical(list) {
  const stretches = new Map();
  list.forEach((s, i) => {
    const name = `${s.part} ${s.map?.url} ${s.map?.offset}`;
    if (!stretches.has(name)) stretches.set(name, { from: i, seconds: 0 });
    stretches.get(name).seconds += s.duration;
  });
  return [...stretches.values()].reduce((a, b) => (b.seconds > a.seconds ? b : a)).from;
}

// The first track of a kind from there on. Sound may set in a little late.
async function findTrack(lane, kind) {
  const from = typical(lane.list);
  for (let i = from; i < Math.min(from + 4, lane.list.length); i++) {
    const track = (await lane.open(i))[kind];
    if (track) return { ...track, first: track.packets.find((p) => p.type === "key") ?? track.packets[0] };
  }
  return null;
}

const sameBytes = (a, b) => a === b || (!!a && !!b && a.byteLength === b.byteLength && new Uint8Array(a.buffer ?? a, a.byteOffset, a.byteLength).every((x, i) => x === new Uint8Array(b.buffer ?? b, b.byteOffset, b.byteLength)[i]));

/**
 * Joins a stream's segments. `picture` and `sound` are lists (hls.js); when
 * `together`, the sound is inside the picture's segments. `skipped`: parts
 * left out of the picture's list, whose sound goes too.
 *
 * `ready({ picture, sound })` hears what was found before anything is written,
 * and may throw. `wrote(seconds)` hears how far it is.
 */
export async function joinSegments({ picture, sound, together, skipped = new Set() }, segments, writer, { ready, wrote } = {}) {
  const pictureLane = picture && new Lane(picture, together ? ["video", "audio"] : ["video"], segments);
  const soundLane = together ? pictureLane : sound && new Lane(sound, ["audio"], segments);
  const video = pictureLane && (await findTrack(pictureLane, "video"));
  const audio = soundLane && (await findTrack(soundLane, "audio"));
  ready?.({ picture: video, sound: audio });
  if (together) pictureLane.kinds = [video && "video", audio && "audio"].filter(Boolean);
  if (video) writer.add(video);
  if (audio) writer.add(audio);
  await writer.start();

  // Parts in another codec cannot go into the same track. They are cut-ins.
  const fits = (track) => track.codec === (track.kind === "video" ? video : audio)?.codec;
  const lead = video ? "video" : "audio";
  const clock = new Clock(video ? pictureLane : soundLane, lead, fits);
  const match = video && audio && !together ? matchLists(sound, picture) : null;
  const line = audio && new SoundLine(audio);

  async function* pictures() {
    let config = video.config;
    let marked = false; // the parameters were changed once: repeat them from now on
    let until = 0; // the last picture stays at least that long
    for (let i = 0; i < picture.length; i++) {
      const { offset, start, end, fresh, empty } = await clock.at(i);
      if (!empty) {
        const own = (await pictureLane.open(i)).video;
        // Other parameters than the file's (H.264 and HEVC: SPS, PPS) travel
        // with each key frame, where every decoder looks for them.
        if (!sameBytes(own.config.description, config.description)) {
          marked = true;
          config = own.config;
        }
        const extra = marked ? parameterSets(own) : null;
        let packets = fresh ? fromKeyFrame(own.packets) : own.packets;
        // What the next segment shows again is left to that one, as far as
        // nothing before it needs it.
        const next = i + 1 < picture.length ? await clock.at(i + 1) : null;
        if (next && !next.empty && !next.fresh && next.start < end) {
          let last = packets.length - 1;
          while (last > 0 && packets[last].timestamp + offset > next.start - 0.002) last--;
          packets = packets.slice(0, last + 1);
        }
        // If there still is something in the way, this segment runs a touch
        // faster, to be in step again at its end.
        const late = until - start > 0.002 && end - until > 0.1 ? until - start : 0;
        const pace = late ? 1 - late / (end - start) : 1;
        const { last } = span(packets);
        for (const p of packets) {
          const left = end - (p.timestamp + offset);
          const time = end - left * pace;
          const duration = (p.duration || (p.timestamp < last ? 0 : left)) * pace;
          const data = extra && p.type === "key" ? joinBytes(extra, p.data) : p.data;
          yield new EncodedPacket(data, p.type, time, duration);
          // How long pictures stay is often said wrongly, by a few milliseconds.
          until = Math.max(until, time + duration / 2);
        }
      }
      pictureLane.release(i);
    }
  }

  async function* sounds() {
    const { list } = soundLane;
    let own = null; // { part, offset } of a clock unrelated to the picture's
    let until = 0; // where the last sound ended
    for (let i = 0; i < list.length; i++) {
      const { audio: track, wraps } = await soundLane.open(i);
      const { part, duration } = list[i];
      const cutOut = match && !match[i] && skipped.has(part);
      if (track && fits(track) && !cutOut) {
        const { first, end } = span(track.packets);
        let offset = null;
        if (lead === "audio") ({ offset } = await clock.at(i));
        else {
          const place = match && !match[i] ? null : await clock.at(match ? match[i].index : i);
          if (own?.part === part) ({ offset } = own);
          else if (!place) own = { part, offset: (offset = until - first) }; // no such part in the picture
          else if (place.offset != null) {
            const raw = near(first, place.raw, wraps);
            offset = place.offset + raw - first;
            // Many seconds off: the two playlists' clocks are unrelated.
            const planned = match?.[i].time != null ? place.start + match[i].time - picture[place.index].start : first + offset;
            if (Math.abs(first + offset - planned) > Math.max(5, 2 * duration)) own = { part, offset: (offset = planned - first) };
          }
        }
        if (offset != null) {
          until = end + offset;
          // The same frames at another rate would play too fast or too slow;
          // silence takes their place.
          const { sampleRate, numberOfChannels } = track.config;
          if (sampleRate === audio.config.sampleRate && numberOfChannels === audio.config.numberOfChannels) {
            for (const p of track.packets) {
              const time = p.timestamp + offset;
              if (time + p.duration > 0.0005) yield* line.place(p, time);
            }
          }
        }
      }
      soundLane.release(i);
    }
  }

  await merge({ video: video && pictures(), audio: audio && sounds() }, writer, { video, audio }, wrote);
}

/** Joins two tracks of plain files (Mediabunny's), on the clock they share. */
export async function joinTracks({ picture, sound }, writer, { ready, wrote } = {}) {
  const [video, audio] = await Promise.all([picture && firstOf(picture), sound && firstOf(sound)]);
  ready?.({ picture: video, sound: audio });
  if (video) writer.add(video);
  if (audio) writer.add(audio);
  await writer.start();
  // Files made for players that are fed piece by piece often start a moment
  // late. Times before zero are meant: the file says to skip that much.
  const [v, a] = [video, audio].map((track) => track?.first.timestamp ?? Infinity);
  const start = Math.max(0, v - a > 1 ? a : Math.min(v, video ? v : a));
  await merge({ video: video && packetsFrom(picture, start), audio: audio && packetsFrom(sound, start) }, writer, { video, audio }, wrote);
}

async function firstOf(track) {
  const first = await new EncodedPacketSink(track).getFirstPacket();
  return first && { ...(await describe(track)), first };
}

async function* packetsFrom(track, start) {
  const sink = new EncodedPacketSink(track);
  for (let p = await sink.getFirstPacket(); p; p = await sink.getNextPacket(p)) {
    if (!start) yield p;
    else if (p.timestamp + p.duration - start > 0.0005) yield p.clone({ timestamp: p.timestamp - start });
  }
}

// Writes the packets of both tracks in the order they play.
async function merge(packets, writer, tracks, wrote) {
  const heads = {};
  const kinds = Object.keys(packets).filter((kind) => packets[kind]);
  const advance = async (kind) => {
    const { done, value } = await packets[kind].next();
    heads[kind] = done ? null : value;
  };
  for (const kind of kinds) await advance(kind);
  for (let count = 0; ; count++) {
    let kind = null;
    for (const k of kinds) if (heads[k] && (!kind || heads[k].timestamp < heads[kind].timestamp)) kind = k;
    if (!kind) return;
    await writer.write(kind, heads[kind], tracks[kind].config);
    if (count % 50 === 0) wrote?.(writer.seconds);
    await advance(kind);
  }
}

function joinBytes(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

/** A decoder configuration's SPS and PPS (and VPS) as they stand in the stream, or null. */
export function parameterSets({ codec, config }) {
  const d = config.description && new Uint8Array(config.description.buffer ?? config.description, config.description.byteOffset ?? 0, config.description.byteLength);
  if (!d || (codec !== "avc" && codec !== "hevc")) return null;
  const units = [];
  const take = (at) => {
    const length = (d[at] << 8) | d[at + 1];
    units.push(d.subarray(at + 2, at + 2 + length));
    return at + 2 + length;
  };
  if (codec === "avc") {
    let at = 6;
    for (let n = d[5] & 31; n > 0; n--) at = take(at);
    for (let n = d[at++]; n > 0; n--) at = take(at);
  } else {
    let at = 23;
    for (let arrays = d[22]; arrays > 0; arrays--) {
      const n = (d[at + 1] << 8) | d[at + 2];
      at += 3;
      for (let i = 0; i < n; i++) at = take(at);
    }
  }
  const width = (d[codec === "avc" ? 4 : 21] & 3) + 1; // bytes of a unit's length
  return units.reduce((out, unit) => {
    const next = new Uint8Array(width + unit.length);
    for (let i = 0; i < width; i++) next[i] = unit.length >>> (8 * (width - 1 - i));
    next.set(unit, width);
    return joinBytes(out, next);
  }, new Uint8Array(0));
}
