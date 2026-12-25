// What a stream from a hostile page must not be able to do with the engine
// (src/offscreen). Each test says how it should be. Small numbers everywhere:
// the point is that a limit holds, not how much memory this PC has.

import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./which.mjs";

const { Net } = await load("src/offscreen/net.js");
const { parseHls } = await load("src/offscreen/hls.js");
const { sortVersions } = await load("src/offscreen/choose.js");
const { silentFrame } = await load("src/offscreen/join.js");

/** Answers every request with `answer(url)` and notes what was asked. */
function network(answer) {
  const asked = [];
  globalThis.fetch = async (url, init) => {
    const address = String(url).replace(/#.*/s, "");
    asked.push({ url: address, init });
    const { status = 200, headers = {}, body = "", landed = address } = answer(address, init);
    const res = new Response(body, { status, headers });
    Object.defineProperty(res, "url", { value: landed });
    return res;
  };
  return asked;
}

const quick = { page: "https://video.example/watch", stall: 1000, pause: 1 };

test("the limit for one read holds for what arrives", async () => {
  network(() => ({ status: 206, headers: { "content-range": "bytes 0-9999/10000" }, body: new Uint8Array(10_000) }));
  await assert.rejects(new Net(quick).bytes("https://video.example/a.ts", { from: 0, to: 9_999, limit: 100 }));
});

test("nothing is set aside for a range beyond the limit", async () => {
  // #EXT-X-BYTERANGE:4000000000@0: a playlist of 100 bytes names 4 GB in one
  // piece, and six are asked for at once. Here it is 50 MB, with a limit of 1 MB.
  network(() => ({ status: 206, headers: { "content-range": "bytes 0-9/10" }, body: new Uint8Array(10) }));
  const before = process.memoryUsage().arrayBuffers;
  const net = new Net(quick);
  net.bytes("https://video.example/a.ts", { from: 0, to: 50e6 - 1, limit: 1e6 }).catch(() => {});
  const taken = process.memoryUsage().arrayBuffers - before;
  net.abort(new Error("over"));
  assert.ok(taken < 5e6, `${(taken / 1e6).toFixed(0)} MB before a byte had come`);
});

test("a long line of a playlist takes time in proportion to its length", () => {
  const time = (length) => {
    const text = `#EXTM3U\n#EXT-X-MEDIA:${"A".repeat(length)}\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST\n`;
    const from = performance.now();
    parseHls(text, "https://video.example/a.m3u8");
    return performance.now() - from;
  };
  time(2_000); // compiled now
  const [short, long] = [time(10_000), time(40_000)];
  // Four times the length: 4 is fair, 16 is the square. A playlist may have 64 million characters.
  assert.ok(long < 8 * Math.max(short, 2), `10,000 characters: ${short.toFixed(0)} ms, 40,000: ${long.toFixed(0)} ms`);
});

test("choosing among many versions takes no time to speak of", () => {
  // Every comparison used to read both lists of codecs anew: 0.8 MB of playlist
  // took eight seconds, and after 20 the worker closes the document, with every
  // save that is running in it.
  const versions = Array.from({ length: 300 }, (_, i) => ({ width: 640, height: 360, bandwidth: (i * 7919) % 100_003, codecs: ",".repeat(1000) }));
  const from = performance.now();
  const [best] = sortVersions(versions);
  const took = performance.now() - from;
  assert.equal(best.bandwidth, Math.max(...versions.map((v) => v.bandwidth)));
  assert.ok(took < 1000, `${took.toFixed(0)} ms`);
});

test("silence is only put into sound of a rate that exists", () => {
  const track = (sampleRate) => ({ codec: "aac", config: { sampleRate, numberOfChannels: 2, description: Uint8Array.of(0x11, 0x90) } });
  assert.ok(silentFrame(track(48_000)));
  assert.equal(silentFrame(track(16_000_000)), null, "an hour without sound would be 56 million frames");
});

test("the person's cookies go to the page's own site and to no other, the stream's included", async () => {
  const asked = network(() => ({ body: "x" }));
  const net = new Net(quick);
  net.manifest?.("https://cdn.example/list.m3u8?token=1");
  for (const url of ["https://video.example/a.ts", "https://media.video.example/b.ts", "https://cdn.example/c.ts", "https://another.example/private/d.ts"]) await net.bytes(url);
  const included = asked.filter(({ init }) => init.credentials === "include").map(({ url }) => new URL(url).hostname);
  assert.deepEqual(included, ["video.example", "media.video.example"]);
});

// (Edge itself could refuse the request already, with targetAddressSpace: "public".
// Behind a proxy on this PC it then refuses every request, so it is left out.)
test("what a request finds in the person's own network after a redirect is not used", async () => {
  network(() => ({ body: "secret", landed: "http://192.168.1.1/status" }));
  await assert.rejects(new Net(quick).bytes("https://video.example/a.ts"));
});
