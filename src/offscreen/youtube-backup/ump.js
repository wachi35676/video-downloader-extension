// UMP, the wrapping of YouTube's media replies: one part after the other, each
// with a type, a size, and that many bytes. The network cuts a reply wherever
// it likes; here come whole parts out.

/**
 * One of UMP's numbers: { value, end }, or null if it isn't all there. How
 * many bits of the first byte are set in a row says how many bytes follow.
 */
export function readNumber(bytes, at = 0) {
  const first = bytes[at];
  const size = first < 128 ? 1 : first < 192 ? 2 : first < 224 ? 3 : first < 240 ? 4 : 5;
  if (at + size > bytes.length) return null;
  const bits = size === 5 ? 0 : 8 - size; // of the first byte that are part of the number
  let value = 0;
  for (let i = at + size - 1; i > at; i--) value = value * 256 + bytes[i];
  return { value: value * 2 ** bits + (first % 2 ** bits), end: at + size };
}

export class Parts {
  #chunks = [];
  #length = 0;

  /** Adds what the network brought; yields the parts that are whole now, { type, data }. */
  *add(chunk) {
    this.#chunks.push(chunk);
    this.#length += chunk.length;
    for (;;) {
      const head = this.#bytes(Math.min(10, this.#length)); // two numbers of five bytes at most
      const type = readNumber(head);
      const size = type && readNumber(head, type.end);
      if (!size || this.#length < size.end + size.value) return;
      this.#drop(size.end);
      const data = this.#bytes(size.value);
      this.#drop(size.value);
      yield { type: type.value, data };
    }
  }

  /** Bytes that are left over: more than 0 at the end means the reply broke off. */
  get rest() {
    return this.#length;
  }

  /** The next `count` bytes; copied only if they come from several chunks. */
  #bytes(count) {
    const [first] = this.#chunks;
    if (!count || first.length >= count) return count ? first.subarray(0, count) : new Uint8Array();
    const out = new Uint8Array(count);
    let at = 0;
    for (const chunk of this.#chunks) {
      out.set(chunk.subarray(0, count - at), at);
      at += chunk.length;
      if (at >= count) return out;
    }
  }

  #drop(count) {
    this.#length -= count;
    while (count) {
      const [first] = this.#chunks;
      if (first.length > count) return void (this.#chunks[0] = first.subarray(count));
      count -= first.length;
      this.#chunks.shift();
    }
  }
}
