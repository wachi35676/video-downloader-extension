// Passes on everything a page hands to its MediaSources, from the very start.
//
// That is the one place where every video a page can play is there to be
// copied, however its pieces travelled: from addresses that work only once,
// scrambled by the site's own code, over a socket. Nothing is changed for the
// page: the browser's own functions run first, with the same arguments,
// results and errors. (Proxies keep their name, length and source text.)

import { join } from "./ranges.js";

/** Calls `note(self, args, result)` after each successful call of the browser's own function. */
export function after(object, name, note) {
  const own = object?.[name];
  if (typeof own !== "function") return;
  object[name] = new Proxy(own, {
    apply(target, self, args) {
      const result = Reflect.apply(target, self, args);
      quietly(() => note(self, args, result));
      return result;
    },
  });
}

/** The same for writing to a property that lives on the prototype (video.src = …). */
export function afterSet(prototype, name, note) {
  const own = Object.getOwnPropertyDescriptor(prototype, name);
  if (!own?.set || !own.configurable) return;
  Object.defineProperty(prototype, name, {
    ...own,
    set(value) {
      own.set.call(this, value);
      quietly(() => note(this, value));
    },
  });
}

function quietly(f) {
  try {
    f();
  } catch (e) {
    console.debug(`[video button] capture: ${e}`);
  }
}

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
 *   { type: "reset", source, buffer }                 abort(): a piece that was begun will not be finished
 *
 * @param {(event: object, transfer?: Transferable[]) => void} tell
 */
export function record(tell) {
  let count = 0;
  const sources = new WeakMap(); // MediaSource, or its handle, -> number
  const buffers = new WeakMap(); // SourceBuffer -> { source, id, n }
  const addresses = new Map(); // blob: address -> number
  const had = new Map(); // number of a MediaSource -> { object, ranges: Map(buffer id -> everything it ever held) }
  const number = (source) => sources.get(source) ?? (sources.set(source, ++count), count);

  after(URL, "createObjectURL", (_, [object], address) => {
    if (object instanceof MediaSource) addresses.set(address, number(object));
  });
  // A MediaSource given as srcObject goes through its handle.
  const handle = Object.getOwnPropertyDescriptor(MediaSource.prototype, "handle");
  if (handle?.get)
    Object.defineProperty(MediaSource.prototype, "handle", {
      ...handle,
      get() {
        const value = handle.get.call(this);
        if (value) quietly(() => sources.set(value, number(this)));
        return value;
      },
    });

  after(MediaSource.prototype, "addSourceBuffer", (source, [mime], buffer) => {
    const its = { source: number(source), id: ++count, n: 0 };
    buffers.set(buffer, its);
    if (!had.has(its.source)) had.set(its.source, { object: source, ranges: new Map() });
    had.get(its.source).ranges.set(its.id, []);
    tell({ type: "buffer", source: its.source, buffer: its.id, mime: String(mime) });
    buffer.addEventListener("updateend", () =>
      quietly(() => {
        if (!its.n) return;
        const now = ranges(buffer.buffered);
        const { ranges: all } = had.get(its.source);
        all.set(its.id, join([...all.get(its.id), ...now], 0.02));
        tell({ type: "appended", source: its.source, buffer: its.id, n: its.n, offset: buffer.timestampOffset, ranges: now });
      })
    );
  });
  after(SourceBuffer.prototype, "changeType", (buffer, [mime]) => {
    const its = buffers.get(buffer);
    if (its) tell({ type: "buffer", source: its.source, buffer: its.id, mime: String(mime) });
  });
  after(SourceBuffer.prototype, "abort", (buffer) => {
    const its = buffers.get(buffer);
    if (its) tell({ type: "reset", source: its.source, buffer: its.id });
  });
  after(SourceBuffer.prototype, "appendBuffer", (buffer, [data]) => {
    const its = buffers.get(buffer);
    if (!its) return;
    const bytes = copy(data);
    const { timestampOffset: offset, appendWindowStart: from, appendWindowEnd: to, mode } = buffer;
    tell({ type: "append", source: its.source, buffer: its.id, n: ++its.n, offset, from, to, mode, bytes }, [bytes]);
  });

  return {
    sourceOf(video) {
      const object = video.srcObject;
      if (object && sources.has(object)) return sources.get(object);
      return addresses.get(video.currentSrc) ?? addresses.get(video.src) ?? null;
    },
    /** Everything each SourceBuffer of this MediaSource was ever given, as stretches of time. */
    have: (source) => [...(had.get(source)?.ranges.values() ?? [])],
    ended: (source) => had.get(source)?.object.readyState === "ended",
  };
}
