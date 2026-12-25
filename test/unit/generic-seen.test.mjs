// What the button offers for a video (extension/seen.js), with a pretended
// browser: a list of what the tab loaded, and servers that answer from a table.
// The shapes come from real pages (survey of 25 December 2026), the addresses
// are made up.
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { describe, test } from "node:test";
import { ownFile, seen } from "../../extension/seen.js";

const NOW = 1_800_000_000_000;
const DOC = "DOCUMENT-1";
const playlist = (seconds, name = "s", extra = "") => `#EXTM3U\n#EXT-X-TARGETDURATION:4\n${extra}${Array.from({ length: Math.ceil(seconds / 4) }, (_, i) => `#EXTINF:${Math.min(4, seconds - i * 4).toFixed(3)},\n${name}${i}.ts\n`).join("")}#EXT-X-ENDLIST\n`;
const master = (...variants) => `#EXTM3U\n${variants.map(([w, h]) => `#EXT-X-STREAM-INF:BANDWIDTH=${w * h},RESOLUTION=${w}x${h}\n${Math.min(w, h)}.m3u8\n`).join("")}`;

const inFrame = new AsyncLocalStorage(); // is a function running in the page just now?

/**
 * @param net      address -> text, or { text, type?, uses?, byWorkerOnly? } (uses: how many requests it answers)
 * @param cached   addresses the page's cache still holds
 * @param files    address -> [seconds, width, height], what a <video> finds out about a file
 * @param player   what the page's own player says (askPlayers)
 * @param blob     what is behind the player's blob: address (openBlob)
 */
