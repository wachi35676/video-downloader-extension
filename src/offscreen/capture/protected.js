// Is this video protected? Then it is not ours to save. The initialisation
// segment says so, before anything else of the video is there.

import { element } from "./cut.js";

const name = (b, at) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);
const u32 = (b, at) => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;

/** The boxes in `b` between `from` and `to`: [type, start of its content, end]. */
function* boxes(b, from, to) {
  for (let at = from; at + 8 <= to; ) {
    const size = u32(b, at);
    const head = size === 1 ? 16 : 8;
    const end = size === 0 ? to : at + (size === 1 ? u32(b, at + 8) * 2 ** 32 + u32(b, at + 12) : size);
    if (end < at + head || end > to) return;
    yield [name(b, at + 4), at + head, end];
    at = end;
  }
}

// Where the tracks' sample entries are, and a box that comes only with a DRM system.
const INSIDE = new Set(["moov", "trak", "mdia", "minf", "stbl"]);

function inBoxes(b, from, to) {
  for (const [type, start, end] of boxes(b, from, to)) {
    if (type === "pssh") return true;
    if (type === "stsd") for (const [entry] of boxes(b, start + 8, end)) if (entry === "encv" || entry === "enca") return true;
    if (INSIDE.has(type) && inBoxes(b, start, end)) return true;
  }
  return false;
}

const SEGMENT = 0x18538067;
const CONTENT_ENCRYPTION = 0x5035;
// Tracks > TrackEntry > ContentEncodings > ContentEncoding > ContentEncryption
const ON_THE_WAY = new Set([0x1654ae6b, 0xae, 0x6d80, 0x6240]);

function inElements(b, from, to) {
  for (let at = from; at < to; ) {
    const it = element(b, at);
    if (!it) return false;
    if (it.id === CONTENT_ENCRYPTION) return true;
    const start = at + it.head;
    const end = Math.min(to, start + it.size);
    if ((it.id === SEGMENT || ON_THE_WAY.has(it.id)) && inElements(b, start, end)) return true;
    at = end;
  }
  return false;
}

/** @param {Uint8Array} init an initialisation segment, MP4 or WebM */
export const isProtected = (init) => (init[0] === 0x1a ? inElements(init, 0, init.byteLength) : inBoxes(init, 0, init.byteLength));
