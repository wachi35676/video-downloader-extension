import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { ask, h, html, load, page, shadow } from "./others-page.mjs";

// Feeds and embedded posts are recorded ones. Comments, adverts, results of a
// search and old Reddit are written after what open-source tools for Reddit
// describe and read (test/fixtures/reddit/README.md): nobody has seen those here.

const { filesIn, optionsFrom } = await load("reddit", "https://www.reddit.com/");
const recorded = (name) => html(fs.readFileSync(new URL(`../fixtures/reddit/${name}.html`, import.meta.url), "utf8"));
page("https://www.reddit.com/r/oddlysatisfying/", ...recorded("feed"));
const packaged = document.querySelector("shreddit-player").getAttribute("packaged-media-json");
const signedUntil = 1_798_214_400_000; // `e` in the addresses
const before = signedUntil - 3_600_000;
const HLS = document.querySelector("shreddit-player").getAttribute("src");
const sizes = (files) => files.map((f) => `${f.codec} ${f.width}x${f.height}`);
const kinds = (options) => options.map((o) => `${o.kind} ${new URL(o.url).pathname.split("/").pop()}`);

/** A post the way Reddit's own page has it, and its <video>. */
function post({ attributes = {}, player = {}, tag = "shreddit-player" } = {}) {
  const video = h("video");
  const element = h("shreddit-post", { id: "t3_1abcde", author: "someone", "post-title": "Cat falls off a table", "post-type": "video", ...attributes }, shadow(h(tag, { src: HLS, "post-id": "t3_1abcde", ...player }), h("div", {}, video)));
  return { element, video };
}

test("the biggest H.264 file comes first, although Reddit lists VP9 before it", () => {
  assert.deepEqual(sizes(filesIn(packaged, before)), ["h264 720x1280", "h264 480x854", "h264 360x640", "h264 270x480", "h264 220x392", "vp9 720x1280", "vp9 480x854", "vp9 360x640", "vp9 270x480", "vp9 220x392"]);
});

test("files whose signature has run out are left out", () => {
  assert.deepEqual(filesIn(packaged, signedUntil + 1), []);
  assert.deepEqual(filesIn(packaged, signedUntil - 1000), []); // about to
});

test("no files, or something else in the attribute, is no error", () => {
  for (const json of [null, "", "{", "null", '{"playbackMp4s":{}}']) assert.deepEqual(filesIn(json, before), []);
});

test("sizes come from the name when the list has none", () => {
  const json = JSON.stringify({ a: [{ url: "https://packaged-media.redd.it/x/pb/m2-res_360p.mp4" }, { url: "https://packaged-media.redd.it/x/pb/m2-res_720p.mp4" }] });
  assert.deepEqual(sizes(filesIn(json, before)), ["h264 720x720", "h264 360x360"]);
});

test("best file, then the playlists, then the other files", () => {
  const { id, options } = optionsFrom({ packaged, addresses: [HLS] }, before);
  assert.equal(id, "map055tkdj9i1");
  assert.deepEqual(kinds(options), [
    "file m2-res_1280p.mp4",
    "stream HLSPlaylist.m3u8",
    "stream HLSPlaylist.m3u8",
    "stream DASHPlaylist.mpd",
    ...["m2-res_854p", "m2-res_640p", "m2-res_480p", "m2-res_392p"].map((name) => `file ${name}.mp4`),
    ...["m2-vp9-res_1280p", "m2-vp9-res_854p", "m2-vp9-res_640p", "m2-vp9-res_480p", "m2-vp9-res_392p"].map((name) => `file ${name}.mp4`),
  ]);
  assert.equal(options[1].url, HLS); // as the page has it, then without the signature
  assert.equal(options[2].url, "https://v.redd.it/map055tkdj9i1/HLSPlaylist.m3u8");
});

test("when the files have died the playlists are still there", () => {
  const { id, options } = optionsFrom({ packaged, addresses: [HLS] }, signedUntil + 1);
  assert.equal(id, "map055tkdj9i1");
  assert.deepEqual(new Set(options.map((o) => o.kind)), new Set(["stream"]));
});

