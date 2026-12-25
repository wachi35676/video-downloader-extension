// A pretended browser for extension/seen.js: a list of what a tab loaded, and
// servers that answer from a table. With the manifests to put on them.
import { AsyncLocalStorage } from "node:async_hooks";
import { seen } from "../../extension/seen.js";

export const NOW = 1_800_000_000_000; // when the player began to load
export const DOC = "DOCUMENT-1";
const inFrame = new AsyncLocalStorage(); // is a function running in the page just now?

/**
 * @param net      address -> text, or { text, type?, uses?, byWorkerOnly?, inPageOnly?, silent? }
 *                 (uses: how many requests it answers; silent: it never does)
 * @param cached   addresses the page's cache still holds
 * @param files    address -> [seconds, width, height], what a <video> finds out about a file
 * @param player   what the page's own player says (askPlayers)
 * @param blob     what openBlob() finds behind the player's blob: address, or behind each: { address: what }
 * @param streams, media            what background.js noted for the tab
 * @param workers                   … and for the pages' workers
 * @param outer    what the page around a frame calls it
 */
export function browser({ net = {}, cached = [], files = {}, player = null, blob = null, streams = [], workers = [], media = [], outer = null } = {}) {
  const asked = []; // by anybody
  const byWorker = [];
  const uses = {};
  const copies = new Map(cached.map((url) => [url, net[url].text ?? net[url]]));
  globalThis.fetch = async (url, { cache, signal } = {}) => {
    url = String(url).replace(/#.*/s, ""); // no network ever sees that
    if (cache === "force-cache" && copies.has(url)) return new Response(copies.get(url));
    asked.push(url);
    const inside = !!inFrame.getStore();
    if (!inside) byWorker.push(url);
    const answer = typeof net[url] === "string" ? { text: net[url] } : net[url];
    if (answer?.silent) await new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    if (answer?.byWorkerOnly && inside) throw new TypeError("no CORS");
    uses[url] = (uses[url] ?? 0) + 1;
    if (!answer || (answer.inPageOnly && !inside) || uses[url] > (answer.uses ?? Infinity)) return new Response("no", { status: 403 });
    if (cache !== "no-store") copies.set(url, answer.text);
    return new Response(answer.text, { headers: { "content-type": answer.type ?? "text/plain" } });
  };
  const inPage = {
    askPlayers: () => player,
    openBlob: (url) => (blob?.type || blob?.text ? blob : (blob?.[url] ?? null)),
    measure: (urls) => urls.map((url) => files[url] && { duration: files[url][0], width: files[url][1], height: files[url][2] }),
  };
  const record = (r) => ({ frameId: 0, documentId: DOC, first: NOW + 100, time: NOW + 100, type: "", ...r });
  globalThis.chrome = {
    storage: { session: { get: async () => ({ streams: { 7: streams.map(record), workers }, media: { 7: media.map(record) } }) } },
    scripting: {
      executeScript: async ({ func, args, target }) => {
        if (target.frameIds[0] === 0 && !func.name) return [{ result: outer }]; // the page around a frame
        return [{ result: await inFrame.run(true, () => (inPage[func.name] ?? func)(...args)) }];
      },
    },
  };
  return { asked, byWorker };
}

/** What inspect() says of a player that is fed by script and knows its film. */
export const video = (more = {}) => ({
  src: "blob:https://site.example/1",
  streamed: true,
  duration: 60,
  live: false,
  growing: false,
  width: 1280,
  height: 720,
  buffered: [],
  player: 1,
  since: NOW,
  ready: NOW + 500,
  others: [],
  requests: [],
  opened: NOW - 5000,
  addresses: [],
  title: "A title",
  titles: { title: "A title", own: null, near: null, page: "A title" },
  count: 1,
  frameUrl: "https://site.example/watch/123",
  ...more,
});
/** … that has not been started. */
export const idle = (more) => video({ src: "", streamed: false, duration: null, width: 0, height: 0, player: null, since: null, ready: null, ...more });
/** One of `others`: what another player of the frame loaded, `at` ms after this one. */
export const other = (more = {}, at = 0) => ({ player: 2, streamed: true, duration: 60, live: false, growing: false, width: 1280, height: 720, since: NOW + at, ready: NOW + at + 500, ...more });
/** … or what this very element had before. */
export const before = (more, at) => other({ player: 1, ...more }, at);
/** A request as the frame's PerformanceObserver notes it. */
export const request = (url, at, more = {}) => ({ url, by: "xmlhttprequest", type: "", size: 0, first: NOW + at, last: NOW + at, times: 1, inside: false, ...more });
/** A manifest that was asked for `at` ms after the player began, for the last time at `last`. */
export const load = (url, at = 100, last = at) => ({ url, first: NOW + at, time: NOW + last });

export const ask = (v, frameId = 0, documentId = DOC) => seen(v, 7, frameId, documentId);
export const urls = ({ options }) => options.map((o) => `${o.kind} ${o.url}`);

// --- Manifests ------------------------------------------------------------------------

/** A finished playlist. `whole`: lengths written as "6", not as "6.000". */
export function vod(seconds, { piece = 6, name = "seg-", ending = ".ts", head = "", whole = false } = {}) {
  const lengths = Array.from({ length: Math.ceil(seconds / piece - 1e-9) }, (_, i) => Math.min(piece, seconds - i * piece));
  return `#EXTM3U\n#EXT-X-TARGETDURATION:${Math.ceil(piece)}\n${head}${lengths.map((l, i) => `#EXTINF:${whole ? Math.round(l) : l.toFixed(5)},\n${name}${i}${ending}\n`).join("")}#EXT-X-ENDLIST\n`;
}
/** A live one: `count` pieces of six seconds, from number `from` on. */
export const onAir = (from, count = 5, name = "seg-") => `#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXT-X-MEDIA-SEQUENCE:${from}\n${Array.from({ length: count }, (_, i) => `#EXTINF:6.000,\n${name}${from + i}.ts\n`).join("")}`;
/** A master: [width, height, address, codecs?] of each size. */
export const master = (...sizes) => `#EXTM3U\n${sizes.map(([w, h, url, codecs]) => `#EXT-X-STREAM-INF:BANDWIDTH=${w * h},RESOLUTION=${w}x${h}${codecs ? `,CODECS="${codecs}"` : ""}\n${url}\n`).join("")}`;
