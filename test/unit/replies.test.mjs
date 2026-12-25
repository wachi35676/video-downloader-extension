// watchReplies() reads along without the page noticing.

import assert from "node:assert/strict";
import { test } from "node:test";
import { watchReplies } from "../../src/page/replies.js";

globalThis.location = { href: "https://site.test/a/" };

test("fetch, open and send still say that they are the browser's own", () => {
  // Sentry's check, as x.com runs it: a fetch that fails it is replaced by one from a hidden frame.
  const native = (f) => /^function\s+\w+\(\)\s+\{\s+\[native code\]\s+\}$/.test(f.toString());
  // Any functions of the engine will do, only what they say of themselves counts here.
  globalThis.window = { fetch: Math.max };
  globalThis.XMLHttpRequest = class {};
  Object.assign(XMLHttpRequest.prototype, { open: Math.min, send: Math.abs });
  watchReplies(() => true, () => {});
  for (const f of [window.fetch, XMLHttpRequest.prototype.open, XMLHttpRequest.prototype.send]) assert.ok(native(f), String(f));
  assert.deepEqual([window.fetch.name, window.fetch.length], ["max", 2]);
});

const got = [];
function page() {
  globalThis.window = {
    fetch: async (input) => {
      if (typeof input === "object" && !(input instanceof Request) && !(input instanceof URL)) throw new TypeError("Cannot convert object to primitive value");
      return new Response("the reply");
    },
  };
  globalThis.XMLHttpRequest = class extends EventTarget {
    status = 200;
    responseType = "";
    responseText = "by request";
    open() {}
    send() {
      this.dispatchEvent(new Event("load"));
    }
  };
  watchReplies((url) => url.includes("/data/"), (text, url) => got.push(`${url} ${text}`));
}

test("the page gets its reply, and so does the script, only for wanted addresses", async () => {
  page();
  assert.equal(await (await window.fetch("data/1")).text(), "the reply");
  assert.equal(await (await window.fetch(new Request("https://site.test/data/2"))).text(), "the reply");
  assert.equal(await (await window.fetch(new URL("https://site.test/other/3"))).text(), "the reply");
  const request = new XMLHttpRequest();
  request.open("GET", "/data/4");
  request.send();
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(got.sort(), ["https://site.test/a/data/1 the reply", "https://site.test/data/2 the reply", "https://site.test/data/4 by request"]);
});

test("a mistake of the page's own fails as it would without us: later, not at once", async () => {
  page();
  const reply = window.fetch(Object.create(null)); // must not throw here
  await assert.rejects(reply, TypeError);
});
