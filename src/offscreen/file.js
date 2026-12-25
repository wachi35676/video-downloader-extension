// One plain file, fetched as it is: for servers that want a Referer or
// cookies, which chrome.downloads cannot send along.

import { ALL_FORMATS, Input } from "mediabunny";
import { UserError } from "./errors.js";
import { blobSource, guarded } from "./guard.js";

const PIECE = 2 * 2 ** 20;
const AT_ONCE = 6;

/** `ext` is what the file is called when that goes with what is in it. */
export async function fetchFile(job, { url, ext }) {
  const net = job.net.branch();
  const handle = await job.newFile();
  const file = await handle.createWritable();
  const write = (data, position) => file.write({ type: "write", position, data });
  let answer;
  try {
    // The first piece says how long the file is, and whether it comes in pieces.
    const opened = ({ size }) => {
      job.total = () => size;
      job.progress = () => (size ? net.received / size : 0);
    };
    answer = await net.read(url, { to: PIECE - 1, orWhole: true, opened, write: guarded(write) });
    const { size, ranges } = answer;
    let next = PIECE;
    const work = async () => {
      while (ranges && next < size) {
        const from = next;
        next += PIECE;
        const { bytes } = await net.bytes(url, { from, to: Math.min(from + PIECE, size) - 1 });
        await write(bytes, from);
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, work));
    await file.close();
  } catch (e) {
    net.abort(e); // the other pieces
    await file.abort().catch(() => {});
    throw e;
  }
  const blob = await handle.getFile();
  const { type, silent } = await inspect(blob);
  return { blob: new Blob([blob], { type: /^(video|audio)\//.test(answer.type) ? answer.type : type }), ext: extension(type, ext), silent };
}

// What a file may be called, by what is in it; the usual name first.
const NAMES = {
  "video/mp4": [".mp4", ".m4v", ".m4a"],
  "video/quicktime": [".mov", ".mp4"],
  "video/webm": [".webm", ".weba"],
  "video/x-matroska": [".mkv", ".webm"],
  "video/mp2t": [".ts"],
  "audio/mpeg": [".mp3"],
};

export function extension(type, wanted) {
  const names = NAMES[type];
  return !names || names.includes(wanted) ? wanted ?? ".mp4" : names[0];
}

// Servers answer with a web page, too, and with status 200.
async function inspect(blob) {
  const input = new Input({ source: blobSource(blob), formats: ALL_FORMATS });
  try {
    const tracks = await input.getTracks();
    if (!tracks.length) throw new Error("no tracks");
    return { type: (await input.getFormat()).mimeType, silent: !tracks.some((t) => t.isAudioTrack()) };
  } catch {
    throw new UserError("errNotVideo");
  } finally {
    input.dispose();
  }
}
