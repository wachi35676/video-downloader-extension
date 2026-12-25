import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { ask, h, load, page } from "./others-page.mjs";

// Two posts as Bluesky's public API gives them (app.bsky.feed.getPosts), cut
// down to what the script reads: one with a video, one that quotes a post with
// a video.
const text = fs.readFileSync(new URL("../fixtures/bluesky/getPosts.json", import.meta.url), "utf8");
const [own, quoting] = JSON.parse(text).posts;
const quoted = quoting.embed.record;
const { nameOf, postWith } = await load("bluesky", "https://bsky.app/");

const player = (embed) => h("video", { poster: embed.thumbnail, src: "blob:https://bsky.app/1" });

/** Puts `video` into a stand-in for React's tree, inside components with these props. */
function drawn(video, ...components) {
  const root = {};
  const fibers = [{ stateNode: root, memoizedProps: null }, ...components.map((memoizedProps) => ({ stateNode: null, memoizedProps })), { stateNode: video, memoizedProps: {} }];
  fibers.forEach((fiber, i) => Object.assign(fiber, { return: fibers[i - 1] ?? null, child: fibers[i + 1] ?? null, sibling: null, alternate: null }));
  root.current = fibers[0];
  video.__reactFiber$x = fibers.at(-1);
  return video;
}

test("the poster says which stream is this video's, whatever else was loaded", async () => {
  const video = drawn(player(own.embed), { post: own }, { embed: own.embed, post: own });
  video.duration = 36.867;
  page("https://bsky.app/profile/theonion.com", h("div", {}, drawn(player(quoted.embeds[0]), { embed: quoted.embeds[0], post: quoted }), video));
  assert.deepEqual((await ask(video)).source, {
    id: `bluesky:${own.embed.cid}`,
    title: "The Onion - Epidemiologists Confirm First Airborne Transmission Of Mar-A-Lago Face",
    duration: 36.867,
    options: [{ kind: "stream", url: own.embed.playlist, silent: false }],
  });
});

test("a quoted post's video is named after the quoted post", async () => {
  const embed = quoted.embeds[0];
  const post = { uri: quoted.uri, author: quoted.author, record: quoted.value }; // what the site makes of it
  const video = drawn(player(embed), { post: quoting }, { embed, post });
  page("https://bsky.app/", video);
  const { source } = await ask(video);
  assert.match(source.title, /^Bluesky - Post editing is here in beta!/);
  assert.equal(source.options[0].url, embed.playlist);
});

test("a quote with a video of its own: the post's own one, not the quoted one", async () => {
  const embed = { $type: "app.bsky.embed.recordWithMedia#view", record: { record: quoted }, media: own.embed };
  assert.equal(postWith(own.embed.cid, { posts: [{ ...own, embed }] }).uri, own.uri);
  const video = drawn(player(own.embed), { embed, post: own }, { embed: own.embed, post: own });
  page("https://bsky.app/", video);
  const { source } = await ask(video);
  assert.equal(source.options[0].url, own.embed.playlist);
  assert.match(source.title, /^The Onion - /);
});

test("without a poster, the address in the data of the component that drew the player", async () => {
  const { thumbnail, ...embed } = own.embed;
  const video = drawn(h("video", { src: "blob:https://bsky.app/1" }), { embed, post: own });
  page("https://bsky.app/", video);
  assert.equal((await ask(video)).source.options[0].url, embed.playlist);
});

test("a GIF has no sound", async () => {
  const embed = { ...own.embed, presentation: "gif" };
  const video = drawn(player(embed), { embed, post: own });
  page("https://bsky.app/", video);
  assert.equal((await ask(video)).source.options[0].silent, true);
});

test("without the page's data there is still the right stream", async () => {
  const video = player(own.embed);
  page("https://bsky.app/", video);
  const { source } = await ask(video);
  assert.equal(source.title, "");
  assert.equal(source.options[0].url, own.embed.playlist);
});

test("no poster, no guess", async () => {
  for (const poster of ["", "https://cdn.bsky.app/img/feed_thumbnail/plain/did:plc:x/y@jpeg", "https://example.com/watch/a/b/thumbnail.jpg"]) {
    const video = h("video", { poster, src: "https://t.gifs.bsky.app/AAAP3/cat.webm" });
    page("https://bsky.app/", video);
    assert.equal((await ask(video)).source, null);
  }
});

test("names: no display name, no text", () => {
  assert.equal(nameOf({ author: { handle: "a.example", displayName: " " }, record: { text: "" } }), "a.example");
  assert.equal(nameOf(null), "");
});

test("the post that shows the video, not the one that quotes it", () => {
  const json = JSON.parse(text);
  assert.equal(postWith(own.embed.cid, json).uri, own.uri);
  assert.equal(postWith(quoted.embeds[0].cid, json).uri, quoted.uri);
  assert.equal(postWith("other", json), null);
  assert.equal(postWith("other", null), null);
});

test("a post on another site: named from the page's own request, before play is pressed", async () => {
  const api = "https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts?uris=x";
  await load("bluesky", "https://embed.bsky.app/embed/x/app.bsky.feed.post/y");
  window.replies = { [api]: text };
  assert.equal(await (await window.fetch(api)).text(), text); // the page's own copy
  await new Promise((r) => setTimeout(r, 20));
  const video = h("video", { poster: own.embed.thumbnail });
  const { source } = await ask(video);
  assert.equal(source.title, "The Onion - Epidemiologists Confirm First Airborne Transmission Of Mar-A-Lago Face");
  assert.equal(source.options[0].url, own.embed.playlist);
});

test("… and a GIF there has no sound either", async () => {
  const api = "https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts?uris=x";
  await load("bluesky", "https://embed.bsky.app/embed/x/app.bsky.feed.post/z");
  window.replies = { [api]: JSON.stringify({ posts: [{ ...own, embed: { ...own.embed, presentation: "gif" } }] }) };
  await window.fetch(api);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((await ask(h("video", { poster: own.embed.thumbnail }))).source.options[0].silent, true);
});

test("only a post on another site needs to be listened to", async () => {
  await load("bluesky", "https://embed.bsky.app/embed/x/app.bsky.feed.post/a");
  assert.notEqual(window.fetch, window.own.fetch);
  await load("bluesky", "https://bsky.app/profile/x");
  assert.equal(window.fetch, window.own.fetch);
});
