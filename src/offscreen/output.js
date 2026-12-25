// The file that comes out. It is written to disk while it grows, so its length
// does not matter; an MP4 gets its index moved to the front in the end, where
// players and chat apps can start before they have the whole file.

import { EncodedAudioPacketSource, EncodedVideoPacketSource, Mp4OutputFormat, OggOutputFormat, Output, StreamTarget, WebMOutputFormat } from "mediabunny";
import { UserError } from "./errors.js";
import { indexForFront } from "./mp4.js";

/**
 * The container for { video, audio } codecs (null: none). MP4, unless the
 * codecs are those of WebM: few apps play VP9 or Opus in an MP4, but those that
 * do not know them take a .webm for what it is, and many convert it.
 */
export function containerFor({ video, audio }) {
  const open = audio === "opus" || audio === "vorbis";
  if (!video) return open ? "ogg" : "mp4";
  if (video === "av1" ? open : (video === "vp8" || video === "vp9") && (open || !audio)) return "webm";
  return "mp4";
}

// Each one leaves a line in the file's index, which grows in memory. That many
// are a day of video.
const MOST_PACKETS = 2 ** 23;

/** Writes packets into a file, in the container that suits them. */
export class Writer {
  #writable;
  #tracks = [];
  #sources = {};
  #ftyp;
  #moov;
  container = null;
  output = null; // Mediabunny's
  limit = () => Infinity; // bytes of all packets
  #packets = 0;
  #packed = 0;
  bytes = 0;
  seconds = 0;

  constructor(writable) {
    this.#writable = writable;
  }

  /** Sets the container by its codecs; start() does it for tracks that were added. */
  open(codecs) {
    this.container = containerFor(codecs);
    const formats = {
      webm: () => new WebMOutputFormat(),
      ogg: () => new OggOutputFormat(),
      // Mediabunny can put the index in front only by keeping the video in
      // memory. So it goes to the end, and finish() moves it.
      mp4: () =>
        new Mp4OutputFormat({
          fastStart: false,
          onFtyp: (bytes, at) => (this.#ftyp = { bytes: bytes.slice(), end: at + bytes.length }),
          onMoov: (bytes, at) => (this.#moov = { bytes: bytes.slice(), start: at }),
        }),
    };
    const target = new StreamTarget(this.#writable, { chunked: true });
    target.on("write", ({ end }) => (this.bytes = Math.max(this.bytes, end)));
    this.output = new Output({ format: formats[this.container](), target });
    return this.output;
  }

  /** `track`: { kind, codec, config, first, matrix, language } */
  add(track) {
    this.#tracks.push(track);
  }

  async start() {
    const codec = (kind) => this.#tracks.find((t) => t.kind === kind)?.codec ?? null;
    if (!this.output) this.open({ video: codec("video"), audio: codec("audio") });
    for (const { kind, codec, config, first, matrix, language } of this.#tracks) {
      const Source = kind === "video" ? EncodedVideoPacketSource : EncodedAudioPacketSource;
      const source = new Source(codec);
      this.#sources[kind] = source;
      const metadata = { decoderConfig: config, primingPacket: first, ...(/^[a-z]{3}$/.test(language ?? "") && { languageCode: language }) };
      const turned = matrix && this.output.format.supportsVideoTransformationMetadata;
      if (kind === "video") this.output.addVideoTrack(source, { ...metadata, ...(turned && { transformationMatrix: matrix }) });
      else this.output.addAudioTrack(source, metadata);
    }
    await this.output.start();
  }

  async write(kind, packet, config) {
    this.#packed += packet.byteLength;
    if (++this.#packets > MOST_PACKETS || this.#packed > this.limit()) throw new UserError("errDamaged");
    await this.#sources[kind].add(packet, { decoderConfig: config });
    this.seconds = Math.max(this.seconds, packet.timestamp + packet.duration);
  }

  /**
   * Resolves to { head, from, to }: the whole video is `head`, then the bytes
   * `from` to `to` of what was written.
   */
  async finish() {
    for (const source of Object.values(this.#sources)) source.close();
    await this.output.finalize();
    if (this.container !== "mp4") return { head: new Uint8Array(0), from: 0, to: undefined };
    // Stopped before the first picture: a few bytes that start the media, none in it.
    if (this.#moov.start - this.#ftyp.end <= 16) throw new UserError("errNoData");
    const moov = indexForFront(this.#moov.bytes);
    const head = new Uint8Array(this.#ftyp.bytes.length + moov.length);
    head.set(this.#ftyp.bytes);
    head.set(moov, this.#ftyp.bytes.length);
    return { head, from: this.#ftyp.end, to: this.#moov.start };
  }

  async cancel() {
    await this.output?.cancel().catch(() => {});
    await this.#writable.abort().catch(() => {}); // an open file cannot be removed
  }
}

// Chrome sniffs an MP4 holding only audio as video/mp4 and then renames .m4a
// to .mp4; a generic type keeps the name as given.
export const AUDIO_BLOB_TYPE = "application/octet-stream";

/** A video in a file of the job's: { writer, finish({ picture, sound }) }. */
export async function newVideo(job) {
  const handle = await job.newFile();
  const writer = new Writer(await handle.createWritable());
  return {
    writer,
    // What perform() (jobs.js) wants to hear.
    async finish({ picture, sound }) {
      const { head, from, to } = await writer.finish();
      const file = await handle.getFile();
      const { container } = writer;
      const ext = container === "mp4" ? (picture ? ".mp4" : ".m4a") : `.${container}`;
      const blob = new Blob([head, file.slice(from, to)], { type: picture ? `video/${container}` : AUDIO_BLOB_TYPE });
      return { blob, ext, silent: !sound };
    },
  };
}
