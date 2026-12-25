import assert from "node:assert/strict";
import test from "node:test";
import { boxes, indexForFront, isLocked } from "../../src/offscreen/mp4.js";

const box = (type, ...parts) => {
  const body = Buffer.concat(parts.map((p) => (typeof p === "number" ? be32(p) : p)));
  return Buffer.concat([be32(body.length + 8), Buffer.from(type, "latin1"), body]);
};
const be32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
const table = (type, offsets) => box(type, 0, offsets.length, ...offsets.map((o) => (type === "stco" ? o : Buffer.concat([be32(Math.floor(o / 2 ** 32)), be32(o % 2 ** 32)]))));
const track = (chunks) => box("trak", box("tkhd", 7), box("mdia", box("mdhd", 1), box("minf", box("stbl", box("stsd", 0, 0), chunks, box("stsz", 9)))));
const index = (...chunks) => new Uint8Array(box("moov", box("mvhd", 5), ...chunks.map(track), box("udta", 3)));

function offsets(moov) {
  const found = [];
  const walk = (from, to) => {
    for (const b of boxes(moov, from, to)) {
      if (["moov", "trak", "mdia", "minf", "stbl"].includes(b.type)) walk(b.body, b.end);
      const v = new DataView(moov.buffer, moov.byteOffset);
      if (b.type === "stco") found.push(Array.from({ length: v.getUint32(b.body + 4) }, (_, i) => v.getUint32(b.body + 8 + 4 * i)));
      if (b.type === "co64") found.push(Array.from({ length: v.getUint32(b.body + 4) }, (_, i) => Number(v.getBigUint64(b.body + 8 + 8 * i))));
    }
  };
  walk(0, moov.length);
  return found;
}
const types = (moov) => Buffer.from(moov).toString("latin1").match(/stco|co64/g);

test("every chunk moves back by the index's own size, nothing else changes", () => {
  const moov = index(table("stco", [40, 900]), table("stco", [500]));
  const out = indexForFront(moov);
  assert.equal(out.length, moov.length);
  assert.deepEqual(offsets(out), [[40 + moov.length, 900 + moov.length], [500 + moov.length]]);
  assert.deepEqual([...boxes(out)].map((b) => [b.type, b.end]), [["moov", out.length]]);
});

test("addresses get 64 bits when 32 no longer do", () => {
  const near = 2 ** 32 - 10;
  const moov = index(table("stco", [40, near]), table("stco", [500]));
  const out = indexForFront(moov);
  assert.deepEqual(types(out), ["co64", "co64"]);
  assert.equal(out.length, moov.length + 12);
  assert.deepEqual(offsets(out), [[40 + out.length, near + out.length], [500 + out.length]]);
});

test("addresses that have 64 bits keep them", () => {
  const moov = index(table("co64", [40, 5 * 2 ** 32]), table("co64", []));
  const out = indexForFront(moov);
  assert.equal(out.length, moov.length);
  assert.deepEqual(offsets(out), [[40 + out.length, 5 * 2 ** 32 + out.length], []]);
});

test("encrypted tracks are seen in the index", () => {
  const file = (entry) => new Uint8Array(box("moov", box("trak", box("mdia", box("minf", box("stbl", box("stsd", 0, 1, box(entry, 1, 2, 3))))))));
  assert.ok(isLocked(file("encv")));
  assert.ok(isLocked(file("enca")));
  assert.ok(!isLocked(file("avc1")));
  assert.ok(!isLocked(new Uint8Array([0x47, 1, 2, 3])));
});

test("boxes that make no sense end the walk", () => {
  assert.deepEqual([...boxes(new Uint8Array([0, 0, 0, 3, 65, 65, 65, 65, 0]))], []);
  assert.equal([...boxes(new Uint8Array(box("free", 1)).subarray(0, 10))][0].end, 10);
});
