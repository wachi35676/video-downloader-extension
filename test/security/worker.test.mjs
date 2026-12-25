// What a hostile page, or a broken file, must not be able to do with the
// service worker (extension). Each test says how it should be.

import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { load } from "./which.mjs";

test("an offscreen document that hangs is given up like one that has crashed", async () => {
  // One bad file is enough: it keeps the document's only thread busy, so it
  // answers nothing any more. It has not gone away either.
  let open = false;
  const calls = [];
  globalThis.chrome = {
    runtime: {
      onMessage: { addListener() {} },
      getContexts: async () => (open ? [{}] : []),
      sendMessage: (m) => (calls.push(m.type), new Promise(() => {})),
    },
    offscreen: {
      createDocument: async () => (calls.push("create"), void (open = true)),
      closeDocument: async () => (calls.push("close"), void (open = false)),
    },
  };
  const { checkJobs, doJob } = await load("extension/jobs.js");
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
  };
  mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"] });
  try {
    let ended = null;
    doJob({ key: "a", type: "stream" }, () => {}).then(
      () => (ended = "done"),
      (e) => (ended = e.constructor.name)
    );
    await settle();
    // Two minutes in which the worker looks after its jobs every five seconds.
    for (let s = 0; s < 120 && !ended; s += 5) {
      checkJobs(0);
      await settle();
      mock.timers.tick(5000);
      await settle();
    }
    assert.equal(ended, "Lost", `after two minutes: ${ended ?? "still waiting"} (${calls.join(", ")})`);
    assert.ok(calls.includes("close"), "it was not closed, so the next save goes to the same one");
  } finally {
    mock.timers.reset();
  }
});

test("what a frame may ask for goes by the frame, not by the page around it", async (t) => {
  let Browser, video;
  try {
    ({ Browser, video } = await load("test/unit/browser.mjs"));
  } catch {
    return t.skip("no stand-in for Edge on this branch");
  }
  // An advert in a page of the person's own network: their router's, a wiki at work.
  const edge = new Browser({ "http://192.168.1.1/camera.mp4": video() });
  const advert = edge.button({ url: "https://adverts.example/frame", frameId: 3 });
  advert.sender.tab.url = "http://192.168.1.10/start";
  advert.click({ source: { id: "1", options: [{ kind: "file", url: "http://192.168.1.1/camera.mp4" }] } });
  await edge.run(20_000);
  assert.deepEqual(edge.requests.map(({ url }) => url), []);
});

test("no page can fill the memory that all tabs share, or keep the worker busy", async (t) => {
  let Browser;
  try {
    ({ Browser } = await load("test/unit/browser.mjs"));
  } catch {
    return t.skip("no stand-in for Edge on this branch");
  }
  // Edge keeps 10 MB for the whole extension. When they are full, nothing more
  // is remembered for any tab.
  const edge = new Browser();
  edge.start();
  const { wr1: answers, wr2: requests } = edge.worker.listeners;
  const from = { tabId: 7, frameId: 0, documentId: "d", initiator: "https://hostile.example", type: "xmlhttprequest" };
  for (let i = 0; i < 20; i++) for (const hear of answers) hear({ ...from, url: `https://hostile.example/${i}.m3u8?${"x".repeat(1e6)}`, statusCode: 200, timeStamp: i, responseHeaders: [] });
  // Anybody can send this to YouTube's media server, and it need not even
  // answer: a request that names a thousand files, others each time.
  const varint = (n) => (n > 127n ? [Number(n & 127n) | 128, ...varint(n >> 7n)] : [Number(n)]);
  const field = (number, bytes) => [...varint(BigInt(number * 8 + 2)), ...varint(BigInt(bytes.length)), ...bytes];
  for (let i = 0; i < 3; i++) {
    const names = Array.from({ length: 1000 }, (_, itag) => field(2, [8, ...varint(BigInt(itag + 1)), 16, ...varint(BigInt(i + 1))]));
    const bytes = Uint8Array.from([...field(19, field(2, Array(100).fill(65))), ...names.flat()]);
    for (const hear of requests) hear({ ...from, url: "https://a.googlevideo.com/videoplayback?sabr=1&id=a", requestBody: { raw: [{ bytes: bytes.buffer }] } });
  }
  await edge.run(1000);
  const kept = Object.entries(edge.storage).map(([key, value]) => [key, JSON.stringify(value).length]).filter(([, size]) => size > 10_000);
  assert.deepEqual(kept, []);
});
