// Writes the film a player was given into one ordinary MP4, nothing re-encoded.

import { EncodedAudioPacketSource, EncodedPacket, EncodedVideoPacketSource, Mp4OutputFormat, Output } from "mediabunny";
import { coverage, framesOf, groupsOf, layOut, stretchesOf } from "./timeline.js";

const lines = (quality) => Math.min(quality.width, quality.height);
const CHAT = ["avc", "aac"]; // what every chat app plays

/** Decides what goes into the file. `sources`: the MediaSources that are the wanted film. */
export function plan(film, sources) {
  const tracks = [];
  for (const type of ["video", "audio"]) {
    const runs = film.runs.filter((r) => r.type === type && sources.has(film.pieces[r.piece].source));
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
    const laid = layOut(groups, { main, order, anywhere: type === "audio" });
    tracks.push({ type, main, quality: film.qualities[main], ...laid, start: laid.line[0].from, end: laid.line.at(-1).to });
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
    return { track, source, first: true, quality: track.main };
  });
  await output.start();

  // In the order of time, so that picture and sound lie side by side in the file.
  const parts = outs.flatMap((out) => out.track.line.map((part) => ({ out, part }))).sort((a, b) => a.part.from - b.part.from);
  const cache = new Map(); // piece + type -> its frames; a piece holds several groups
  for (const { out, part } of parts) {
    signal?.throwIfAborted();
    for (const { run, i } of framesOf(part)) {
      const key = `${run.piece} ${run.type}`;
      if (!cache.has(key)) {
        for (const old of cache.keys()) if (cache.size > 4) cache.delete(old);
        cache.set(key, await film.frames(run.piece, run.type));
      }
      const { packet } = cache.get(key)[run.first + i];
      const quality = film.qualities[run.quality];
      const meta = out.first ? { decoderConfig: quality.config } : undefined;
      await out.source.add(new EncodedPacket(packet.data, run.key[i] ? "key" : "delta", run.at[i] - shift, run.lasts[i]), meta);
      out.first = false;
    }
    onProgress(part.to / end);
  }
  for (const out of outs) out.source.close();
  await output.finalize();
  return { seconds: end - shift };
}
