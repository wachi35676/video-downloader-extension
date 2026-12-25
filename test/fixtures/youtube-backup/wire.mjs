// Bytes: protobuf messages and UMP parts, written and read with googlevideo's
// own encoders (somebody else's work, on purpose: the client under test writes
// its own), and a plain look at the raw fields where that library is too kind.

import { CompositeBuffer, UmpWriter } from "googlevideo/ump";

export const sameBytes = (a, b) => a.length === b.length && Buffer.compare(a, b) === 0;

/**
 * A message from plain values. The library leaves out a misspelt key without a
 * word, so what comes back out has to be what went in.
 */
export function encode(message, value) {
  const bytes = message.encode({ ...message.decode(new Uint8Array(0)), ...value }).finish();
  const lost = missing(value, message.decode(bytes));
  if (lost) throw new Error(`The library did not take ${lost}`);
  return bytes;
}

const empty = (v) => v === undefined || v === null || v === false || v === "" || Number(v) === 0 || v.length === 0;
function missing(value, back, at = "") {
  if (value instanceof Uint8Array) return sameBytes(value, back ?? new Uint8Array(0)) ? null : at;
  if (value !== null && typeof value === "object") {
    for (const [key, inner] of Object.entries(value)) {
      const lost = missing(inner, back?.[key], `${at}.${key}`);
      if (lost) return lost;
    }
    return null;
  }
  return empty(value) && empty(back) ? null : typeof value === "number" && Math.abs(value - Number(back)) < 1e-4 ? null : String(value) === String(back) ? null : at;
}

function varint(n) {
  const bytes = [];
  for (n = BigInt(n); n > 0x7fn; n >>= 7n) bytes.push(Number(n & 0x7fn) | 0x80);
  return Buffer.from([...bytes, Number(n)]);
}

/** One protobuf field by its number: a number, or anything with bytes in it. */
export function field(number, value) {
  if (typeof value === "number" || typeof value === "bigint") return Buffer.concat([varint(number << 3), varint(value)]);
  const bytes = Buffer.from(value);
  return Buffer.concat([varint((number << 3) | 2), varint(bytes.length), bytes]);
}

/** The fields of a message as they stand there, known or not: { number, bytes }, a number's bytes being its varint. */
export function fieldsOf(message) {
  const data = Buffer.from(message.buffer, message.byteOffset, message.length);
  const found = [];
  let at = 0;
  const number = () => {
    let n = 0n;
    for (let shift = 0n; ; shift += 7n) {
      if (at >= data.length) throw new Error("The message breaks off");
      const byte = data[at++];
      n |= BigInt(byte & 0x7f) << shift;
      if (byte < 0x80) return n;
    }
  };
  while (at < data.length) {
    const tag = Number(number());
    const kind = tag & 7;
    if (![0, 1, 2, 5].includes(kind)) throw new Error(`No field starts with ${tag}`);
    const length = kind === 2 ? Number(number()) : kind === 1 ? 8 : 4;
    const start = at;
    if (kind === 0) number();
    else at += length;
    if (at > data.length) throw new Error("The message breaks off");
    found.push({ number: tag >>> 3, bytes: data.subarray(start, at) });
  }
  return found;
}

/** The raw message inside another one, or null. */
export const messageIn = (fields, number) => fields.findLast((f) => f.number === number)?.bytes ?? null;

/** A UMP varint as bytes: MEDIA and MEDIA_END begin with the header's number written like this. */
export function umpNumber(n) {
  const buffer = new CompositeBuffer();
  new UmpWriter(buffer).writeVarInt(n);
  return Buffer.concat(buffer.chunks);
}

/** A UMP part as a list of byte arrays; media is not copied. */
export function part(type, ...payload) {
  const buffer = new CompositeBuffer();
  const writer = new UmpWriter(buffer);
  writer.writeVarInt(type);
  writer.writeVarInt(payload.reduce((sum, bytes) => sum + bytes.length, 0));
  return [...buffer.chunks, ...payload];
}

/** Hands out a list of byte arrays in pieces of any size. */
export function dispenser(chunks) {
  let i = 0;
  let from = 0;
  return (size) => {
    const pieces = [];
    while (size > 0 && i < chunks.length) {
      const piece = chunks[i].subarray(from, from + size);
      pieces.push(piece);
      size -= piece.length;
      from += piece.length;
      if (from < chunks[i].length) continue;
      i++;
      from = 0;
    }
    return Buffer.concat(pieces);
  };
}
