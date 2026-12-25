// What a decoder must know about a picture before its first frame (H.264 and
// HEVC call it parameter sets). An MP4 track says it once, at its head. A film
// that changes its quality on the way needs it again at every change, so there
// it is written into the stream, in front of the key frames.
// (VP9 and AV1 carry it in their key frames anyway.)

import { concat } from "./cut.js";

/** The parameter sets in an avcC or hvcC box: { units: Uint8Array[], width: bytes of a unit's length }, null for other codecs. */
export function parameters({ codec, config }) {
  if (!config?.description || !["avc", "hevc"].includes(codec)) return null;
  const { description: d } = config;
  const b = ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : new Uint8Array(d);
  const units = [];
  let at;
  const take = (n) => {
    for (; n > 0; n--) {
      const size = (b[at] << 8) | b[at + 1];
      units.push(b.slice(at + 2, at + 2 + size));
      at += 2 + size;
    }
  };
  if (codec === "avc") {
    at = 6;
    take(b[5] & 31); // SPS
    take(b[at++]); // PPS
    return { units, width: (b[4] & 3) + 1 };
  }
  at = 23;
  for (let arrays = b[22]; arrays > 0; arrays--) {
    at += 3;
    take((b[at - 2] << 8) | b[at - 1]);
  }
  return { units, width: (b[21] & 3) + 1 };
}

function unit(bytes, width) {
  const out = new Uint8Array(width + bytes.byteLength);
  for (let i = 0; i < width; i++) out[width - 1 - i] = Math.floor(bytes.byteLength / 256 ** i);
  out.set(bytes, width);
  return out;
}

/** The units of one frame. */
function* unitsOf(frame, width) {
  for (let at = 0; at + width <= frame.byteLength; ) {
    let size = 0;
    for (let i = 0; i < width; i++) size = size * 256 + frame[at + i];
    yield frame.subarray(at + width, at + width + size);
    at += width + size;
  }
}

/**
 * A frame as it must be written into a film of mixed quality.
 * @param {Uint8Array} frame
 * @param {boolean} key
 * @param {ReturnType<typeof parameters>} own  of the quality the frame is from
 * @param {ReturnType<typeof parameters>} main  of the one at the head of the track
 */
export function selfContained(frame, key, own, main) {
  if (!own || !main) return frame;
  const parts = own.width === main.width ? [frame] : Array.from(unitsOf(frame, own.width), (u) => unit(u, main.width));
  if (key) parts.unshift(...own.units.map((u) => unit(u, main.width)));
  return parts.length > 1 ? concat(parts) : parts[0];
}
