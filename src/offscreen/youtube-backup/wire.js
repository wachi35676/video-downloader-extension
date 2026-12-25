// Protobuf by hand: enough to read the player's requests and the server's
// replies, and to write requests of our own. What is only handed on (who is
// asking, the server's cookie) stays the bytes it was: a library would take it
// apart and lose the fields it has never heard of, and YouTube uses some.

import { fields } from "../../../extension/youtube-token.js";

/** A message as { [number]: value }, a value being a BigInt or bytes; of a field that is there several times, the last. */
export const read = (message) => Object.fromEntries(fields(message));

/** All the whole numbers of one field, which may be packed: several in one. */
export function numbers(message, wanted) {
  const out = [];
  for (const [number, value] of fields(message)) {
    if (number !== wanted) continue;
    if (typeof value === "bigint") {
      out.push(Number(value));
      continue;
    }
    let n = 0;
    let scale = 1;
    for (const byte of value) {
      n += (byte & 127) * scale;
      scale *= 128;
      if (byte > 127) continue;
      out.push(n);
      n = 0;
      scale = 1;
    }
  }
  return out;
}

/** Pieces put together: bytes, or lists of pieces. What is null or false is left out. */
export function concat(pieces) {
  const flat = pieces.flat(Infinity).filter(Boolean);
  const out = new Uint8Array(flat.reduce((sum, piece) => sum + piece.length, 0));
  let at = 0;
  for (const piece of flat) {
    out.set(piece, at);
    at += piece.length;
  }
  return out;
}

function varint(value) {
  const out = [];
  let rest = BigInt.asUintN(64, BigInt(value));
  for (; rest > 127n; rest >>= 7n) out.push(Number(rest & 127n) | 128);
  out.push(Number(rest));
  return Uint8Array.from(out);
}

/** A field with a whole number in it. */
export const int = (number, value) => concat([varint(number * 8), varint(value)]);

/** A field with a text, bytes, or a message (a list of its fields) in it. */
export function bytes(number, value) {
  const content = typeof value === "string" ? new TextEncoder().encode(value) : Array.isArray(value) ? concat(value) : value;
  return concat([varint(number * 8 + 2), varint(content.length), content]);
}
