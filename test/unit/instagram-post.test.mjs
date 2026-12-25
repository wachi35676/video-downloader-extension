import assert from "node:assert/strict";
import { test } from "node:test";
import { dig, fixture } from "../fixtures/instagram/page.mjs";
import { inJson, inRedux, inRelay } from "../../src/page/instagram/find.js";
import { bestPair, readManifest } from "../../src/page/instagram/manifest.js";
import { filesOf, idOf, readPost, titleOf } from "../../src/page/instagram/post.js";

const videos = (json) => inJson(json, (m) => filesOf(m).length > 0).map(({ media, around }) => readPost(media, around));
const by = (list, id) => list.find((post) => post.id === id);

test("a reel's page (www.instagram.com/reel/DhTZOV0RKxB/)", () => {
  const [post, ...others] = videos(fixture("reel-page"));
  assert.equal(others.length, 0);
  assert.equal(post.id, "4058698625851894849");
  assert.equal(post.code, "DhTZOV0RKxB");
  assert.equal(post.name, "433");
  assert.equal(post.hasSound, true);
  assert.equal(post.files.length, 3);
  assert.equal(titleOf(post), "433 - THE COLDEST VIDEO YOU’LL SEE TODAY. 🥶");
});

test("the Reels feed: each reel keeps its own data", () => {
  const list = videos(fixture("reels-feed"));
  assert.deepEqual(list.map((p) => p.id).sort(), ["4058354339428538290", "4058405427836139644"]);
  const [silentlyNamed, captioned] = [by(list, "4058354339428538290"), by(list, "4058405427836139644")];
  assert.equal(titleOf(silentlyNamed), "first.account - DhSK8UGTZey"); // no caption: name and code
  assert.match(titleOf(captioned), /^second_account - A caption over two lines 😭/);
  assert.notEqual(silentlyNamed.files[0].url, captioned.files[0].url);
});

test("a carousel: its videos have the post's name, caption and code", () => {
  const list = videos(fixture("carousel-page"));
  assert.deepEqual(list.map((p) => p.id).sort(), ["1455917388444111830", "1455917472833528275", "1455917492202657669"]);
  for (const post of list) {
    assert.equal(post.code, "BQ0eAlwhDrw");
    assert.equal(post.name, "instagram");
    assert.match(titleOf(post), /^instagram - Surprise! 🎉 Swipe left on the post above/);
    assert.equal(post.hasSound, false);
  }
});

test("a highlight: the items do not know whose they are, the reel around them does", () => {
  const list = videos(fixture("highlight-page"));
  assert.equal(list.length, 3);
  for (const post of list) assert.equal(titleOf(post), `natgeo - ${post.code}`);
});

test("a Threads reply", () => {
  const list = videos(fixture("threads-reply"));
  const loud = by(list, "4057266306324181020");
  assert.equal(loud.name, "natgeo");
  assert.equal(loud.hasSound, true);
  assert.deepEqual([loud.files[0].width, loud.files[0].height], [720, 1280]);
  assert.equal(by(list, "4055633627890692907").hasSound, false);
});

test("an embed: the older GraphQL shape, which does not say whether there is sound", () => {
  const [post] = videos(fixture("embed-context"));
  assert.equal(post.id, "4059254164843177006");
  assert.equal(post.hasSound, null);
  assert.match(titleOf(post), /^natgeo - Reindeer are the only species of deer/);
  assert.equal(Math.round(post.duration), 19);
});

test("the site's own objects: hasAudio false may only mean that it does not know", () => {
  const post = readPost({ id: "42", code: "Cabc123", owner: { username: "someone" }, caption: "Hello", videoUrl: "https://x.test/a.mp4", videoDuration: 3, hasAudio: false }, null);
  assert.deepEqual({ ...post, files: post.files.length }, { id: "42", code: "Cabc123", name: "someone", caption: "Hello", duration: 3, hasSound: null, files: 1, manifest: null });
});

test("the Relay store of a reel's page, links followed", () => {
  const records = fixture("relay-reel");
  const source = { get: (id) => records[id], getRecordIDs: () => Object.keys(records) };
  const [{ media, around }, ...others] = inRelay(source, (m) => idOf(m) === "4058698625851894849");
  assert.equal(others.length, 0);
  assert.equal(around, null);
  const post = readPost(media, around);
  assert.equal(post.name, "433");
  assert.equal(post.files.length, 3);
  assert.equal(titleOf(post), "433 - THE COLDEST VIDEO YOU’LL SEE TODAY. 🥶");
});

test("the Relay store of a story: name from the reel that lists the item", () => {
  const records = {
    "XDTMediaDict:7": { __id: "XDTMediaDict:7", pk: "7", id: "7_99", code: "Cstory7", user: { __ref: "XDTUserDict:99" }, video_versions: { __refs: ["v0"] } },
    "XDTUserDict:99": { __id: "XDTUserDict:99", pk: "99", id: "99" }, // here without a username, as in the replies
    v0: { __id: "v0", type: 101, url: "https://x.test/7.mp4" },
    "XDTReelDict:99": { __id: "XDTReelDict:99", id: "99", user: { __ref: "XDTUserDict:full" }, items: { __refs: ["XDTMediaDict:6", "XDTMediaDict:7"] } },
    "XDTUserDict:full": { __id: "XDTUserDict:full", username: "someone" },
  };
  const [{ media, around }] = inRelay({ get: (id) => records[id], getRecordIDs: () => Object.keys(records) }, (m) => idOf(m) === "7");
  assert.equal(titleOf(readPost(media, around)), "someone - Cstory7");
});