test("only VP9 files: the playlists, which have H.264, come before them", () => {
  const json = JSON.parse(packaged);
  json.playbackMp4s.permutations = json.playbackMp4s.permutations.filter((p) => p.source.url.includes("vp9"));
  const { id, options } = optionsFrom({ packaged: JSON.stringify(json), addresses: [] }, before);
  assert.equal(id, "map055tkdj9i1");
  assert.deepEqual(kinds(options).slice(0, 4), ["stream HLSPlaylist.m3u8", "stream DASHPlaylist.mpd", "file m2-vp9-res_1280p.mp4", "file m2-vp9-res_854p.mp4"]);
});

test("the video's number comes from its playlist, whatever the files' addresses look like", () => {
  const { id, options } = optionsFrom({ packaged: packaged.replaceAll("packaged-media.redd.it/", "packaged-media.redd.it/v2/"), addresses: [HLS] }, before);
  assert.equal(id, "map055tkdj9i1");
  assert.equal(options[2].url, "https://v.redd.it/map055tkdj9i1/HLSPlaylist.m3u8");
});

test("a plain MP4 in `src`", () => {
  const src = "https://i.redd.it/abc.mp4?s=1";
  assert.deepEqual(optionsFrom({ packaged: null, addresses: [src] }, before), { id: undefined, options: [{ kind: "file", url: src }] });
});

test("a post: its own player, author and title", async () => {
  const [one, two] = [post(), post({ tag: "shreddit-player-2", attributes: { id: "t3_2", author: "other", "post-title": "Dog" }, player: { src: HLS.replace("map055tkdj9i1", "second") } })];
  page("https://www.reddit.com/r/aww/", h("shreddit-feed", {}, one.element, two.element));
  two.video.duration = 12.5;
  const { source } = await ask(two.video);
  assert.equal(source.id, "reddit:second");
  assert.equal(source.title, "other - Dog");
  assert.equal(source.duration, 12.5);
  assert.ok(source.options.every((o) => o.url.includes("/second/")));
  // Without sound? Of a file that means: there is none. Of a playlist it does not.
  assert.ok((await ask(one.video)).source.options.every((o) => o.silent === (o.kind === "file")));
  assert.equal((await ask(one.video)).source.title, "someone - Cat falls off a table");
});

test("a player outside its post is found by the post's id; a deleted author is no name", async () => {
  const { element } = post({ attributes: { author: "[deleted]" } });
  const video = h("video");
  page("https://www.reddit.com/r/aww/comments/1abcde/", element, h("dialog", {}, shadow(h("shreddit-player", { src: HLS, "post-id": "t3_1abcde" }), video)));
  assert.equal((await ask(video)).source.title, "Cat falls off a table");
});

test("a GIF is one silent MP4", async () => {
  const src = "https://preview.redd.it/xyz.gif?width=640&format=mp4&s=0123";
  const { element, video } = post({ attributes: { "post-type": "gif" }, player: { gif: "", src } });
  page("https://www.reddit.com/r/gifs/", element);
  assert.deepEqual((await ask(video)).source.options, [{ kind: "file", url: src, silent: true }]);
});

test("a GIF in a comment is named after who wrote it", async () => {
  const src = "https://preview.redd.it/xyz.gif?width=370&format=mp4&s=0123";
  const video = h("video");
  const comment = h("shreddit-comment", { author: "commenter" }, shadow(h("shreddit-player", { gif: "" }, h("source", { src })), video));
  page("https://www.reddit.com/r/aww/comments/1abcde/", post().element, comment);
  const { source } = await ask(video);
  assert.equal(source.title, "commenter - Cat falls off a table");
  assert.deepEqual(source.options, [{ kind: "file", url: src, silent: true }]);
});

test("… also when another post comes first on the page", async () => {
  const video = h("video");
  const comment = h("shreddit-comment", { author: "commenter", postid: "t3_1abcde" }, shadow(h("shreddit-player", { gif: "" }), video));
  page("https://www.reddit.com/r/aww/comments/1abcde/", h("shreddit-post", { id: "t3_9", "post-title": "Another" }), post().element, comment);
  assert.equal((await ask(video)).source.title, "commenter - Cat falls off a table");
});

