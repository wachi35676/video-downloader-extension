// What the engine does to MP4 boxes itself: seeing that a file is locked, and
// moving the index to the front.

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** The boxes in bytes[start, end): { type, start, body, end }. Stops at the first that makes no sense. */
export function* boxes(bytes, start = 0, end = bytes.length) {
  const v = view(bytes);
  while (start + 8 <= end) {
    let size = v.getUint32(start);
    let body = start + 8;
    if (size === 1 && start + 16 <= end) {
      size = Number(v.getBigUint64(start + 8));
      body = start + 16;
    } else if (size === 0) size = end - start;
    if (size < body - start) return;
    yield { type: String.fromCharCode(...bytes.subarray(start + 4, start + 8)), start, body, end: Math.min(end, start + size) };
    start += size;
  }
}

const find = (bytes, path, start, end) => {
  const [type, ...rest] = path;
  const found = [];
  for (const box of boxes(bytes, start, end)) {
    if (box.type !== type) continue;
    if (rest.length) found.push(...find(bytes, rest, box.body, box.end));
    else found.push(box);
  }
  return found;
};

/** True when a track of this file (or of its first part, up to the index) is encrypted. */
export function isLocked(bytes) {
  return find(bytes, ["moov", "trak", "mdia", "minf", "stbl", "stsd"]).some((stsd) => {
    for (const entry of boxes(bytes, stsd.body + 8, stsd.end)) if (/^enc[vatsm]$/.test(entry.type)) return true;
    return false;
  });
}

const CONTAINERS = new Set(["moov", "trak", "mdia", "minf", "stbl"]);

/**
 * The index (`moov`) of a file that has it at the end, for the same file with
 * the index in front of the media data: every chunk lies further back by the
 * index's own size. Players and chat apps can then start before they have the
 * whole file. Addresses get 64 bits where 32 no longer do.
 */
export function indexForFront(moov) {
  const tables = [];
  const collect = (start, end) => {
    for (const box of boxes(moov, start, end)) {
      if (CONTAINERS.has(box.type)) collect(box.body, box.end);
      else if (box.type === "stco" || box.type === "co64") tables.push(box);
    }
  };
  collect(0, moov.length);
  const v = view(moov);
  const count = (table) => v.getUint32(table.body + 4);
  const read = (table, i) => (table.type === "stco" ? v.getUint32(table.body + 8 + 4 * i) : Number(v.getBigUint64(table.body + 8 + 8 * i)));

  // Growing tables make the index longer, which moves the chunks even further.
  let wide = false;
  const length = () => moov.length + (wide ? tables.reduce((sum, t) => sum + (t.type === "stco" ? 4 * count(t) : 0), 0) : 0);
  const largest = Math.max(0, ...tables.map((t) => lastOf(t)));
  function lastOf(table) {
    let max = 0;
    for (let i = 0; i < count(table); i++) max = Math.max(max, read(table, i));
    return max;
  }
  if (largest + length() > 0xffffffff) wide = true;
  const shift = length();

  const out = new Uint8Array(shift);
  const w = view(out);
  let at = 0;
  const copy = (start, end) => {
    out.set(moov.subarray(start, end), at);
    at += end - start;
  };
  const write = (start, end) => {
    for (const box of boxes(moov, start, end)) {
      const from = at;
      if (CONTAINERS.has(box.type)) {
        copy(box.start, box.body);
        write(box.body, box.end);
      } else if (box.type === "stco" || box.type === "co64") {
        copy(box.start, box.body + 8); // header, version, count
        const long = wide || box.type === "co64";
        for (let i = 0; i < count(box); i++) {
          const offset = read(box, i) + shift;
          if (long) w.setBigUint64(at, BigInt(offset));
          else w.setUint32(at, offset);
          at += long ? 8 : 4;
        }
        if (long) out.set([0x63, 0x6f, 0x36, 0x34], from + 4); // co64
      } else {
        copy(box.start, box.end);
        continue;
      }
      w.setUint32(from, at - from);
    }
  };
  write(0, moov.length);
  if (at !== shift) throw new Error("could not rebuild the file's index");
  return out;
}
