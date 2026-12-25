// Writes the film a player was given into one ordinary MP4, nothing re-encoded.

import { EncodedAudioPacketSource, EncodedPacket, EncodedVideoPacketSource, Mp4OutputFormat, Output } from "mediabunny";
import { parameters, selfContained } from "./parameters.js";
import { coverage, framesOf, groupsOf, layOut, straighten, stretchesOf } from "./timeline.js";

const lines = (quality) => Math.min(quality.width, quality.height);
const CHAT = ["avc", "aac"]; // what every chat app plays
export const HOLE = 0.25; // s: less than this missing, and nobody sees it

/** Decides what goes into the file. `sources`: the MediaSources that are the wanted film. */
export function plan(film, sources) {
  const tracks = [];
  const wanted = film.runs.filter((r) => !r.dropped && sources.has(film.pieces[r.piece].source));
  straighten(wanted, film.pieces);
  for (const type of ["video", "audio"]) {
    const runs = wanted.filter((r) => r.type === type);
    if (!runs.length) continue;
    const groups = [...Map.groupBy(runs, (r) => film.pieces[r.piece].buffer).values()].flatMap(type === "video" ? groupsOf : stretchesOf);
    if (!groups.length) continue;
    const seconds = coverage(groups);
    const most = Math.max(...seconds.values());
    const order = [...seconds.keys()].sort((a, b) => {
      const [qa, qb] = [film.qualities[a], film.qualities[b]];
      return CHAT.includes(qb.codec) - CHAT.includes(qa.codec) || lines(qb) - lines(qa) || seconds.get(b) - seconds.get(a);
    });
    // The best one that is there for a good part of the film; the rest of it is then asked for again.
    const main = order.find((quality) => seconds.get(quality) >= most / 2);
    // Only what can lie in one track with it may fill in: the same codec for
    // the picture, the very same kind of sound.
    const fits = order.filter((quality) => quality === main || (type === "video" && film.qualities[quality].codec === film.qualities[main].codec));
    const { line, holes, strange } = layOut(groups.filter((group) => fits.includes(group.quality)), { main, order: fits, anywhere: type === "audio" });
    // One quality can begin some frames later than another. Those are not worth
    // a film that changes its size: the frame before them is shown a bit longer.
    const slivers = strange.filter(([a, b]) => b - a < HOLE);
    const whole = line.filter(({ group, from }) => group.quality === main || !slivers.some(([a, b]) => from >= a && from < b));
    tracks.push({
      type,
      main,
      quality: film.qualities[main],
      line: whole,
      holes: [...holes, ...slivers].sort((a, b) => a[0] - b[0]),
      strange: strange.filter((stretch) => !slivers.includes(stretch)),
      start: whole[0].from,
      end: whole.at(-1).to,
    });
  }
  return tracks;
}

/**
 * @param {import("./film.js").Film} film
 * @param {ReturnType<typeof plan>} tracks
 * @param {import("mediabunny").Target} target
 */
export async function write(film, tracks, target, { signal, onProgress = () => {} } = {}) {
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: "reserve" }), target });
  // Both tracks keep their distance to each other; only silence before both goes.
  const begin = Math.min(...tracks.map((t) => t.start));
  const shift = begin > 0.1 ? begin : 0;
  const end = Math.max(...tracks.map((t) => t.end));
  const outs = tracks.map((track) => {
    const source = track.type === "video" ? new EncodedVideoPacketSource(track.quality.codec) : new EncodedAudioPacketSource(track.quality.codec);
    const maximumPacketCount = track.line.reduce((n, part) => n + part.group.parts.reduce((m, p) => m + p.to - p.from, 0), 0);
    output[track.type === "video" ? "addVideoTrack" : "addAudioTrack"](source, { maximumPacketCount });
    const mixed = track.strange.length > 0;
    return { track, source, first: true, own: film.qualities.map((quality) => (mixed ? parameters(quality) : null)) };
  });
  await output.start();

  // In the order of time, so that picture and sound lie side by side in the file.
  const parts = outs.flatMap((out) => out.track.line.map((part) => ({ out, part }))).sort((a, b) => a.part.from - b.part.from);
  const cache = new Map(); // piece + type -> its frames; a piece holds several groups
  for (const { out, part } of parts) {
    signal?.throwIfAborted();
    for (const { run, i } of framesOf(part)) {
      const piece = `${run.piece} ${run.type}`;
      if (!cache.has(piece)) {
        for (const old of cache.keys()) if (cache.size > 4) cache.delete(old);
        cache.set(piece, await film.frames(run.piece, run.type));
      }
      const { packet } = cache.get(piece)[run.first + i];
      const key = run.key[i] === 1;
      const data = selfContained(packet.data, key, out.own[run.quality], out.own[out.track.main]);
      const meta = out.first ? { decoderConfig: out.track.quality.config } : undefined;
      await out.source.add(new EncodedPacket(data, key ? "key" : "delta", run.at[i] - shift, run.lasts[i]), meta);
      out.first = false;
    }
    onProgress(part.to / end);
  }
  for (const out of outs) out.source.close();
  await output.finalize();
  return { seconds: end - shift };
}
