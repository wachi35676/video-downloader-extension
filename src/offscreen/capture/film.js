// Everything a player handed over for one film, and what to make of it.
//
// A player gives its pieces in any order (somebody seeks), some twice, and in
// several qualities as the line gets faster or slower. What the person sees is
// the browser's sum of all that. Here it becomes one list of frames for the
// picture and one for the sound: in order, nothing twice, in one quality as
// far as there is one.

import { ALL_FORMATS, BufferSource, EncodedPacketSink, Input } from "mediabunny";
import { concat, cutterFor } from "./cut.js";
import { isProtected } from "./protected.js";

const PRIMING = 0.1; // s

export class ProtectedError extends Error {}

/**
 * Where a piece's frames lie in time.
 * @typedef {object} Run  one track of one piece
 * @property {"video"|"audio"} type
 * @property {number} quality    index into film.qualities
 * @property {number} piece      index into film.pieces
 * @property {number} first      the first of the piece's frames that counts
 * @property {Float64Array} at   when each frame is shown, in decoding order
 * @property {Float64Array} lasts
 * @property {Uint8Array} key    1 where decoding can begin
 * @property {boolean} [dropped] there is a longer version of its piece
 */

export class Film {
  /** @param {{ write(bytes: Uint8Array): number, read(at: number, size: number): Promise<Uint8Array> }} store */
  constructor(store) {
    this.store = store;
    this.buffers = new Map(); // SourceBuffer id -> { source, cutter, init, known, last }
    this.inits = [];
    this.pieces = []; // { init, at, size, offset, from, to }
    this.qualities = []; // { type, codec, width, height, config, bytes }
    this.runs = [];
    this.troubles = []; // { source, error }: what could not be read; it may be of an advert, which nobody wants
  }

  /** The same buffer again: its type changed. */
  buffer(id, mime, source = 0) {
    this.buffers.set(id, { source, cutter: cutterFor(mime), init: this.buffers.get(id)?.init ?? null, known: {} });
  }

  reset(id) {
    this.buffers.get(id)?.cutter.reset();
  }

  async append(id, bytes, { offset = 0, from = 0, to = Infinity } = {}) {
    const buffer = this.buffers.get(id);
    if (!buffer) return;
    buffer.latest = this.runs.length;
    try {
      for (const { kind, bytes: whole, instead } of buffer.cutter.push(bytes)) {
        if (kind === "init") {
          buffer.init = this.#init(whole);
          continue;
        }
        // The end of the shorter version may be half a frame.
        if (instead) for (const run of this.runs) run.dropped ||= run.piece === buffer.last;
        buffer.last = this.pieces.length;
        await this.#piece(id, buffer, whole, { offset, from, to });
      }
    } catch (error) {
      if (error instanceof ProtectedError) throw error;
      this.troubles.push({ source: buffer.source, error });
      buffer.cutter.reset();
    }
  }

  /**
   * In "sequence" mode the browser itself puts each lump behind the one
   * before, and only says afterwards by how much it moved it.
   */
  settle(id, offset) {
    const { latest = this.runs.length } = this.buffers.get(id) ?? {};
    for (const run of this.runs.slice(latest)) {
      const piece = this.pieces[run.piece];
      const by = offset - piece.offset;
      if (!by) continue;
      for (let i = 0; i < run.at.length; i++) run.at[i] += by;
    }
    for (const n of new Set(this.runs.slice(latest).map((run) => run.piece))) this.pieces[n].offset = offset;
  }

