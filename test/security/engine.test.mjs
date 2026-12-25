// What a stream from a hostile page must not be able to do with the engine
// (src/offscreen). Each test says how it should be. Small numbers everywhere:
// the point is that a limit holds, not how much memory this PC has.

import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./which.mjs";

const { Net } = await load("src/offscreen/net.js");
const { parseHls } = await load("src/offscreen/hls.js");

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

test("the person's cookies go to the page's own site and the playlist's, and to no other", async () => {
  const asked = network(() => ({ body: "x" }));
  const net = new Net(quick);
  net.manifest?.("https://cdn.example/list.m3u8?token=1");
  for (const url of ["https://video.example/a.ts", "https://media.video.example/b.ts", "https://cdn.example/c.ts", "https://another.example/private/d.ts"]) await net.bytes(url);
  const included = asked.filter(({ init }) => init.credentials === "include").map(({ url }) => new URL(url).hostname);
  assert.ok(!included.includes("another.example"), `with cookies: ${included.join(", ")}`);
});

test("a request for a page of the internet may only end in the internet", async () => {
  // Edge itself refuses the rest then, redirects and names of the person's own network included.
  const asked = network(() => ({ body: "x" }));
  await new Net(quick).bytes("https://video.example/a.ts");
  assert.equal(asked[0].init.targetAddressSpace, "public");
});
