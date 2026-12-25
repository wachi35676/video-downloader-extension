// Passes on everything a page hands to its MediaSources, from the very start.
//
// That is the one place where every video a page can play is there to be
// copied, however its pieces travelled: from addresses that work only once,
// scrambled by the site's own code, over a socket. Nothing is changed for the
// page: the browser's own functions run first, with the same arguments,
// results and errors. A page that looks for it can see it, though: the source
// text of these functions has lost its name. One more reason to have this only
// in a loading that the person has asked to be recorded.

import { join, without } from "./ranges.js";

const ranges = (buffered) => Array.from({ length: buffered.length }, (_, i) => [buffered.start(i), buffered.end(i)]);

const copy = (data) =>
  ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice().buffer
    : new Uint8Array(data).slice().buffer; // also a SharedArrayBuffer, which could not be handed over

/**
 * Events, in the order they happen:
 *   { type: "buffer", source, buffer, mime }          a SourceBuffer was made (or its type changed: same buffer again)
 *   { type: "append", source, buffer, n, offset, from, to, mode, bytes }
 *   { type: "appended", source, buffer, n, offset, ranges }   the browser has taken append n in; what the buffer holds now
 *   { type: "refused", source, buffer, n }            … or could not make sense of it
 *   { type: "reset", source, buffer }                 abort(): a piece that was begun will not be finished
 *
 * @param {(event: object, transfer?: Transferable[]) => void} tell
 */
export function record(tell) {
  let on = true;
  let count = 0;
  const undo = [];
  const sources = new WeakMap(); // MediaSource, or its handle, -> number
  const buffers = new WeakMap(); // SourceBuffer -> { source, id, n }
  const addresses = new Map(); // blob: address -> number
  const had = new Map(); // number of a MediaSource -> { object, buffers: Map(SourceBuffer -> everything it ever held) }
  const number = (source) => sources.get(source) ?? (sources.set(source, ++count), count);

  // Nothing that goes wrong here may reach the page.
  const quietly = (f) => {
    if (!on) return;
    try {
      f();
    } catch (e) {
      tell({ type: "error", text: String(e?.stack ?? e) });
    }
  };

  /** Calls `note(self, args, result)` after each successful call of the browser's own function. */
  const after = (object, name, note) => {
    const own = Object.getOwnPropertyDescriptor(object ?? {}, name);
    if (typeof own?.value !== "function" || !own.configurable) return;
    const ours = new Proxy(own.value, {
      apply(target, self, args) {
        const result = Reflect.apply(target, self, args);
        quietly(() => note(self, args, result));
        return result;
      },
    });
    Object.defineProperty(object, name, { ...own, value: ours });
    // The page may have put something of its own around it; then it stays, and does nothing.
    undo.push(() => object[name] === ours && Object.defineProperty(object, name, own));
  };

  after(URL, "createObjectURL", (_, [object], address) => {
    if (sources.has(object) || object instanceof MediaSource) addresses.set(address, number(object));
  });
  // ManagedMediaSource, where there is one, inherits from MediaSource.
  const { prototype } = MediaSource;
  // A MediaSource given as srcObject goes through its handle, or is given itself.
  const handle = Object.getOwnPropertyDescriptor(prototype, "handle");
  if (handle?.get && handle.configurable) {
    const get = new Proxy(handle.get, {
      apply(target, self, args) {
        const value = Reflect.apply(target, self, args);
        if (value) quietly(() => sources.set(value, number(self)));
        return value;
      },
    });
    Object.defineProperty(prototype, "handle", { ...handle, get });
    undo.push(() => Object.getOwnPropertyDescriptor(prototype, "handle")?.get === get && Object.defineProperty(prototype, "handle", handle));
  }

  after(prototype, "addSourceBuffer", (source, [mime], buffer) => {
    const its = { source: number(source), id: ++count, n: 0 };
    buffers.set(buffer, its);
    if (!had.has(its.source)) had.set(its.source, { object: source, buffers: new Map() });
    had.get(its.source).buffers.set(buffer, []);
    tell({ type: "buffer", source: its.source, buffer: its.id, mime: String(mime) });
    const heard = (e) =>
      quietly(() => {
        if (!its.n) return;
        if (e.type === "error") return tell({ type: "refused", source: its.source, buffer: its.id, n: its.n });
        const now = ranges(buffer.buffered);
        const { buffers: all } = had.get(its.source);
        all.set(buffer, join([...all.get(buffer), ...now], 0.02));
        tell({ type: "appended", source: its.source, buffer: its.id, n: its.n, offset: buffer.timestampOffset, ranges: now });
      });
    buffer.addEventListener("updateend", heard);
    buffer.addEventListener("error", heard);
    undo.push(() => {
      buffer.removeEventListener("updateend", heard);
      buffer.removeEventListener("error", heard);
    });
  });
  const { prototype: buffer } = SourceBuffer;
  after(buffer, "changeType", (buffer, [mime]) => {
    const its = buffers.get(buffer);
    if (its) tell({ type: "buffer", source: its.source, buffer: its.id, mime: String(mime) });
  });
  after(buffer, "abort", (buffer) => {
    const its = buffers.get(buffer);
    if (its) tell({ type: "reset", source: its.source, buffer: its.id });
  });
  after(buffer, "appendBuffer", (buffer, [data]) => {
    const its = buffers.get(buffer);
    if (!its) return;
    const bytes = copy(data);
    const { timestampOffset: offset, appendWindowStart: from, appendWindowEnd: to, mode } = buffer;
    tell({ type: "append", source: its.source, buffer: its.id, n: ++its.n, offset, from, to, mode, bytes }, [bytes]);
  });

  return {
    /** The number of the MediaSource a player shows, or null: it plays something else. */
    sourceOf(video) {
      const object = video.srcObject;
      if (object) return sources.get(object) ?? null;
      return addresses.get(video.currentSrc) ?? addresses.get(video.src) ?? null;
    },
    /** Everything each SourceBuffer of this MediaSource was ever given, as stretches of time. */
    have: (source) => [...(had.get(source)?.buffers.values() ?? [])],
    ended: (source) => had.get(source)?.object.readyState === "ended",
    /** Has any player asked for anything yet? */
    any: () => had.size > 0,
    /** Counts a stretch as never given, and takes it out of the browser's hands, so that the player fetches it again. */
    async forget(source, from, to) {
      const { buffers: all } = had.get(source) ?? {};
      for (const [buffer, ranges] of all ?? []) {
        all.set(buffer, without(ranges, from, to));
        for (let i = 0; buffer.updating && i < 40; i++) await new Promise((r) => setTimeout(r, 50));
        try {
          const done = new Promise((r) => (buffer.addEventListener("updateend", r, { once: true }), setTimeout(r, 2000)));
          buffer.remove(from, to);
          await done;
        } catch {} // it has been taken away meanwhile
      }
    },
    /** From here on the page is as it was. */
    stop() {
      on = false;
      for (const f of undo.splice(0)) f();
      had.clear();
      addresses.clear();
    },
  };
}
