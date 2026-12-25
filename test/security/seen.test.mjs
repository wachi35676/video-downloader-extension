// Whose cookies go along when the extension finds out which stream a video plays
// (extension/seen.js)? The addresses it reads for that are the page's word, and
// what it does next depends on what it reads: a page could see from that what
// the person may see on another site.

import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { test } from "node:test";
import { load } from "./which.mjs";

const { seen } = await load("extension/seen.js");

const inPage = new AsyncLocalStorage();
let asked = []; // what the extension asks for itself, as [credentials, address]
let redirects = {};

globalThis.fetch = async (url, { credentials = "same-origin" } = {}) => {
  if (inPage.getStore()) throw new TypeError("Failed to fetch"); // no CORS: this page may not read it
  asked.push([credentials, url]);
  const res = new Response("#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST\n");
  Object.defineProperty(res, "url", { value: redirects[url] ?? url });
  return res;
};
globalThis.chrome = {
  storage: { session: { get: async () => ({}) } },
  scripting: { executeScript: async ({ func, args }) => [{ result: func.name === "readTexts" ? await inPage.run(true, () => func(...args)) : null }] },
};

/** The page at hostile.example has a player that has not started, with this address in one of its attributes. */
async function look(url) {
  asked = [];
  const video = { src: "", addresses: [{ url, by: "attribute" }], count: 1, requests: [], others: [], buffered: [], opened: 0, duration: null, width: 0, height: 0, titles: {}, title: "", frameUrl: "https://hostile.example/clip" };
  const { options } = await seen(video, 7, 0, "DOCUMENT");
  return { asked, options };
}

test("a playlist on another site is read without the person's cookies there", async () => {
  const { asked, options } = await look("https://bank.example/statement.m3u8");
  assert.deepEqual([...new Set(asked.map(([credentials]) => credentials))], ["omit"]);
  assert.ok(options.length, "and it can be saved");
});

test("one on the page's own site is read with them, as its player would", async () => {
  const { asked } = await look("https://media.hostile.example/clip.m3u8");
  assert.deepEqual(asked, [["include", "https://media.hostile.example/clip.m3u8"]]);
});

test("nothing is read in the person's own network, and what is found there after a redirect is not used", async () => {
  assert.deepEqual((await look("http://192.168.1.1/list.m3u8")).asked, []);
  const address = "https://hostile.example/list.m3u8";
  redirects = { [address]: "http://192.168.1.1/list.m3u8" };
  assert.deepEqual((await look(address)).options, []);
});
