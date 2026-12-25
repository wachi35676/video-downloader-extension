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
