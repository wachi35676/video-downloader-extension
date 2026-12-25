// The MP4 that comes out. It is written to disk while it grows, so its length
// does not matter; in the end its index is put in front, where players and
// chat apps can start before they have the whole file.

import { EncodedAudioPacketSource, EncodedVideoPacketSource, Mp4OutputFormat, Output, StreamTarget } from "mediabunny";
import { indexForFront } from "./mp4.js";

/**
 * Mediabunny can put the index in front only by keeping the video in memory,
 * so it writes it at the end. finish() returns it rewritten for the front and
 * where the media data lies: [head, file.slice(from, to)] is the whole video.
 */
export class Mp4Writer {
  #sources = {};
  #ftyp;
  #moov;
  output; // Mediabunny's
  bytes = 0;
  seconds = 0;

  constructor(target) {
    target.on("write", ({ end }) => (this.bytes = Math.max(this.bytes, end)));
    this.output = new Output({
      format: new Mp4OutputFormat({
        fastStart: false,
        onFtyp: (bytes, at) => (this.#ftyp = { bytes: bytes.slice(), end: at + bytes.length }),
        onMoov: (bytes, at) => (this.#moov = { bytes: bytes.slice(), start: at }),
      }),
      target,
    });
  }

  /** `track`: { kind, codec, config, first, matrix, language } */
  add({ kind, codec, config, first, matrix, language }) {
    const Source = kind === "video" ? EncodedVideoPacketSource : EncodedAudioPacketSource;
    const source = new Source(codec);
    this.#sources[kind] = source;
    const metadata = { decoderConfig: config, primingPacket: first, ...(/^[a-z]{3}$/.test(language ?? "") && { languageCode: language }) };
    if (kind === "video") this.output.addVideoTrack(source, { ...metadata, ...(matrix && { transformationMatrix: matrix }) });
    else this.output.addAudioTrack(source, metadata);
  }

  start() {
    return this.output.start();
  }

  async write(kind, packet, config) {
    await this.#sources[kind].add(packet, { decoderConfig: config });
    this.seconds = Math.max(this.seconds, packet.timestamp + packet.duration);
  }

  async finish() {
    for (const source of Object.values(this.#sources)) source.close();
    await this.output.finalize();
    const moov = indexForFront(this.#moov.bytes);
    const head = new Uint8Array(this.#ftyp.bytes.length + moov.length);
    head.set(this.#ftyp.bytes);
    head.set(moov, this.#ftyp.bytes.length);
    return { head, from: this.#ftyp.end, to: this.#moov.start };
  }

  cancel() {
    return this.output.cancel().catch(() => {});
  }
}

// Chrome sniffs an MP4 holding only audio as video/mp4 and then renames .m4a
// to .mp4; a generic type keeps the name as given.
export const AUDIO_BLOB_TYPE = "application/octet-stream";

/** A video in a file of the job's: { writer, finish({ picture, sound }) }. */
export async function newVideo(job) {
  const handle = await job.newFile();
  const writer = new Mp4Writer(new StreamTarget(await handle.createWritable(), { chunked: true }));
  return {
    writer,
    // What perform() (jobs.js) wants to hear.
    async finish({ picture, sound }) {
      const { head, from, to } = await writer.finish();
      const file = await handle.getFile();
      const blob = new Blob([head, file.slice(from, to)], { type: picture ? "video/mp4" : AUDIO_BLOB_TYPE });
      return { blob, ext: picture ? ".mp4" : ".m4a", silent: !sound };
    },
  };
}
