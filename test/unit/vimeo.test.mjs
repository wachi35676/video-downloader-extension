import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { ask, h, load, page } from "./others-page.mjs";

// What Vimeo gave its player for vimeo.com/76979871 on 25 December 2026, without
// the signatures, the captions and what it knows about the visitor.
const text = fs.readFileSync(new URL("../fixtures/vimeo/protected.json", import.meta.url), "utf8");
const locked = JSON.parse(text);
const { optionsFrom, settingsFor } = await load("vimeo", "https://vimeo.com/76979871");

/** The same for a video that is not protected. */
function open({ id = 1, duration = 62, ...files } = {}) {
  const { drm, ...request } = structuredClone(locked.request);
  const plain = (address) => address.replace(/\/drm\/[^/]+/, "");
  for (const kind of ["dash", "hls"]) for (const cdn of Object.values(request.files[kind].cdns)) for (const key of ["avc_url", "url"]) cdn[key] = plain(cdn[key]);
  Object.assign(request.files, files);
  return { request, video: { ...locked.video, id, duration } };
}
const named = (options) => options.map((o) => `${o.kind} ${new URL(o.url).hostname}${o.height ? ` ${o.height}` : ""}`);

test("the HLS stream of the player's first server, then of the others", () => {
  const { request } = open();
  const options = optionsFrom(request);
  assert.deepEqual(named(options), ["stream vod-adaptive-ak.vimeocdn.com", "stream skyfire.vimeocdn.com"]);
  assert.ok(options.every((o) => /\/playlist\.m3u8\?/.test(o.url)));
});

test("a whole file is better, unless the stream is bigger", () => {
  const file = (height) => ({ url: `https://player.vimeo.com/progressive/${height}.mp4`, width: (height * 16) / 9, height });
  assert.deepEqual(named(optionsFrom(open({ progressive: [file(360), file(720)] }).request)), ["file player.vimeo.com 720", "stream vod-adaptive-ak.vimeocdn.com", "stream skyfire.vimeocdn.com"]);
  assert.deepEqual(named(optionsFrom(open({ progressive: [file(360)] }).request)), ["stream vod-adaptive-ak.vimeocdn.com", "stream skyfire.vimeocdn.com", "file player.vimeo.com 360"]);
  assert.deepEqual(optionsFrom({ files: {} }), []);
});

test("whose settings: the id in the address, else the only ones with this length", () => {
  const all = new Map([open({ id: 111111, duration: 62 }), open({ id: 222222, duration: 10 }), open({ id: 333333, duration: 10 })].map((s) => [String(s.video.id), s]));
  const id = (path, duration) => settingsFor({ path, duration }, all)?.video.id ?? null;
  assert.equal(id("/222222", 9.6), 222222);
  assert.equal(id("/showcase/9999999/video/333333", 9.6), 333333);
  assert.equal(id("/222222", 61.9), null); // another player on its page
  assert.equal(id("/222222", NaN), 222222); // not started
  assert.equal(id("/", 61.85), 111111);
  assert.equal(id("/", 9.6), null); // two of them
  assert.equal(id("/", NaN), null);
});

test("vimeo.com: the settings its player fetches", async () => {
  const api = "https://player.vimeo.com/video/76979871/config?h=0&s=0";
  await load("vimeo", "https://vimeo.com/76979871?share=copy");
  window.replies = { [api]: JSON.stringify(open({ id: 76979871 })) };
  await window.fetch(api);
  await new Promise((r) => setTimeout(r, 20));
  const video = h("video", { src: "blob:https://vimeo.com/1" });
  video.duration = 61.853;
  page("https://vimeo.com/76979871", video);
  const { source } = await ask(video);
  assert.equal(source.id, "vimeo:76979871");
  assert.equal(source.title, "Vimeo - The New Vimeo Player (You Know, For Videos)");
  assert.equal(source.duration, 61.853);
  assert.equal(source.options.length, 2);
});

test("a player on another site: the settings in its page; a protected video has a name and no address", async () => {
  await load("vimeo", "https://player.vimeo.com/video/76979871");
  window.playerConfig = locked;
  const video = h("video");
  page("https://player.vimeo.com/video/76979871", video);
  assert.deepEqual((await ask(video)).source, { id: "vimeo:76979871", title: "Vimeo - The New Vimeo Player (You Know, For Videos)", duration: 62, options: [] });
});

test("no settings, no answer", async () => {
  await load("vimeo", "https://vimeo.com/");
  const video = h("video", { src: "https://vimeo.com/teaser.mp4" });
  page("https://vimeo.com/", video);
  assert.equal((await ask(video)).source, null);
});