test("the Redux store, which keeps people apart from their posts", () => {
  const state = { posts: { byId: new Map([["7", { id: "7", code: "Cpost77", ownerId: "99", owner: { id: "99" }, caption: "Hi there", videoUrl: "https://x.test/7.mp4" }]]) }, users: { users: new Map([["99", { id: "99", username: "someone" }]]) } };
  const [{ media, around }] = inRedux(state, (m) => idOf(m) === "7");
  assert.equal(titleOf(readPost(media, around)), "someone - Hi there");
});

test("ids in all their spellings", () => {
  assert.equal(idOf({ pk: "4058698625851894849" }), "4058698625851894849");
  assert.equal(idOf({ id: "4057266306324181020_63269174602" }), "4057266306324181020");
  assert.equal(idOf({ id: "POLARIS_4058354339428538290" }), "4058354339428538290");
  assert.equal(idOf({ id: "highlight:18194432452421322" }), null);
  assert.equal(idOf({}), null);
});

test("titles: only what a file name can hold", () => {
  const title = (caption, name = "someone") => titleOf({ name, caption, code: "Cabc123" });
  // The browser refuses names with invisible characters, the joiner in these emoji among them.
  assert.equal(title("no idea 🤷‍♀️ sorry"), "someone - no idea 🤷 sorry");
  assert.equal(title("on fire ❤️‍🔥"), "someone - on fire ❤️🔥");
  assert.equal(title("می\u200Cخواهم"), "someone - می خواهم");
  assert.equal(title("left\u200Eright\u2060 \u2066x\u2069 \u00ADy"), "someone - leftright x y");
  assert.equal(title("one\n.\n.\ntwo\u2028three\u0085four"), "someone - one . . two three four");
  assert.equal(title("the end...~ "), "someone - the end");
  assert.equal(title("𝗕𝗼𝗹𝗱 𝘪𝘵𝘢𝘭𝘪𝘤 𝟏𝟐𝟑"), "someone - Bold italic 123");
  for (const nothing of ["", null, undefined, "\u200B", " ... "]) assert.equal(title(nothing), "someone - Cabc123");
  assert.equal(titleOf({ id: "42" }), "Instagram - 42");
});

test("titles: cut at a word, never inside an emoji, and short enough for the worker", () => {
  const long = titleOf({ name: "a".repeat(30), caption: "word ".repeat(60) });
  assert.ok(long.length <= 113, String(long.length));
  assert.match(long, /word$/);
  const emoji = titleOf({ name: "x", caption: "👩🏽".repeat(60) });
  assert.equal(emoji, emoji.toWellFormed());
  assert.equal((emoji.length - 4) % "👩🏽".length, 0);
  assert.equal(titleOf({ name: "x", caption: "漢".repeat(200) }).length, 4 + 80);
});

test("manifests: the best H.264 picture with its AAC sound", () => {
  const manifest = readManifest(dig(fixture("reel-page"), "video_dash_manifest"));
  assert.equal(manifest.duration, 8.682812);
  assert.deepEqual([manifest.video.length, manifest.audio.length], [2, 1]);
  const { video, audio } = bestPair(manifest);
  assert.deepEqual([video.width, video.height, video.codec, audio.codec], [720, 1280, "avc1.64001f", "mp4a.40.5"]);
  assert.ok(!video.url.includes("&amp;"));
});

test("manifests: other codecs and dubbed sound only when there is nothing better", () => {
  const set = (kind, role, ...tracks) =>
    `<AdaptationSet contentType="${kind}">${role ? `<Role value="${role}"/>` : ""}${tracks.map(([codecs, height, bandwidth]) => `<Representation codecs="${codecs}" mimeType="${kind}/mp4" bandwidth="${bandwidth}" width="${(height * 9) / 16}" height="${height}"><BaseURL>https://x.test/${codecs}-${height}-${bandwidth}.mp4?a=1&amp;b=2</BaseURL></Representation>`).join("")}</AdaptationSet>`;
  const read = (...sets) => bestPair(readManifest(`<MPD mediaPresentationDuration="PT1M2.5S"><Period>${sets.join("")}</Period></MPD>`));
  const both = read(set("video", "", ["vp09.00.40.08", 1920, 900], ["avc1.64001f", 1280, 800], ["avc1.4d401e", 640, 300]), set("audio", "dub", ["mp4a.40.2", 0, 128]), set("audio", "main", ["mp4a.40.5", 0, 64]));
  assert.equal(both.video.url, "https://x.test/avc1.64001f-1280-800.mp4?a=1&b=2");
  assert.equal(both.audio.codec, "mp4a.40.5");
  assert.equal(read(set("video", "", ["vp09.00.40.08", 1920, 900], ["vp09.00.40.08", 1280, 500])).video.height, 1920);
  assert.equal(read(set("video", "", ["avc1.64001f", 1280, 800])).audio, null);
});

test("manifests: nothing from a protected one, a live one, or none", () => {
  const xml = dig(fixture("reel-page"), "video_dash_manifest");
  assert.equal(readManifest(xml.replace("<Representation", '<ContentProtection schemeIdUri="urn:x"/><Representation')), null);
  assert.equal(readManifest(xml.replace(/<BaseURL>[^<]*<\/BaseURL>/g, "")), null);
  for (const nothing of [null, undefined, "", "text", 3]) assert.equal(readManifest(nothing), null);
});
