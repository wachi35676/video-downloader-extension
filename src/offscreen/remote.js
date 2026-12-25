// A plain file on a server, read while it is still arriving: fetched in
// pieces, several at a time, ahead of whoever reads it. Only some of a long
// file is in memory at any time.

import { BlobSource, CustomSource } from "mediabunny";

const PIECE = 2 * 2 ** 20;
const AHEAD = 5; // pieces fetched before they are asked for
const KEEP = 24; // pieces in memory; two readers may be far apart in a file

export class RemoteFile {
  #net;
  #pieces = new Map(); // number -> promise of its bytes; the longest unused first
  size = null;
  got = 0;

  constructor(net, url) {
    this.#net = net.branch();
    this.url = url;
  }

  /**
   * Asks for the start of the file and returns a Mediabunny source for it.
   * Servers that give files only as a whole have to give it all first; it goes
   * into a file of `newFile()`.
   */
  async open(newFile) {
    let answer;
    let start = null; // the first piece,
    let handle = null; // or the whole file
    let file = null;
    try {
      await this.#net.read(this.url, {
        to: PIECE - 1,
        orWhole: true,
        opened: (a) => {
          answer = a;
          this.size = a.size;
          if (a.size != null && (a.ranges || a.size <= PIECE)) start = new Uint8Array(Math.min(PIECE, a.size));
        },
        write: async (chunk, at) => {
          this.got = at + chunk.length;
          if (start) return start.set(chunk, at);
          handle ??= await newFile();
          file ??= await handle.createWritable();
          await file.write({ type: "write", position: at, data: chunk });
        },
      });
      await file?.close();
    } catch (e) {
      await file?.abort().catch(() => {});
      throw e;
    }
    if (!start) return new BlobSource(await handle.getFile());
    this.url = answer.url;
    this.#pieces.set(0, Promise.resolve(start));
    return new CustomSource({ getSize: () => this.size, read: (from, to) => this.#read(from, to), prefetchProfile: "fileSystem" });
  }

  close() {
    this.#net.abort(new Error("closed"));
    this.#pieces.clear();
  }

  async #read(start, end) {
    const first = Math.floor(start / PIECE);
    const last = Math.floor((end - 1) / PIECE);
    for (let i = first; i <= last + AHEAD && i * PIECE < this.size; i++) this.#get(i);
    const out = new Uint8Array(end - start);
    for (let i = first; i <= last; i++) {
      const bytes = await this.#get(i);
      const from = i * PIECE;
      out.set(bytes.subarray(Math.max(start - from, 0), end - from), Math.max(from - start, 0));
    }
    for (const i of this.#pieces.keys()) {
      if (this.#pieces.size <= KEEP) break;
      this.#pieces.delete(i);
    }
    return out;
  }

  #get(i) {
    const piece = this.#pieces.get(i) ?? this.#fetch(i * PIECE, Math.min((i + 1) * PIECE, this.size) - 1);
    this.#pieces.delete(i);
    this.#pieces.set(i, piece);
    return piece;
  }

  #fetch(from, to) {
    const piece = this.#net.bytes(this.url, { from, to, onBytes: (n) => (this.got += n) }).then(({ bytes }) => bytes);
    piece.catch(() => {}); // whoever reads it hears of the error
    return piece;
  }
}