function browser({ net = {}, cached = [], files = {}, player = null, blob = null, streams = [], workers = [], media = [], outer = null }) {
  const asked = []; // by anybody
  const byWorker = [];
  const uses = {};
  const copies = new Map(cached.map((url) => [url, net[url].text ?? net[url]]));
  globalThis.fetch = async (url, { cache } = {}) => {
    url = String(url);
    if (cache === "force-cache" && copies.has(url)) return new Response(copies.get(url));
    asked.push(url);
    if (!inFrame.getStore()) byWorker.push(url);
    const entry = net[url];
    const answer = typeof entry === "string" ? { text: entry } : entry;
    if (answer?.byWorkerOnly && inFrame.getStore()) throw new TypeError("no CORS");
    uses[url] = (uses[url] ?? 0) + 1;
    if (!answer || uses[url] > (answer.uses ?? Infinity)) return new Response("no", { status: 403 });
    if (cache !== "no-store") copies.set(url, answer.text);
    return new Response(answer.text, { headers: { "content-type": answer.type ?? "text/plain" } });
  };
  const inPage = {
    askPlayers: () => player,
    openBlob: () => blob,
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

const video = (more = {}) => ({
  src: "blob:https://site.example/1",
  streamed: true,
  duration: 60,
  live: false,
  width: 1280,
  height: 720,
  buffered: [],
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
const ask = (v, frameId = 0) => seen(v, 7, frameId, DOC);
const urls = ({ options }) => options.map((o) => `${o.kind} ${o.url}`);

describe("a plain address", () => {
  const at = "https://img.example/photo/ae5Ag7B_460sv";
  test("formats the browser likes best come first, chat apps need the last (9GAG)", async () => {
    browser({ files: { [`${at}.mp4`]: [44.65, 460, 288], [`${at}vp9.webm`]: [44.65, 460, 288] } });
    const source = (url, type) => ({ url, type, lines: 0, by: "source" });
    const v = video({ src: `${at}av1.mp4`, duration: 44.65, width: 460, height: 288, addresses: [source(`${at}av1.mp4`, 'video/mp4; codecs="av01.0.00M.08, opus"'), source(`${at}vp9.webm`, 'video/webm; codecs="vp9, opus"'), source(`${at}.mp4`, "video/mp4")] });
    const found = await ask(v);
    assert.deepEqual(urls(found).slice(0, 2), [`file ${at}.mp4`, `file ${at}av1.mp4`]);
  });

  test("a better size in the player's settings (LinkedIn)", async () => {
    const list = (lines) => `https://dms.example/playlist/vid/v2/D56/mp4-${lines}p-30fp-crf28/0/17?e=1`;
    browser({ files: { [list(360)]: [30, 640, 360], [list(720)]: [30, 1280, 720] } });
    const v = video({ src: list(640), duration: 30, width: 1138, height: 640, addresses: [360, 640, 720].map((lines) => ({ url: list(lines), type: "video/mp4", lines, by: "attribute" })) });
    assert.deepEqual(urls(await ask(v)).slice(0, 2), [`file ${list(720)}`, `file ${list(640)}`]);
  });

  test("no H.264 at all: the biggest picture, not the odd one in a .mov (Wikimedia)", async () => {
    const wiki = "https://upload.example/transcoded/a/ab/Backflip.webm/Backflip.webm";
    const list = [["144p.mjpeg.mov", "video/quicktime", 144], ["480p.vp9.webm", 'video/webm; codecs="vp9, opus"', 480], ["720p.vp9.webm", 'video/webm; codecs="vp9, opus"', 720]];
    browser({ files: Object.fromEntries(list.map(([name, , lines]) => [`${wiki}.${name}`, [12, (lines * 16) / 9, lines]])) });
    const v = video({ src: `${wiki}.480p.vp9.webm`, streamed: false, duration: 12, width: 854, height: 480, addresses: list.map(([name, type, lines]) => ({ url: `${wiki}.${name}`, type, lines, by: "source" })) });
    assert.deepEqual(urls(await ask(v)).slice(0, 2), [`file ${wiki}.720p.vp9.webm`, `file ${wiki}.480p.vp9.webm`]);
  });

  test("a setting that names another film is not used", async () => {
    browser({ files: { "https://x.example/next-1080.mp4": [95, 1920, 1080] } });
    const v = video({ src: "https://x.example/this.mp4", addresses: [{ url: "https://x.example/next-1080.mp4", type: "", lines: 1080, by: "attribute" }] });
    assert.deepEqual(urls(await ask(v)), ["file https://x.example/this.mp4", "page https://x.example/this.mp4"]);
  });

  test("an address only the page's service worker answers is read in the page", async () => {
    browser({});
    const src = "https://web.example/stream/77.mp4";
    const v = video({ src, requests: [{ url: src, by: "video", type: "video/mp4", inside: true, first: NOW, last: NOW }] });
    assert.deepEqual(urls(await ask(v)), [`page ${src}`, `file ${src}`]);
  });

  test("… but not when the worker only passed it on", async () => {
    const src = "https://web.example/stream/77.mp4";
    browser({ media: [] });
    globalThis.chrome.storage.session.get = async () => ({ media: { workers: [{ url: src, initiator: "https://site.example", time: NOW, first: NOW }] } });
    const v = video({ src, requests: [{ url: src, by: "video", type: "video/mp4", inside: true, first: NOW, last: NOW }] });
    assert.equal(urls(await ask(v))[0], `file ${src}`);
  });
});

describe("a stream", () => {
  const base = "https://cdn.example/v/77";
  const net = { [`${base}/master.m3u8`]: master([1280, 720], [640, 360]), [`${base}/720.m3u8`]: playlist(60), [`${base}/360.m3u8`]: playlist(60) };

  test("is offered as it is, and from the page's own copy", async () => {
    browser({ net, streams: [{ url: `${base}/master.m3u8` }] });
    const { options } = await ask(video());
    assert.deepEqual(options.map(({ texts, ...o }) => o), Array(2).fill({ kind: "stream", url: `${base}/master.m3u8`, duration: 60, lines: 720 }));
    assert.deepEqual([options[0].texts, Object.keys(options[1].texts)], [undefined, [`${base}/master.m3u8`, `${base}/720.m3u8`]]);
  });

  test("good for one request: the page's copy first", async () => {
    browser({ net: { ...net, [`${base}/master.m3u8`]: { text: net[`${base}/master.m3u8`], uses: 0 } }, cached: [`${base}/master.m3u8`], streams: [{ url: `${base}/master.m3u8` }] });
    const { options } = await ask(video());
    assert.ok(options[0].texts[`${base}/master.m3u8`].startsWith("#EXTM3U"));
    assert.equal(options[1].texts, undefined);
  });

  test("the address says nothing, the content type does", async () => {
    browser({ net: { "https://api.example/play/77": playlist(60) }, streams: [{ url: "https://api.example/play/77", type: "application/vnd.apple.mpegurl" }] });
    assert.equal(urls(await ask(video()))[0], "stream https://api.example/play/77");
  });

  test("only the size that plays was seen: its master is what the page got just before", async () => {
    const [disguised, one] = ["https://site.example/api/watch/77", "https://cdn.example/77/360.m3u8"];
    const text = `#EXTM3U\n${[[640, 360], [1280, 720]].map(([w, h]) => `#EXT-X-STREAM-INF:BANDWIDTH=${w * h},RESOLUTION=${w}x${h}\nhttps://cdn.example/77/${h}.m3u8\n`).join("")}`;
    const seenAt = { net: { [disguised]: text, [one]: playlist(60) }, streams: [{ url: one, first: NOW + 200, time: NOW + 200 }] };
    const reply = (first) => ({ url: disguised, by: "fetch", type: "text/plain", size: 300, first, last: first, times: 1, inside: false });
    browser(seenAt);
    const [option] = (await ask(video({ requests: [reply(NOW + 50)] }))).options;
    assert.deepEqual([option.url, option.lines], [disguised, 720]);
    // Long before: not looked at.
    const { asked } = browser(seenAt);
    assert.equal(urls(await ask(video({ requests: [reply(NOW - 60_000)] })))[0], `stream ${one}`);
    assert.ok(!asked.includes(disguised));
  });

  test("signed, but its variants are named without the signature (Loom)", async () => {
    const [m, v] = ["https://cdn.example/77/master.m3u8", "https://cdn.example/77/720.m3u8"];
    const key = "?Policy=eyJ&Signature=abc&Key-Pair-Id=K1";
    const net = { [m + key]: master([1280, 720]), [v + key]: playlist(60) };
    const load = (url) => ({ url: url + key, type: "application/vnd.apple.mpegurl", first: NOW + 100, time: NOW + 100 });
    // The player's own request for the variant tells the length, or the master's signature does.
    for (const streams of [[load(m), load(v)], [load(m)]]) {
      const other = { url: "https://cdn.example/88/index.m3u8", first: NOW + 50, time: NOW + 50 };
      browser({ net: { ...net, [other.url]: playlist(30) }, streams: [other, ...streams] });
      const answer = await ask(video());
      assert.deepEqual([...new Set(urls(answer))], [`stream ${m + key}`]);
      assert.equal(answer.options[0].duration, 60);
    }
  });

  test("inside JSON: placed where the player found its first piece", async () => {
    const api = "https://api.example/video/77";
    browser({ net: { [api]: { text: JSON.stringify({ data: [{ hls: playlist(60, "part-") }] }), type: "application/json" } } });
    const request = (url, type) => ({ url, by: "fetch", type, size: 2000, first: NOW + 50, last: NOW + 50 });
    const { options } = await ask(video({ requests: [request(api, "application/json"), request("https://edge.example/x/77/part-0.ts?t=1", "video/mp2t")] }));
    assert.equal(options.length, 1);
    assert.match(options[0].url, /^https:\/\/edge\.example\/x\/77\/[\w-]+\.m3u8$/);
    assert.equal(options[0].texts[options[0].url], playlist(60, "part-"));
  });

  test("of the document that was in this frame before: not ours", async () => {
    browser({ net, streams: [{ url: `${base}/master.m3u8`, documentId: "GONE" }] });
    assert.deepEqual(await ask(video()).then(({ options, why }) => [options, why]), [[], "seenNothing"]);
  });

  test("of another frame in an earlier view: not ours, though the length fits", async () => {
    const url = "https://cdn.example/before/index.m3u8";
    browser({ net: { [url]: playlist(60) }, streams: [{ url, frameId: 5, documentId: "OTHER", old: true }] });
    assert.deepEqual(urls(await ask(video())), []);
    browser({ net: { [url]: playlist(60) }, streams: [{ url, frameId: 5, documentId: "OTHER" }] });
    assert.deepEqual(urls(await ask(video()))[0], `stream ${url}`);
  });
  test("loaded by a worker of the site: only with the right length", async () => {
    const workers = [{ url: `${base}/master.m3u8`, initiator: "https://site.example", first: NOW + 100, time: NOW + 100 }];
    browser({ net, workers });
    assert.equal(urls(await ask(video()))[0], `stream ${base}/master.m3u8`);
    browser({ net, workers });
    assert.equal((await ask(video({ duration: 80 }))).why, "seenNothing");
    browser({ net, workers: [{ ...workers[0], initiator: "https://elsewhere.example" }] });
    assert.equal((await ask(video())).why, "seenNothing");
  });

  test("the page's one MP4 of the same film is simpler (Pinterest)", async () => {
    const mp4 = "https://v1.example/videos/77_720w.mp4";
    const hint = { url: mp4, type: "", lines: 720, by: "page" };
    browser({ net, streams: [{ url: `${base}/master.m3u8` }], files: { [mp4]: [60.02, 1280, 720] } });
    assert.equal(urls(await ask(video({ addresses: [hint] })))[0], `file ${mp4}`);
    // The page's trailer, half a second shorter, is not it.
    browser({ net, streams: [{ url: `${base}/master.m3u8` }], files: { [mp4]: [59.5, 1280, 720] } });
    assert.equal(urls(await ask(video({ addresses: [hint] })))[0], `stream ${base}/master.m3u8`);
  });

  test("protected: says so and offers nothing", async () => {
    const locked = playlist(60, "s", '#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://1",KEYFORMAT="com.apple.streamingkeydelivery"\n');
    browser({ net: { ...net, [`${base}/720.m3u8`]: locked, [`${base}/360.m3u8`]: locked }, streams: [{ url: `${base}/master.m3u8` }], media: [{ url: `${base}/x.mp4`, size: 9e6, ranged: true }] });
    const found = await ask(video());
    assert.deepEqual([found.options, found.why], [[], "seenProtected"]);
  });

  test("a protected player and a manifest nobody could read: no guess", async () => {
    browser({ net: {}, streams: [{ url: `${base}/master.m3u8` }] });
    assert.equal((await ask(video({ protected: true }))).why, "seenProtected");
  });
});

describe("nothing loaded yet", () => {
  const idle = (more) => video({ src: "", streamed: false, duration: null, width: 0, height: 0, since: null, ready: null, ...more });
  const hint = (url, by) => ({ url, by, type: "", lines: 0 });
  const clip = "https://clips.example/f2/clip_01J8RGZRKH/playlist.m3u8";

  test("the page's scripts name its clip (Kick)", async () => {
    browser({ net: { [clip]: playlist(30), "https://clips.example/f2/clip_01OTHER999/playlist.m3u8": playlist(12) } });
    const addresses = [hint("https://clips.example/f2/clip_01OTHER999/playlist.m3u8", "script"), hint(clip, "script")];
    const found = await ask(idle({ addresses, frameUrl: "https://site.example/clips/clip_01J8RGZRKH" }));
    assert.equal(urls(found)[0], `stream ${clip}`);
  });
  test("several films and no telling which", async () => {
    browser({ net: { "https://x.example/a.m3u8": playlist(30), "https://x.example/b.m3u8": playlist(12) } });
    const found = await ask(idle({ addresses: [hint("https://x.example/a.m3u8", "script"), hint("https://x.example/b.m3u8", "script")] }));
    assert.equal(found.why, "seenNotStarted");
  });
  test("one of several players: what the page says somewhere is not enough", async () => {
    browser({ net: { [clip]: playlist(30) } });
    assert.equal((await ask(idle({ addresses: [hint(clip, "script")], count: 3 }))).why, "seenNotStarted");
    assert.equal(urls(await ask(idle({ addresses: [hint(clip, "attribute")], count: 3 })))[0], `stream ${clip}`);
  });
});

describe("names", () => {
  const framed = (titles) => video({ title: "Player", titles: { title: "Player", own: null, near: null, page: null, ...titles }, src: "https://x.example/a.mp4" });
  test("a frame that says nothing is named by the page around it", async () => {
    browser({ outer: { title: "How bread rises" } });
    assert.equal((await ask(framed(), 3)).title, "How bread rises");
  });
  test("a frame with a real title keeps it", async () => {
    browser({ outer: { title: "Lesson 4" } });
    assert.equal((await ask({ ...framed({ page: "Kneading" }), title: "Kneading" }, 3)).title, "Kneading");
  });
});

describe("only what the player itself is at (ownFile)", () => {
  const own = async (v, more) => {
    const { asked } = browser({ streams: [{ url: "https://cdn.example/a/master.m3u8" }], media: [{ url: "https://cdn.example/next.mp4", size: 4e6 }], ...more });
    const { options } = await ownFile(v, 7, 0, DOC);
    assert.deepEqual(asked, []);
    return urls({ options });
  };
  const src = "https://web.example/77.mp4";
  const others = [{ url: "https://web.example/77-1080.mp4", type: "video/mp4", lines: 1080, by: "player" }];

  test("its address, by the browser or else by the page", async () => {
    assert.deepEqual(await own(video({ src, streamed: false, addresses: others })), [`file ${src}`, `page ${src}`]);
    const requests = [{ url: src, by: "video", type: "video/mp4", inside: true, first: NOW, last: NOW }];
    assert.deepEqual(await own(video({ src, streamed: false, requests })), [`page ${src}`, `file ${src}`]);
  });
  test("data that the page holds", async () => {
    const v = video();
    assert.deepEqual(await own(v, { blob: { type: "video/mp4", size: 2e6 } }), [`file ${v.src}`]);
  });
  test("a player with keys: the worker looks whether the file is protected, a page's copy nobody would", async () => {
    assert.deepEqual(await own(video({ src, streamed: false, protected: true })), [`file ${src}`]);
    assert.deepEqual(await own(video({ protected: true }), { blob: { type: "video/mp4", size: 2e6 } }), []);
  });
  test("nothing for a player fed in pieces, a camera or an empty one", async () => {
    assert.deepEqual(await own(video()), []);
    assert.deepEqual(await own(video(), { blob: { text: playlist(60) } }), []);
    assert.deepEqual(await own(video({ src: "blob:srcObject", camera: true })), []);
    assert.deepEqual(await own(video({ src: "", addresses: others })), []);
  });
});

describe("the person's own network", () => {
  const inside = ["http://192.168.1.1/list.m3u8", "http://127.0.0.1:8123/list.m3u8", "http://router.local/list.m3u8"];

  test("an address that is only written in a page of the internet is not asked for", async () => {
    for (const by of ["player", "source", "attribute", "link", "page", "script"]) {
      const hints = inside.map((url) => ({ url, type: "application/x-mpegurl", lines: 0, by }));
      const { asked } = browser({ net: Object.fromEntries(inside.map((url) => [url, playlist(60)])), player: by === "player" ? hints : null });
      const idle = { src: "", streamed: false, duration: null, width: 0, height: 0, since: null, ready: null };
      for (const v of [video({ ...idle, addresses: hints }), video({ addresses: hints })]) assert.deepEqual(urls(await ask(v)), [], by);
      assert.deepEqual(asked, [], by);
    }
  });

  test("nor one that a manifest names: the page may write that, too", async () => {
    const url = "https://cdn.example/master.m3u8";
    const net = { [url]: "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\nhttp://192.168.1.1/720.m3u8\n" };
    const { byWorker } = browser({ net, streams: [{ url }] });
    await ask(video());
    assert.deepEqual(byWorker, []);
  });

  test("a page of that network may", async () => {
    const [url] = inside;
    const { byWorker } = browser({ net: { [url]: { text: playlist(60), byWorkerOnly: true } }, streams: [{ url }] });
    assert.equal(urls(await ask(video({ frameUrl: "http://192.168.1.20/cameras" })))[0], `stream ${url}`);
    assert.deepEqual(byWorker, [url]);
  });
});

describe("pictures that chat apps play", () => {
  // New York Times: the browser took the first <source>.
  const at = "https://vp.example/video";
  const one = (seconds, ending) => `#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-TARGETDURATION:9\n${Array.from({ length: seconds / 8 }, (_, i) => `#EXTINF:8.000,\nx-${i}.${ending}\n`).join("")}#EXT-X-ENDLIST\n`;
  const net = {
    [`${at}/hlsfmp4/1_wg_av1-1080p/master.m3u8`]: `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2707111,RESOLUTION=608x1080,CODECS="av01.0.04M.08,mp4a.40.2"\n${at}/media/1_wg_av1-1080p.m3u8\n`,
    [`${at}/media/1_wg_av1-1080p.m3u8`]: one(80, "fmp4"),
    [`${at}/hlsfmp4/1_wg/index-f1-v1-a1.m3u8`]: one(80, "m4s"),
    [`${at}/hls/1_wg/index-f1-v1-a1.m3u8`]: one(80, "ts"),
  };
  const [av1, , fragments, ts] = Object.keys(net);
  const source = (url, type) => ({ url, type, lines: 0, by: "source" });
  const sources = [source(av1, 'video/mp4; codecs="av01.0.04M.08, mp4a.40.2"'), source(fragments, "application/vnd.apple.mpegurl"), source(ts, "application/vnd.apple.mpegurl"), source(`${at}/1_wg_av1-1080p.mp4`, 'video/mp4; codecs="av01.0.04M.08, mp4a.40.2"')];
  const playing = (more) => video({ src: av1, streamed: false, duration: 80, width: 608, height: 1080, addresses: sources, ...more });
  const known = { [ts]: [80, 608, 1080], [fragments]: [80, 608, 1080], [`${at}/1_wg_av1-1080p.mp4`]: [80, 608, 1080] };

  test("H.264 from another <source> before the AV1 that plays", async () => {
    browser({ net, streams: [{ url: av1 }], files: known });
    const { options } = await ask(playing());
    const inOrder = options.filter((o) => !o.texts).map((o) => `${o.kind} ${o.url}`);
    assert.deepEqual(inOrder, [`stream ${ts}`, `stream ${fragments}`, `stream ${av1}`]);
  });
  test("… unless it lasts longer: that is another film", async () => {
    browser({ net: { ...net, [ts]: one(88, "ts"), [fragments]: one(88, "m4s") }, streams: [{ url: av1 }], files: known });
    assert.equal(urls(await ask(playing()))[0], `stream ${av1}`);
  });
  test("a plain H.264 file before an AV1 stream, even if it is smaller", async () => {
    const mp4 = `${at}/1_wg_480p.mp4`;
    browser({ net, streams: [{ url: av1 }], files: { [mp4]: [80, 270, 480] } });
    assert.equal(urls(await ask(playing({ addresses: [sources[0], source(mp4, "video/mp4")] })))[0], `file ${mp4}`);
  });
});
