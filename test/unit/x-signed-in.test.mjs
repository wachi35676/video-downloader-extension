// X for someone who is signed in. That is the app from before: data in `legacy`,
// a Redux store instead of Relay, and none of the player props that x.test.mjs
// has. The element gives its still picture, the article its links; no more.
//
// Not checked on the site, the tests run signed out. The shapes are those of
// real signed-in replies (twscrape's test data, December 2026) and of what
// others read from the page (Harvest, December 2026).

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createLibrary } from "../../src/page/x/library.js";
import { sourceFor } from "../../src/page/x/source.js";

afterEach(() => {
  delete globalThis.document;
  delete globalThis.location;
});

const file = (id, size, kind = "amplify_video") => `https://video.twimg.com/${kind}/${id}/vid/avc1/${size}/${size}.mp4?tag=21`;
const thumb = (id, kind = "amplify_video_thumb") => `https://pbs.twimg.com/${kind}/${id}/img/p.jpg`;
const video = (id, { picture = thumb(id), kind } = {}) => ({
  id_str: id,
  type: "video",
  media_url_https: picture,
  video_info: {
    duration_millis: 12_000,
    variants: [
      { content_type: "application/x-mpegURL", url: `https://video.twimg.com/amplify_video/${id}/pl/a.m3u8?tag=21` },
      { bitrate: 632_000, content_type: "video/mp4", url: file(id, "480x270", kind) },
      { bitrate: 10_368_000, content_type: "video/mp4", url: file(id, "1920x1080", kind) },
      { bitrate: 2_176_000, content_type: "video/mp4", url: file(id, "1280x720", kind) },
    ],
  },
});
const photo = (id) => ({ id_str: id, type: "photo", media_url_https: `https://pbs.twimg.com/media/${id}.jpg` });

/** A post as the signed-in app's replies have it. */
const post = (id, name, media = [], { quoted, card, legacy } = {}) => ({
  __typename: "Tweet",
  rest_id: id,
  core: { user_results: { result: { __typename: "User", rest_id: `9${id}`, core: { name, screen_name: name.toLowerCase() }, legacy: { description: "" } } } },
  ...(card && { card: { rest_id: "card://1", legacy: { name: "unified_card", binding_values: [{ key: "unified_card", value: { string_value: JSON.stringify(card), type: "STRING" } }] } } }),
  ...(quoted && { quoted_status_result: { result: quoted } }),
  legacy: { id_str: id, full_text: `${name} says https://t.co/abc`, display_text_range: [0, name.length + 5], entities: { media }, ...(media.length && { extended_entities: { media } }), ...legacy },
});
const repost = (id, name, inner) => post(id, name, inner.legacy.extended_entities.media, { legacy: { full_text: "RT @a: sa…", retweeted_status_result: { result: inner } } });
const limited = (tweet) => ({ __typename: "TweetWithVisibilityResults", tweet, limitedActionResults: {} });
const timeline = (...posts) => ({
  data: { home: { home_timeline_urt: { instructions: [{ type: "TimelineAddEntries", entries: posts.map((result) => ({ entryId: "tweet-1", content: { itemContent: { itemType: "TimelineTweet", tweet_results: { result } } } })) }] } } },
});

/** A <video> of the signed-in app. `store`: the state behind the page. */
function element({ poster = "", links = null, at = "/home", store = null }) {
  globalThis.location = { pathname: at };
  globalThis.document = { querySelectorAll: () => [] };
  const article = links && { querySelectorAll: () => links.map((href) => ({ closest: () => article, getAttribute: () => href })) };
  const src = "blob:https://x.com/1";
  const root = {};
  const top = { stateNode: root, memoizedProps: null, return: null };
  const provider = { stateNode: null, memoizedProps: { value: { store: store && { getState: () => store } } }, return: top };
  const box = { parentElement: null, parentNode: null };
  box.__reactFiber$x = { stateNode: box, memoizedProps: {}, return: provider };
  provider.child = box.__reactFiber$x;
  top.child = provider;
  root.current = top;
  return { poster, src, currentSrc: src, duration: 12, parentElement: box, parentNode: box, closest: () => article };
}

function check(source, id, title) {
  assert.equal(source?.id, `x:${id}`);
  assert.equal(source.title, title);
  assert.equal(source.duration, 12);
  assert.deepEqual(source.options.map((o) => o.width ?? o.kind), [1920, 1280, 480, "stream"]);
  assert.ok(source.options.every((o) => o.url.includes(`/${id}/`)));
}
const libraryOf = (reply) => {
  const library = createLibrary();
  library.add(JSON.stringify(reply));
  return library;
};
const ad = post("70", "Shop", [], { card: { type: "video_website", component_objects: { media_1: { type: "media", data: { id: "13_701" } } }, media_entities: { "13_701": video("701") } } });
const swipe = post("71", "Brand", [], { card: { type: "video_carousel_website", media_entities: { "13_711": video("711"), "13_712": video("712") } } });

