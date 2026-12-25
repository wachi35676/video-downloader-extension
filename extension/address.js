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
// Cookies go along to the page's own site alone (see below): a private video
// needs them. The page never sees an answer; it only ever becomes a file, and
// only if it is a video.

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

// --- Cookies ----------------------------------------------------------------------
//
// Edge sends all of a site's cookies along with the extension's requests, also
// the ones that no other site's page can make it send (SameSite=Strict). And
// what is asked for next depends on how the request before went. So a page that
// names addresses of another site would learn what this person may see there,
// and from that who they are. Cookies therefore go only to the site that the
// document itself is on. Every other site is asked the way a stranger would ask:
// that is how Safari treats the requests of every page, so players manage.

// Under these, every name belongs to somebody else. The full list has ten
// thousand entries; one that is missing here only means that its names count
// as one site.
const REGISTRY = /^(ac|asn|co|com|edu|go|gob|gouv|gov|id|mil|ne|net|nom|or|org|sch|web)\.[a-z]{2}$/;
const SHARED =
  /\.(amazonaws|appspot|blogspot|firebaseapp|githubusercontent|herokuapp|myshopify|onrender|trycloudflare)\.com$|\.(azurewebsites|cloudfront|ts)\.net$|\.(github|gitlab|ngrok)\.io$|\.(fly|pages|workers)\.dev$|\.(netlify|ngrok-free|replit|run|vercel|web)\.app$|\.glitch\.me$/;

function siteOf(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (/^\[|^[\d.]+$/.test(host) || SHARED.test(host)) return host;
  const names = host.split(".");
  return names.slice(REGISTRY.test(names.slice(-2).join(".")) ? -3 : -2).join(".");
}

/** Do the person's cookies go to `url`, for the document at `documentUrl`? The answer is what fetch() calls `credentials`. */
export const cookiesFor = (url, documentUrl) => (isWeb(url) && isWeb(documentUrl) && siteOf(hostOf(url)) === siteOf(hostOf(documentUrl)) ? "include" : "omit");

/**
 * The browser's fetch() on behalf of the document at `documentUrl`: only what it
 * may ask for, also where a redirect ends, and with cookies only as above (never
 * when `init` says "omit"). `tag` takes the place of a fragment (rules.js).
 */
export async function fetchFor(documentUrl, url, init, tag = "") {
  const no = () => Object.assign(new Error("the page named an address that is not its own to ask"), { final: true });
  const get = async (address, credentials) => {
    if (!mayAsk(address, documentUrl)) throw no();
    const res = await fetch(address.replace(/#.*/s, "") + tag, { ...init, credentials });
    if (!res.url || mayAsk(res.url, documentUrl)) return res;
    res.body?.cancel().catch(() => {});
    throw no();
  };
  const cookies = init?.credentials === "omit" ? "omit" : cookiesFor(url, documentUrl);
  const res = await get(url, cookies);
  if (cookies === "omit" || cookiesFor(res.url || url, documentUrl) === "include") return res;
  // Sent on to another site, and Edge has put that one's cookies in. What it
  // shows this person must not matter, not even whether it said yes or no.
  res.body?.cancel().catch(() => {});
  return get(res.url, "omit");
}
