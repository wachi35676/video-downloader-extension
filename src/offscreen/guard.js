// Limits on what a file from a server can do here. What is sent is not always
// a video: it may be a web page, with status 200, or never end. And a broken
// file, or one that is made for it, can name pieces of any size.

import { ALL_FORMATS, BufferSource, CustomSource, Input } from "mediabunny";
import { UserError } from "./errors.js";

const HEAD = 64 * 1024;
const MOST_BYTES = 8 * 2 ** 30; // of a file whose server does not say how long it is
const MOST_AT_ONCE = 256 * 2 ** 20; // a picture, or a file's index
// Can stand before the beginning proper: an MP3's cover picture, a gap in an MP4.
const BEFORE = /^ID3|^.{4}(?:emsg|free|prft|skip|uuid|wide)/s;

async function isMedia(head) {
  if (BEFORE.test(String.fromCharCode(...head.subarray(0, 8)))) return true;
  const input = new Input({ source: new BufferSource(head), formats: ALL_FORMATS });
  try {
    await input.getFormat();
    return true;
  } catch {
    return false;
  } finally {
    input.dispose();
  }
}

/** `write(chunk, at)` for a file that is still coming in: throws as soon as it cannot be a video. */
export function guarded(write) {
  let head = new Uint8Array(HEAD);
  return async (chunk, at) => {
    const end = at + chunk.length;
    if (end > MOST_BYTES) throw new Error("the server does not stop sending");
    if (head && at < HEAD) head.set(chunk.subarray(0, HEAD - at), at);
    if (head && end >= HEAD) {
      if (!(await isMedia(head))) throw new UserError("errNotVideo");
      head = null;
    }
    await write(chunk, at);
  };
}

/** A Mediabunny source of `size` bytes; `read(from, to)` gives those from `from` up to `to`. */
export const limitedSource = (size, read) =>
  new CustomSource({
    getSize: () => size,
    read: (from, to) => {
      if (to - from > MOST_AT_ONCE) throw new UserError("errDamaged");
      return read(from, to);
    },
    prefetchProfile: "fileSystem",
  });

/** The same for a file that is on the disk already. */
export const blobSource = (blob) => limitedSource(blob.size, async (from, to) => new Uint8Array(await blob.slice(from, to).arrayBuffer()));

/**
 * How much of pictures and sound can come out of that many bytes. Copying makes
 * nothing larger, but a small file can name the same bytes a million times.
 */
export const mostFrom = (bytes) => 4 * bytes + 2 ** 22;