test("an advert, and a result of a search: the title on the player itself", async () => {
  const video = h("video");
  const player = shadow(h("shreddit-player", { "post-id": "t3_ad", "post-title": "Our new shoe", src: HLS }), video);
  for (const around of [h("shreddit-ad-post", {}, player), h("shreddit-ad-post", { id: "t3_ad" }, player), h("div", { "data-id": "search-media-post-unit" }, player)]) {
    page("https://www.reddit.com/r/aww/", around, post().element);
    assert.equal((await ask(video)).source.title, "Our new shoe");
  }
});

test("a video without sound is known to be so", async () => {
  const { element, video } = post({ player: { "has-audio": "false" } });
  page("https://www.reddit.com/r/aww/", element);
  assert.ok((await ask(video)).source.options.every((o) => o.silent));
});

test("a feed, as it is: every video finds its own post", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: before });
  page("https://www.reddit.com/r/oddlysatisfying/", ...recorded("feed"));
  const got = [];
  for (const player of document.querySelectorAll("shreddit-player")) {
    const video = h("video");
    shadow(player, video);
    const { source } = await ask(video);
    got.push([source.id, source.title, kinds(source.options)[0], source.options[0].silent]);
  }
  assert.deepEqual(got, [
    ["reddit:map055tkdj9i1", "someone - particle simulation", "file m2-res_1280p.mp4", true],
    // Posts further down come without files.
    ["reddit:qw4p37d1do9i1", "another - This giant, fluffy Castella sponge cake is baked, sliced, stamped", "stream HLSPlaylist.m3u8", false],
    [undefined, "a_third - Lighthouse Decoder", "file 3sqpq31o6f5i1.gif", true],
  ]);
});

test("a post on another site, as it is", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: before });
  const video = h("video");
  page("https://embed.reddit.com/r/videos/comments/6rrwyj/that_small_heart_attack/?embed=true", ...recorded("embed"));
  shadow(document.querySelector("shreddit-player"), video);
  const { source } = await ask(video);
  assert.equal(source.id, "reddit:zv89llsvexdz");
  assert.equal(source.title, "someone - That small heart attack.");
  assert.deepEqual(sizes(source.options.slice(0, 1)), ["h264 264x480"]);
  assert.deepEqual(kinds(source.options), ["file m2-res_480p.mp4", "stream HLSPlaylist.m3u8", "stream HLSPlaylist.m3u8", "stream DASHPlaylist.mpd", "file m2-res_360p.mp4", "file m2-res_240p.mp4"]);
});

test("a name that cannot be read does not cost the addresses", async () => {
  const video = h("video");
  const drawing = h("a", { href: "https://www.reddit.com/user/someone/" });
  Object.defineProperty(drawing, "pathname", { value: undefined }); // as of an <a> in an <svg>
  page("https://embed.reddit.com/r/aww/comments/1abcde/cat/", drawing, h("h1", {}, "Cat"), shadow(h("shreddit-player", { src: HLS }), video));
  assert.equal((await ask(video)).source.title, "Cat");
});

test("old Reddit", async () => {
  const video = h("video", { src: "blob:https://old.reddit.com/1" });
  const thing = h("div", { class: " thing id-t3_1abcde link", "data-author": "someone" }, h("a", { class: "title may-blank" }, "Cat falls off a table"), h("div", { class: "reddit-video-player-root", "data-hls-url": HLS, "data-dash-url": HLS.replace("HLSPlaylist.m3u8", "DASHPlaylist.mpd") }, video));
  page("https://old.reddit.com/r/aww/", thing);
  const { source } = await ask(video);
  assert.equal(source.title, "someone - Cat falls off a table");
  assert.deepEqual(kinds(source.options), ["stream HLSPlaylist.m3u8", "stream DASHPlaylist.mpd", "stream HLSPlaylist.m3u8", "stream DASHPlaylist.mpd"]);
});

test("a <video> that is not in a player of Reddit's is left to the worker", async () => {
  const video = h("video", { src: "https://example.com/ad.mp4" });
  page("https://www.reddit.com/r/aww/", h("div", {}, video));
  assert.equal((await ask(video)).source, null);
});