const inner = post("20", "Maker", [video("201")]);
const places = {
  "home feed": [timeline(post("10", "Anna", [video("101")]), post("11", "Ben", [video("111")])), [["101", "Anna says"], ["111", "Ben says"]]],
  "a quote: video outside": [timeline(post("12", "Outer", [video("121")], { quoted: post("13", "Inner", [photo("131")]) })), [["121", "Outer says"]]],
  "a quote: video inside": [timeline(post("12", "Outer", [], { quoted: inner })), [["201", "Maker says"]]],
  "a quote: videos in both": [timeline(post("12", "Outer", [video("121")], { quoted: limited(inner) })), [["121", "Outer says"], ["201", "Maker says"]]],
  "a repost": [timeline(repost("30", "Fan", inner)), [["201", "Maker says"]]],
  "a repost of a quote": [timeline(repost("31", "Fan", post("12", "Outer", [video("121")], { quoted: inner }))), [["121", "Outer says"], ["201", "Maker says"]]],
  "several media": [timeline(post("40", "Many", [video("401"), photo("402"), video("403"), video("404")])), [["401", "Many says"], ["403", "Many says"], ["404", "Many says"]]],
  "a visibility notice": [timeline(limited(post("50", "Hidden", [video("501")]))), [["501", "Hidden says"]]],
  "a reply under a post": [
    { data: { threaded_conversation_with_injections_v2: { instructions: [{ entries: [{ content: { itemContent: { tweet_results: { result: post("60", "Asker", [video("601")]) } } } }, { content: { items: [{ item: { itemContent: { tweet_results: { result: post("61", "Replier", [video("611")]) } } } }] } }] }] } } },
    [["601", "Asker says"], ["611", "Replier says"]],
  ],
  "a profile's Media grid": [
    { data: { user: { result: { timeline: { timeline: { instructions: [{ type: "TimelineAddToModule", moduleItems: [post("62", "Grid", [video("621")]), post("63", "Grid", [video("631")])].map((result) => ({ item: { itemContent: { tweet_results: { result } } } })) }] } } } } } },
    [["621", "Grid says"], ["631", "Grid says"]],
  ],
  bookmarks: [{ data: { bookmark_timeline_v2: { timeline: { instructions: [{ entries: [{ content: { itemContent: { tweet_results: { result: inner } } } }] }] } } } }, [["201", "Maker says"]]],
  "a list": [{ data: { list: { tweets_timeline: { timeline: { instructions: [{ entries: [{ content: { itemContent: { tweet_results: { result: inner } } } }] }] } } } } }, [["201", "Maker says"]]],
  "promoted posts with a card": [timeline(ad, swipe), [["701", "Shop says"], ["711", "Brand says"], ["712", "Brand says"]]],
};
for (const [place, [reply, videos]] of Object.entries(places)) {
  test(`signed in, ${place}`, () => {
    for (const [id, title] of videos) check(sourceFor(element({ poster: thumb(id) }), libraryOf(reply)), id, title.replace(" says", " - ") + title);
  });
}

test("signed in, the viewers: no article, and the address may be behind the swipe", () => {
  const library = libraryOf(timeline(post("40", "Many", [video("401"), video("403")]), post("41", "Next", [video("411")])));
  check(sourceFor(element({ poster: thumb("403"), at: "/many/status/40/video/2" }), library), "403", "Many - Many says");
  check(sourceFor(element({ poster: thumb("411"), at: "/many/status/40/video/1" }), library), "411", "Next - Next says");
});

test("signed in, no still picture: nobody says which video, so no answer", () => {
  assert.equal(sourceFor(element({ links: ["/anna/status/10"] }), libraryOf(places["home feed"][0])), null);
});

test("signed in, messages: a video of its own, and a post that was sent", () => {
  const own = video("801", { picture: thumb("801", "dm_video_preview"), kind: "dm_video" });
  own.video_info.variants.shift();
  const sent = { id_str: "82", full_text: "Sent on https://t.co/a", display_text_range: [0, 7], user: { name: "Writer" }, extended_entities: { media: [video("821")] } };
  const library = libraryOf({ inbox_initial_state: { entries: [{ message: { message_data: { id: "1", text: "look", attachment: { video: own } } } }, { message: { message_data: { id: "2", text: "and", attachment: { tweet: { id: "82", status: sent } } } } }] } });
  const source = sourceFor(element({ poster: thumb("801", "dm_video_preview"), at: "/messages/1-2" }), library);
  assert.equal(source.options[0].url, file("801", "1920x1080", "dm_video"));
  assert.equal(source.title, "X - 801");
  check(sourceFor(element({ poster: thumb("821"), at: "/messages/1-2" }), library), "821", "Writer - Sent on");
});

// The store has every post flat, and only the numbers of its author and of the post it repeats.
const state = (...tweets) => ({
  entities: {
    tweets: { entities: Object.fromEntries(tweets.map(([user, tweet]) => [tweet.id_str, { ...tweet, user }])) },
    users: { entities: { 1: { id_str: "1", name: "Maker" }, 2: { id_str: "2", name: "Fan" } } },
  },
});
const flat = (id, media, more) => ({ id_str: id, full_text: `post ${id}`, extended_entities: { media }, ...more });

test("signed in, the extension came later than the page: the app's own store has the posts", () => {
  const chosen = "https://pbs.twimg.com/media/Chosen.jpg";
  const store = state(["1", flat("20", [video("201")])], ["2", flat("30", [video("201")], { retweeted_status: "20" })], ["1", flat("21", [video("211", { picture: chosen })])]);
  check(sourceFor(element({ poster: thumb("201"), store }), createLibrary()), "201", "Maker - post 20");
  check(sourceFor(element({ poster: chosen, store }), createLibrary()), "211", "Maker - post 21");
  assert.equal(sourceFor(element({ poster: thumb("999"), store }), createLibrary()), null);
  for (const odd of [{}, { entities: null }, { entities: { tweets: { entities: { 1: null } } } }]) assert.equal(sourceFor(element({ poster: thumb("201"), store: odd }), createLibrary()), null);
});
