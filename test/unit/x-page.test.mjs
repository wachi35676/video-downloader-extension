// The whole script the way a page runs it: X's code loads a timeline, someone
// clicks the button on a video, the answer comes back.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

const timeline = fs.readFileSync(new URL("../fixtures/x/timeline.json", import.meta.url), "utf8");
const POSTER = "https://pbs.twimg.com/amplify_video_thumb/2136231875115118592/img/ucY82sglJGN6j8jV?format=webp&name=medium";

const asked = [];
let next = timeline; // what the server says
const page = Object.assign(new EventTarget(), {
  fetch: async (url) => {
    asked.push(String(url));
    return new Response(next);
  },
});
class HTMLVideoElement {
  poster = "";
  src = "";
  currentSrc = "";
  parentElement = null;
  parentNode = null;
  closest = () => null;
}
Object.assign(globalThis, { window: page, HTMLVideoElement, location: { href: "https://x.com/home", pathname: "/home" }, document: { querySelectorAll: () => [] } });
globalThis.XMLHttpRequest = class {
  open() {}
  send() {}
};
await import("../../src/page/sites/x.js");

const click = (video, n) =>
  new Promise((done) => {
    page.addEventListener("vdl:answer", (e) => done(JSON.parse(e.detail)), { once: true });
    const ask = Object.assign(new Event("vdl:ask", { cancelable: true }), { detail: JSON.stringify({ n }) });
    ask.composedPath = () => [video];
    assert.equal(page.dispatchEvent(ask), false, "the script says that it will answer");
  });
const video = (poster) => Object.assign(new HTMLVideoElement(), { poster });
const moment = () => new Promise((r) => setTimeout(r, 5));

test("before the reply is in, and after", async () => {
  assert.equal((await click(video(POSTER), 1)).source, null);
  const reply = await page.fetch("https://api.x.com/graphql/JPHh5YxR8-2_Y5zRE0FHrQ/UserOriginalsTimeline?variables=%7B%7D");
  assert.equal(await reply.text(), timeline, "the page still gets its reply");
  await moment();
  const { n, source, error } = await click(video(POSTER), 2);
  assert.equal(error, undefined);
  assert.equal(n, 2);
  assert.equal(source.id, "x:2136231875115118592");
  assert.match(source.options[0].url, /\/2136231875115118592\/vid\/avc1\/864x1080\//);
  assert.match(source.title, /^NBA - Snoop Dogg/);
});

test("a click asks X for nothing", async () => {
  const before = asked.length;
  await click(video(POSTER), 3);
  await click(video("https://pbs.twimg.com/amplify_video_thumb/1/img/a.jpg"), 4);
  assert.equal(asked.length, before);
});

test("the replies it reads, and those it leaves alone", async () => {
  const thumb = (id) => `https://pbs.twimg.com/amplify_video_thumb/${id}/img/a.jpg`;
  const reply = (id) => JSON.stringify({ variants: [{ url: `https://video.twimg.com/amplify_video/${id}/vid/avc1/640x360/a.mp4`, bitrate: 1 }] });
  const read = [
    "https://x.com/i/api/graphql/abc/HomeTimeline?variables=1",
    "https://api.x.com/graphql/abc/HomeTimeline",
    "https://pro.x.com/i/api/graphql/abc/HomeTimeline",
    "https://twitter.com/i/api/graphql/abc/HomeTimeline",
    "https://x.com/i/api/2/guide.json?count=20",
    "https://x.com/i/api/2/notifications/all.json?x=1",
    "https://x.com/i/api/1.1/dm/inbox_initial_state.json",
    "https://cdn.syndication.twimg.com/tweet-result?id=1&token=a",
    "https://next-month.example/graphql/abc/HomeTimeline",
    "/i/api/graphql/abc/HomeTimeline",
  ];
  const left = ["https://api.x.com/live_pipeline/events?topic=1", "https://grok.x.com/2/grok/add_response.json", "https://x.com/i/api/1.1/jot/client_event.json", "https://example.com/?https://x.com/i/api/graphql/a"];
  const cases = [...read, ...left];
  for (const [i, url] of cases.entries()) {
    const id = String(9000 + i);
    next = reply(id);
    await page.fetch(url);
    await moment();
    const { source } = await click(video(thumb(id)), 100 + i);
    assert.equal(!!source, read.includes(url), url);
  }
});
