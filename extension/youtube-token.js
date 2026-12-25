// The PO token of YouTube's own player, read out of the requests it makes for
// video data. Nothing is forged: a download uses the token the player got for
// the very video on screen.
//
// The token is made for one video; with another's, a download breaks off after
// a megabyte or two. The feed loads the next Shorts ahead, so the newest
// request is often a neighbour's. But each request also names the files it is
// for, by itag and time of encoding, and those two together belong to one
// video only.
//
// The body is protobuf (googlevideo's VideoPlaybackAbrRequest). The few fields
// needed are read here by hand, because the worker is not bundled, and because
// whole bodies would soon fill the session storage.

// Until its real token is ready the player sends a short stand-in, which is
// served for the first megabyte or two. A real one has over a hundred bytes.
export const REAL = 60;
const KEEP = 24; // videos per tab

/** The fields of a protobuf message: [number, value], a value being a BigInt or bytes. */
export function* fields(bytes) {
  let at = 0;
  const varint = () => {
    let value = 0n;
    for (let shift = 0n; ; shift += 7n) {
      if (at >= bytes.length || shift > 63n) throw new RangeError("not protobuf");
      const byte = bytes[at++];
      value |= BigInt(byte & 127) << shift;
      if (byte < 128) return value;
    }
  };
  while (at < bytes.length) {
    const tag = Number(varint());
    const type = tag & 7;
    const number = Math.floor(tag / 8);
    if (type === 0) yield [number, varint()];
    else if (type === 1) at += 8;
    else if (type === 5) at += 4;
    else if (type === 2) {
      const end = Number(varint()) + at;
      if (end > bytes.length) throw new RangeError("not protobuf");
      yield [number, bytes.subarray(at, end)];
      at = end;
    } else throw new RangeError("not protobuf");
  }
}
const field = (bytes, wanted) => {
  for (const [number, value] of fields(bytes)) if (number === wanted) return value;
};

/** How a file is named here: "<itag>:<time of encoding>". */
export const fileName = (itag, lastModified) => `${itag}:${lastModified}`;

function fileOf(formatId) {
  const itag = field(formatId, 1);
  const lastModified = field(formatId, 2);
  return itag && lastModified ? fileName(itag, lastModified) : null;
}

/**
 * One request of the player: { token, real, files }, or null if it has no
 * token. `body` is a Uint8Array, if there is one. Players that ask for one
 * file at a time name it, and the token, in the address.
 */
export function readRequest(address, body) {
  const url = new URL(address).searchParams;
  let token = url.get("pot")?.replace(/=+$/, "");
  const files = new Set();
  if (token && url.get("itag") && url.get("lmt")) files.add(fileName(url.get("itag"), url.get("lmt")));
  try {
    for (const [number, value] of fields(body ?? new Uint8Array())) {
      // selected, preferred audio and preferred video formats; buffered ranges
      if (number === 2 || number === 16 || number === 17) files.add(fileOf(value));
      if (number === 3) files.add(fileOf(field(value, 1) ?? new Uint8Array()));
      if (number === 19) {
        const bytes = field(value, 2);
        if (bytes?.length) token = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      }
    }
  } catch {} // not a request of the kind we know
  files.delete(null);
  if (!token || !files.size) return null;
  return { token, real: token.length * 0.75 >= REAL, files: [...files] };
}

const overlap = (a, b) => a.some((file) => b.includes(file));

/** `list` (oldest first) with `request` in it: one entry per video, with the best token seen for it. */
export function remember(list, request) {
  const same = list.filter((r) => overlap(r.files, request.files));
  const better = !request.real && same.findLast((r) => r.real);
  const { token, real } = better || request;
  const files = [...new Set([...same.flatMap((r) => r.files), ...request.files])];
  return [...list.filter((r) => !same.includes(r)), { token, real, files }].slice(-KEEP);
}

/** The token for the video these files belong to: { token, real }, or null. */
export function tokenFor(list = [], files = []) {
  const mine = list.filter((r) => overlap(r.files, files));
  const best = mine.findLast((r) => r.real) ?? mine.at(-1);
  return best ? { token: best.token, real: best.real } : null;
}
