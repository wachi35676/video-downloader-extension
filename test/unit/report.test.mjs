// extension/report.js: what is kept of a failure, and the text to copy.

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { clean, failures, hostOf, MOST, optionOf, pageOf, remember, reportText, tidy, WEEK } from "../../extension/report.js";

const SECRET = "a8f5f167f44f4964e6c998dee827110c";
let stored;
beforeEach(() => {
  stored = {};
  globalThis.chrome = { storage: { local: { get: async (key) => structuredClone(key in stored ? { [key]: stored[key] } : {}), set: async (values) => void Object.assign(stored, structuredClone(values)) } } };
});

test("a page's address: what leads there, and nothing that lets somebody in", () => {
  assert.equal(pageOf("https://x.com/NBA/status/1234567890123456789?s=20&t=abc#x"), "https://x.com/NBA/status/1234567890123456789");
  assert.equal(pageOf(`https://www.youtube.com/watch?v=dQw4w9WgXcQ&token=${SECRET}`), "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(pageOf(`https://me:secret@site.example/reset/${SECRET}/now`), "https://site.example/reset/…/now");
  assert.equal(pageOf("https://site.example/a-long-title-about-the-2026-world-cup-final-and-more"), "https://site.example/a-long-title-about-the-2026-world-cup-final-and-more");
  assert.equal(pageOf(`https://site.example/watch?v=${"a".repeat(200)}`), "https://site.example/watch");
  assert.equal(pageOf("file:///C:/Users/me/film.mp4"), "file:");
  assert.equal(pageOf(null), "");
});

test("of a file only the kind and the host", () => {
  assert.equal(optionOf({ kind: "file", url: `https://cdn.example/${SECRET}.mp4?sig=${SECRET}` }), "file cdn.example");
  assert.equal(hostOf("blob:https://site.example/1"), "blob:");
  assert.equal(optionOf({ kind: "capture", url: null }), "capture");
});

test("no address, key or cookie in an inner message", () => {
  for (const text of [`Failed: https://cdn.example/a.mp4?sig=${SECRET}`, `blob:https://cdn.example/${SECRET}`, `{"key":"x","substitutions":["https://cdn.example/${SECRET}"]}`, `Cookie: session=${SECRET}; a=b`, `/path?Policy=eyJTdGF0&Signature=abc`, `Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N`, `~exp=1766~hmac=${SECRET}`]) {
    const said = clean(text);
    assert.doesNotMatch(said, /a8f5f167|eyJ|Signature=|\/a\.mp4/, said);
  }
  assert.equal(clean("network: 12 of 5000 bytes"), "network: 12 of 5000 bytes");
  assert.equal(clean("x".repeat(900)).length, 200);
});

test("the last five, for a week", async () => {
  const from = Date.now();
  for (let i = 0; i < MOST + 2; i++) await remember({ id: String(i), page: "https://a.example/" }, from + i);
  assert.deepEqual((await failures(from + 10)).map((one) => one.id), ["6", "5", "4", "3", "2"]);
  await remember({ id: "6", page: "https://a.example/" }, from + 20); // once more, after a stop of the worker
  assert.equal((await failures(from + 20)).filter((one) => one.id === "6").length, 1);
  await tidy(from + WEEK + 5);
  assert.deepEqual(stored.failures.map((one) => one.id), ["6"]);
  await tidy(from + 2 * WEEK);
  assert.deepEqual(stored.failures, []);
});

test("two at once are both kept", async () => {
  await Promise.all([remember({ id: "a" }), remember({ id: "b" })]);
  assert.equal((await failures()).length, 2);
});

test("the text", () => {
  const at = Date.UTC(2026, 11, 25, 12);
  const failure = { at, page: "https://x.com/a/status/1", by: "button", given: ["file video.twimg.com", "file video.twimg.com"], siteError: "", tried: [{ option: "file video.twimg.com", reason: "refused", detail: "refused: refused (HTTP 403)" }, { option: "stream video.twimg.com", reason: "network", detail: "network" }], reason: "refused", build: "one" };
  assert.equal(
    reportText({ version: "0.8.1", build: "two", edge: "159.0.1.2" }, [failure], { page: "https://x.com/home", frames: [], videos: ["blob: 640x360", "blob: 640x360"], streams: [] }, at),
    `Video Downloader 0.8.1, build two
Edge 159.0.1.2
Copied 2026-12-25T12:00:00Z

No video found
Page: https://x.com/home
Players: blob: 640x360 ×2
Loaded by the tab: nothing

Failed 2026-12-25T12:00:00Z
Page: https://x.com/a/status/1
Build then: one
The site's script: file video.twimg.com ×2
Tried:
  1. file video.twimg.com: refused (HTTP 403)
  2. stream video.twimg.com: network
Reason: refused
`
  );
});
