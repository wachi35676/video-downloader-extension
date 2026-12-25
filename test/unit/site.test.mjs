import assert from "node:assert/strict";
import { test } from "node:test";
import { ask, h, page } from "./others-page.mjs";

test("a resolve() that throws gives an error and leaves nothing behind in the page", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  page("https://example.com/");
  globalThis.window = new EventTarget();
  const { site } = await import("../../src/page/site.js");
  site({
    name: "example",
    resolve() {
      throw new Error("no such player");
    },
  });
  const left = [];
  process.on("unhandledRejection", (e) => left.push(e));
  const { source, error } = await ask(h("video"));
  assert.equal(source, null);
  assert.equal(error, "example: no such player");
  t.mock.timers.tick(60_000);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(left, []);
});