  #init(bytes) {
    // Players repeat it at every change of quality.
    const same = this.inits.findIndex((init) => init.bytes.byteLength === bytes.byteLength && init.bytes.every((b, i) => b === bytes[i]));
    if (same >= 0) return same;
    if (isProtected(bytes)) throw new ProtectedError();
    return this.inits.push({ bytes, qualities: {} }) - 1;
  }

  async #piece(id, buffer, bytes, { offset, from, to }) {
    const init = buffer.cutter.needsInit ? buffer.init : null;
    if (init === null && buffer.cutter.needsInit) throw new Error("a piece came before its initialisation");
    const piece = { source: buffer.source, buffer: id, init, size: bytes.byteLength, at: this.store.write(bytes), offset };
    const n = this.pieces.push(piece) - 1;
    await this.#read(n, bytes, { metadataOnly: true }, (type, track, packets) => {
      // What exactly the track is can only be read from a piece with a key frame.
      const known = init === null ? buffer.known : this.inits[init].qualities;
      if (packets.some((p) => p.key) && (init === null || known[type] === undefined)) known[type] = this.#quality(type, track);
      const quality = known[type];
      if (quality === undefined) return;
      // The page can have everything outside a window of time thrown away. The
      // decoder still wants the bit of sound just before the very beginning.
      const inside = (p) => p.at + p.lasts > from - (type === "audio" && !from ? PRIMING : 0) && p.at < to;
      const first = packets.findIndex(inside);
      if (first < 0) return;
      const kept = packets.slice(first, packets.findLastIndex(inside) + 1);
      this.runs.push({
        type,
        quality,
        piece: n,
        first,
        at: Float64Array.from(kept, (p) => p.at),
        lasts: Float64Array.from(kept, (p) => p.lasts),
        key: Uint8Array.from(kept, (p) => p.key),
        bytes: kept.reduce((sum, p) => sum + p.bytes, 0),
      });
    });
  }

  /** Opens a piece as the small file it is together with its init, and hands out its tracks' frames. */
  async #read(n, bytes, options, each) {
    const piece = this.pieces[n];
    const input = new Input({ source: new BufferSource(piece.init === null ? bytes : concat([this.inits[piece.init].bytes, bytes])), formats: ALL_FORMATS });
    try {
      for (const track of await input.getTracks()) {
        if (!track.isVideoTrack() && !track.isAudioTrack()) continue;
        const packets = [];
        const sink = new EncodedPacketSink(track);
        for await (const packet of sink.packets(undefined, undefined, options)) {
          packets.push({ at: packet.timestamp + piece.offset, lasts: packet.duration, key: packet.type === "key" ? 1 : 0, bytes: packet.byteLength, packet });
        }
        if (!packets.length) continue;
        // The last frame of a WebM piece does not say how long it lasts.
        packets.forEach((p, i) => (p.lasts ||= packets[i - 1]?.lasts || (track.isVideoTrack() ? 0.04 : 0.02)));
        // Some files do not say where decoding can begin: then every frame
        // claims it, or none does. The frames themselves know.
        if (track.isVideoTrack() && packets.length > 1 && packets.every((p) => p.key === packets[0].key)) {
          let i = 0;
          for await (const { type } of sink.packets(undefined, undefined, { verifyKeyPackets: true })) packets[i++].key = type === "key" ? 1 : 0;
        }
        const type = track.isVideoTrack() ? "video" : "audio";
        const config = await track.getDecoderConfig();
        await each(type, { codec: await track.getCodec(), config, width: config?.codedWidth ?? 0, height: config?.codedHeight ?? 0 }, packets);
      }
    } finally {
      input.dispose();
    }
  }

  #quality(type, { codec, config, width, height }) {
    const key = [type, config.codec, width, height, config.sampleRate, config.numberOfChannels, config.description ? Array.from(new Uint8Array(config.description.buffer ?? config.description, config.description.byteOffset ?? 0, config.description.byteLength)).join() : ""].join(" ");
    const known = this.qualities.findIndex((q) => q.key === key);
    return known >= 0 ? known : this.qualities.push({ key, type, codec, config, width, height }) - 1;
  }

  /** The frames of `piece`, with their data. */
  async frames(piece, type) {
    let out = [];
    const { at, size } = this.pieces[piece];
    await this.#read(piece, await this.store.read(at, size), {}, (t, _, packets) => {
      if (t === type) out = packets;
    });
    return out;
  }
}
