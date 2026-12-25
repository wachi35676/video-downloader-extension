const AHEAD = 32 * 1024 * 1024; // bytes that may wait to be joined

/** A file on its way from the download to the joining, which reads `readable`. */
export class Pipe {
  #to;
  #open = true;
  readable = new ReadableStream(
    {
      start: (to) => void (this.#to = to),
      cancel: () => void (this.#open = false),
    },
    new ByteLengthQueuingStrategy({ highWaterMark: AHEAD })
  );

  write(piece) {
    if (this.#open) this.#to.enqueue(piece);
  }

  /** No more is to come: the file is whole, or `error` says why not. */
  close(error) {
    if (!this.#open) return;
    this.#open = false;
    if (error) this.#to.error(error);
    else this.#to.close();
  }

  get full() {
    return this.#open && this.#to.desiredSize <= 0;
  }
  get empty() {
    return this.#open && this.#to.desiredSize >= AHEAD;
  }
}

/** Is there room for more? If one file is full and another empty, the joining waits for the empty one. */
export const roomIn = (pipes) => !pipes.some((p) => p.full) || pipes.some((p) => p.empty);
