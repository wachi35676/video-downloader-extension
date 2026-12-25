// Which addresses from a page are fetched for it.
//
// A page only gives an address; the request is the extension's, so it would
// pass borders that hold for the page. Two things follow. Only http(s) is
// taken. And a page of the internet cannot name something in the person's own
// network (a router, a camera, a program on this PC): Edge does not let the
// page itself ask there either. A page of that network may. Where a redirect
// leads shows only when the request has been made; what it finds in there is
// not saved.
//
// Cookies do go along, as they would if the person clicked a link to the file;
// a private video on the same site needs them. The page learns nothing of the
// answer: it only ever becomes a file, and only if it is a video.

const LONGEST = 16 * 1024;

export function isWeb(url) {
  if (typeof url !== "string" || url.length > LONGEST || !/^https?:\/\//i.test(url)) return false;
  const { hostname, username, password } = URL.parse(url) ?? {};
  return !!hostname && !username && !password;
}

const LOCAL_NAME = /(^|\.)(localhost|local|lan|internal|intranet|corp|home|private|home\.arpa)$/;

/** This PC, the network it is in, or a name that only means something there. */
export function isLocal(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
  if (host.includes(":")) return isLocalV6(host);
  const [a, b, ...rest] = host.split(".").map(Number);
  // URL has already turned 0x7f.1 and 2130706433 into 127.0.0.1.
  if (rest.length === 2 && [a, b, ...rest].every((n) => n >= 0 && n <= 255)) {
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19));
  }
  return !host.includes(".") || LOCAL_NAME.test(host);
}

function isLocalV6(host) {
  // An IPv4 address in disguise: ::ffff:7f00:1, 64:ff9b::7f00:1
  const inner = /^(?:::ffff:(?:0:)?|64:ff9b::|::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (inner) {
    const [high, low] = inner.slice(1).map((part) => parseInt(part, 16));
    return isLocal([high >> 8, high & 255, low >> 8, low & 255].join("."));
  }
  const first = parseInt(host.split(":")[0] || "0", 16);
  return first === 0 || (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xffc0) === 0xfec0 || (first & 0xff00) === 0xff00;
}

const hostOf = (url) => URL.parse(url)?.hostname ?? "";

/**
 * May the document at `documentUrl` have this fetched? The document, not the
 * page around it: that can be an advert in a page of the person's own network.
 * One whose address nobody knows counts as one of the internet.
 */
export const mayAsk = (url, documentUrl) => isWeb(url) && (!isLocal(hostOf(url)) || (isWeb(documentUrl) && isLocal(hostOf(documentUrl))));
