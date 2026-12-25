// A player hands its data over in lumps of any size: a whole segment, half of
// one, several at once. This puts them together again and cuts them where the
// format does: into initialisation segments ("init": what the tracks are) and
// pieces (a few seconds of picture or sound, or both).

const fourcc = (b, at) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);

export function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
}

/** The cutter for what a SourceBuffer of this type is given. `needsInit`: its pieces do not say themselves what they are. */
export function cutterFor(mime) {
  const [type] = mime.toLowerCase().split(";"); // not the codecs: "mp4a" comes in any container
  if (/webm/.test(type)) return new EbmlCutter();
  if (/mp4/.test(type)) return new BoxCutter();
  if (/mp2t/.test(type)) return new TransportCutter();
  return new PlainCutter(); // audio/mpeg, audio/aac: frames
}

// Bytes that have arrived but do not yet make up a whole box or element.
class Cutter {
  needsInit = true;
  #parts = [];
  #size = 0;
  #need = 0; // bytes the next whole thing takes, once known

  /** @returns {{ kind: "init" | "piece", bytes: Uint8Array }[]} what this lump completes */
  push(bytes) {
    this.#parts.push(bytes);
    this.#size += bytes.byteLength;
    const out = [];
    while (this.#size && this.#size >= this.#need) {
      if (this.#parts.length > 1) this.#parts = [concat(this.#parts)];
      const size = this.size(this.#parts[0]);
      if (size > this.#size || !size) {
        this.#need = Math.max(size, this.#size + 1);
        break;
      }
      const whole = this.#parts[0].subarray(0, size);
      this.#parts = size < this.#size ? [this.#parts[0].subarray(size)] : [];
      this.#size -= size;
      this.#need = 0;
      const made = this.take(whole);
      if (made) out.push(made);
    }
    return out;
  }

  /** abort(): the page starts a new piece; the one that was begun is never finished. */
  reset() {
    this.#parts = [];
    this.#size = this.#need = 0;
  }
}

/** Fragmented MP4: ftyp moov, then moof mdat, moof mdat, … with others in between that nobody needs here. */
class BoxCutter extends Cutter {
  #ftyp = null;
  #moof = null;

  // Bytes of the box at the start of `b`, 0 while that cannot be told yet.
  size(b) {
    if (b.byteLength < 8) return 0;
    const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const size = view.getUint32(0);
    if (size !== 1) return size || Infinity;
    return b.byteLength < 16 ? 0 : Number(view.getBigUint64(8));
  }

  take(box) {
    switch (fourcc(box, 4)) {
      case "ftyp":
        this.#ftyp = box;
        return null;
      case "moov": {
        const bytes = concat(this.#ftyp ? [this.#ftyp, box] : [box]);
        this.#ftyp = null;
        return { kind: "init", bytes };
      }
      case "moof":
        this.#moof = box;
        return null;
      case "mdat": {
        if (!this.#moof) return null;
        const bytes = concat([this.#moof, box]);
        this.#moof = null;
        return { kind: "piece", bytes };
      }
    }
    return null;
  }

  reset() {
    super.reset();
    this.#ftyp = this.#moof = null;
  }
}

const EBML = 0x1a45dfa3;
const SEGMENT = 0x18538067;
const INFO = 0x1549a966;
const TRACKS = 0x1654ae6b;
const CLUSTER = 0x1f43b675;
// Elements that can follow a cluster of unknown length, and so end it.
const TOP = new Set([EBML, SEGMENT, INFO, TRACKS, CLUSTER, 0x114d9b74, 0x1c53bb6b, 0x1254c367, 0x1043a770, 0x1941a469]);
const ENDLESS_SEGMENT = Uint8Array.of(0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff);

/** { id, head, size }: `head` bytes of header, `size` bytes of content (Infinity: not said); null when `b` is too short. */
export function element(b, at = 0) {
  const length = (first) => Math.clz32(first) - 23; // leading zero bits of a byte, plus one
  if (at >= b.byteLength) return null;
  const idBytes = length(b[at]);
  if (at + idBytes >= b.byteLength) return null;
  let id = 0;
  for (let i = 0; i < idBytes; i++) id = id * 256 + b[at + i];
  const sizeBytes = length(b[at + idBytes]);
  if (at + idBytes + sizeBytes > b.byteLength) return null;
  let size = b[at + idBytes] & (0xff >> sizeBytes);
  let unknown = size === 0xff >> sizeBytes;
  for (let i = 1; i < sizeBytes; i++) {
    const byte = b[at + idBytes + i];
    unknown &&= byte === 0xff;
    size = size * 256 + byte;
  }
  return { id, head: idBytes + sizeBytes, size: unknown ? Infinity : size };
}

/** WebM: EBML header, Segment { Info, Tracks, Cluster, Cluster, … }. */
class EbmlCutter extends Cutter {
  #ebml = null;
  #info = null;

  size(b) {
    const it = element(b);
    if (!it) return 0;
    if (it.id === SEGMENT) return it.head; // go inside
    if (it.size !== Infinity) return it.head + it.size;
    // A live cluster: it goes on until the next one begins.
    for (let at = it.head; ; ) {
      const child = element(b, at);
      if (!child) return 0;
      if (TOP.has(child.id)) return at;
      at += child.head + child.size;
      if (at > b.byteLength) return 0;
    }
  }

  take(bytes) {
    const it = element(bytes);
    switch (it.id) {
      case EBML:
        this.#ebml = bytes;
        return null;
      case INFO:
        this.#info = bytes;
        return null;
      case TRACKS:
        return { kind: "init", bytes: concat([this.#ebml, ENDLESS_SEGMENT, this.#info, bytes].filter(Boolean)) };
      case CLUSTER:
        return { kind: "piece", bytes };
    }
    return null;
  }

  reset() {
    super.reset();
    // The init that was being received is not finished either.
  }
}

/**
 * MPEG-TS, which Edge plays as well (Shaka makes use of that). A segment begins
 * with a table of what is in it. A lump without one belongs to the segment
 * before: then that comes once more, longer than it was.
 */
class TransportCutter {
  needsInit = false;
  #segment = null;

  push(bytes) {
    const more = !this.#begins(bytes);
    if (more && !this.#segment) throw new Error("the beginning of a segment is missing");
    this.#segment = more ? concat([this.#segment, bytes]) : bytes;
    return [{ kind: "piece", bytes: this.#segment, instead: more }]; // instead of the last one
  }

  // The table is number 0. Only other tables (below 32) and stuffing (8191) may come before it.
  #begins(bytes) {
    for (let at = 0; bytes[at] === 0x47; at += 188) {
      const number = ((bytes[at + 1] & 31) << 8) | bytes[at + 2];
      if (number === 0) return true;
      if (number >= 32 && number !== 8191) break;
    }
    return false;
  }

  reset() {
    this.#segment = null;
  }
}

/** Sound without a container: every lump is a piece. */
class PlainCutter {
  needsInit = false;
  push(bytes) {
    return bytes.byteLength ? [{ kind: "piece", bytes }] : [];
  }
  reset() {}
}
