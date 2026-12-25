// From TikTok's JSON to a Source: which file, which address, what name.
// posts.json are real replies of December 2026, trimmed (names of private people swapped).
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { filesOf, titleOf, toSource } from "../../src/page/tiktok/source.js";

const posts = JSON.parse(fs.readFileSync(new URL("../fixtures/tiktok/posts.json", import.meta.url), "utf8"));
const host = (option) => new URL(option.url).hostname.split(".")[0];
const best = (name) => filesOf(posts[name].video)[0];

test("H.264 wins, then the size, then the bitrate", () => {
  assert.deepEqual(filesOf(posts.single.video).map((f) => [f.codec, f.width, f.bitrate]), [
    ["h264", 576, 2240963],
    ["h264", 576, 1376802],
    ["h264", 576, 992286],
    ["h265_hvc1", 720, 1175403],
    ["h265_hvc1", 576, 916841],
  ]);
  assert.equal(best("h264Last").codec, "h264"); // listed after two HEVC files
  assert.equal(best("twoH264").bitrate, 800245);
  assert.deepEqual([best("h264At720p").width, best("h264At720p").height], [960, 720]);
});

test("a post's only full-size H.264 file can be the player's own address", () => {
  const { codec, width, height } = best("onlyPlayAddrIs1080p");
  assert.deepEqual([codec, width, height], ["h264", 1920, 1080]);
  assert.ok(!posts.onlyPlayAddrIs1080p.video.bitrateInfo.some((b) => b.CodecType === "h264" && b.PlayAddr.Width === 1920));
});

test("never the picture-only files, never the watermarked one", () => {
  for (const [name, post] of Object.entries(posts)) {
    const dash = (post.video.bitrateInfo ?? []).filter((b) => b.Format === "dash").flatMap((b) => b.PlayAddr.UrlList);
    const marked = post.video.downloadAddr !== post.video.playAddr && post.video.downloadAddr;
    for (const { url } of toSource(post)?.options ?? []) {
      assert.ok(!dash.includes(url), `${name}: picture only`);
      assert.notEqual(url, marked, `${name}: watermark`);
    }
  }
});

test("only MP4s are whole files", () => {
  const as = (Format) => filesOf({ bitrateInfo: [{ ...posts.single.video.bitrateInfo[0], Format }] }).length;
  assert.deepEqual([undefined, "", "mp4", "MP4", "dash", "DASH", "hls"].map(as), [1, 1, 1, 1, 0, 0, 0]);
});

test("addresses that need no Referer come first, the others say which one", () => {
  const { options } = toSource(posts.feed);
  assert.deepEqual(options.slice(0, 3).map((o) => [host(o), o.referrer]), [
    ["v19-webapp-prime", undefined],
    ["v16-webapp-prime", "https://www.tiktok.com/"],
    ["www", "https://www.tiktok.com/"],
  ]);
  assert.ok(options.slice(0, 3).every((o) => o.kind === "file" && o.codec === "h264"));
  assert.ok(options.length <= 9);
  // Explore's addresses carry their own key and work as they are; its reply names the same one twice.
  assert.deepEqual(toSource(posts.h264Last).options.slice(0, 2).map((o) => [host(o), o.referrer]), [
    ["v16-webapp", undefined],
    ["www", "https://www.tiktok.com/"],
  ]);
});

test("http: addresses are asked for with https:, as TikTok's own player does", () => {
  const { options } = toSource(posts.feed);
  const plain = JSON.parse(JSON.stringify(posts.feed).replaceAll("https:", "http:"));
  assert.deepEqual(toSource(plain).options, options);
});

test("photos with music are no video", () => {
  assert.ok(posts.photo.imagePost);
  assert.equal(toSource(posts.photo), null);
  assert.equal(toSource({ id: "1", video: {} }), null);
});

test("the player's length is better than TikTok's whole seconds", () => {
  assert.equal(toSource(posts.single, 10.610113).duration, 10.610113);
  for (const unknown of [undefined, NaN, Infinity, 0]) assert.equal(toSource(posts.single, unknown).duration, 10);
  assert.equal(toSource(posts.single).id, "tiktok:6718335390845095173");
  // An advert's length is in milliseconds. Taken for seconds, it would make every file the wrong one.
  const advert = { ...posts.single, video: { ...posts.single.video, duration: 10_610 } };
  assert.deepEqual([toSource(advert).duration, toSource(advert, 10.61).duration], [undefined, 10.61]);
});

test("a reply without the newer fields still gives a file", () => {
  const { playAddr, width, height, codecType } = posts.feed.video;
  const [option] = toSource({ ...posts.feed, video: { playAddr, width, height, codecType } }).options;
  assert.deepEqual([option.url, option.width, option.referrer], [playAddr, 576, "https://www.tiktok.com/"]);
});

test("titles: who, then what they wrote", () => {
  const title = (name) => titleOf(posts[name]).replace(/\s+/g, " ").trim();
  assert.equal(title("single"), "scout2015 - Scramble up ur name & I’ll try to guess it😍❤️");
  assert.equal(title("onlyPlayAddrIs1080p"), "pml.n.official1 - باغاں وچوں میں تے توڑے تیرے لئی گلاب وے میں تے بس کہندا رہندا، آپ جناب وے");
  assert.equal(title("feed"), "feed_user_1 - only the music"); // the hashtag comes first
  assert.equal(title("urdu"), "explore_user_3 - ہسنا منا ہے @🤣funny boy🤣 @Some Body there @another name."); // "#accountunfrreez🙏😭😭" is one tag
  assert.equal(title("twoH264"), "feed_user_2 - l (is k sath ik symbol trending abdulazreem"); // hashtags inside the sentence
  assert.equal(title("noCaption"), "explore_user_2");
  assert.equal(title("onlyHashtags"), "explore_user_5 - #mypagename #foryoupage #fyp"); // better than nothing
  assert.match(title("h264At720p"), /^explore_user_4 - #HollywoodEdits #MovieClips /);
  assert.match(title("paragraphs"), /^explore_user_7 - Jinki awaaz sun kar .* unforgettable moment! ❤️🎶 Hashtags$/);
});

test("a caption without marks, a foreign mark, or nothing at all", () => {
  const title = (post) => titleOf(post)?.replace(/\s+/g, " ").trim();
  assert.equal(title({ author: "a", desc: "one #two three#four five" }), "a - one three five");
  assert.equal(title({ author: { uniqueId: "a" }, desc: "one two", textExtra: [{ start: 1, end: 3, hashtagName: "x" }] }), "a - one two");
  assert.equal(title({ author: "a", desc: "##ONE X two", textExtra: [{ start: 1, end: 5, hashtagName: "one" }] }), "a - X two");
  assert.equal(title({ author: "a", desc: "❤️ #love" }), "a - ❤️ #love");
  assert.equal(title({ desc: "only words" }), "only words");
  assert.equal(title({}), undefined);
});
