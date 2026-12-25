// X: which video is in an element, which files it has, what the file is called.
// The replies in test/fixtures/x are real ones (25 December 2026), cut down.

import assert from "node:assert/strict";
import fs from "node:fs";
import { afterEach, beforeEach, test } from "node:test";
import { keyOf, optionsFrom, pictureOf } from "../../src/page/x/addresses.js";
import { createLibrary } from "../../src/page/x/library.js";
import { sourceFor } from "../../src/page/x/source.js";
import { dayOf, titleFrom } from "../../src/page/x/title.js";

const fixture = (name) => fs.readFileSync(new URL(`../fixtures/x/${name}.json`, import.meta.url), "utf8");
const libraryOf = (...replies) => {
  const library = createLibrary();
  for (const reply of replies) library.add(reply);
  return library;
};
/** Every video entry of a fixture: the ground truth, read without our reader. */
const entities = (name) => {
  const found = [];
  JSON.parse(fixture(name), (_, value) => {
    if (value?.video_info) found.push(value);
    return value;
  });
  return found;
};
const poster = (entity) => entity.media_url_https.replace(/\.(\w+)$/, "?format=$1&name=medium"); // as X's page writes it

beforeEach(() => {
  globalThis.document = { querySelectorAll: () => [] };
  globalThis.location = { pathname: "/home" };
});
afterEach(() => {
  delete globalThis.document;
  delete globalThis.location;
});

/**
 * A <video> the way X's page holds it: made by X's player, not by React, inside
 * a <div> React drew. `player` is that component's props; `links` are those of
 * the post around it; `store` is the page's Relay store.
 */
function element({ poster = "", src = "", player = null, links = null, store = null } = {}) {
  const article = links && {
    querySelectorAll: () => links.map((href) => ({ closest: () => article, getAttribute: () => href })),
  };
  const box = { parentElement: null, parentNode: null };
  const root = {};
  const top = { stateNode: root, memoizedProps: null, return: null, sibling: null, alternate: null };
  const context = { stateNode: null, memoizedProps: { value: { environment: store && { getStore: () => ({ getSource: () => store }) } } }, return: top, sibling: null, alternate: null };
  const component = { stateNode: null, memoizedProps: player ?? {}, return: context, sibling: null, alternate: null };
  const drawn = { stateNode: box, memoizedProps: {}, return: component, sibling: null, alternate: null, child: null };
  Object.assign(top, { child: context });
  Object.assign(context, { child: component });
  Object.assign(component, { child: drawn });
  root.current = top;
  box.__reactFiber$x = drawn;
  return { poster, src, currentSrc: src, parentElement: box, parentNode: box, closest: () => article };
}

test("addresses name their video", () => {
  assert.equal(keyOf("https://video.twimg.com/amplify_video/2136230299503939584/vid/avc1/864x1080/Yu5i.mp4?tag=29"), "2136230299503939584");
  assert.equal(keyOf("https://video.twimg.com/ext_tw_video/1577719236209922048/pu/vid/1280x720/a.mp4?tag=12"), "1577719236209922048");
  assert.equal(keyOf("https://pbs.twimg.com/amplify_video_thumb/2136230299503939584/img/VdbW?format=webp&name=medium"), "2136230299503939584");
  assert.equal(keyOf("https://pbs.twimg.com/ext_tw_video_thumb/1577719236209922048/pu/img/a.jpg"), "1577719236209922048");
  assert.equal(keyOf("https://video.twimg.com/dm_video/1577719236209922048/vid/avc1/1280x720/a.mp4?tag=1"), "1577719236209922048");
  assert.equal(keyOf("https://video.twimg.com/tweet_video/F4n3_ab-c.mp4"), "gif/F4n3_ab-c");
  assert.equal(keyOf("https://pbs.twimg.com/tweet_video_thumb/F4n3_ab-c?format=jpg&name=small"), "gif/F4n3_ab-c");
  assert.equal(keyOf("https://fred-x.global.ssl.fastly.net/amplify_video/2136230299503939584/vid/avc1/864x1080/Yu5i.mp4"), "2136230299503939584"); // X's second server, December 2026
  for (const other of ["https://pbs.twimg.com/media/HaRTa62WAAAFQ-D.jpg", "blob:https://x.com/1", "http://video.twimg.com/amplify_video/1/", "https://x.com/?https://video.twimg.com/amplify_video/1/", "", undefined, null]) assert.equal(keyOf(other), null);
  // It is the video the browser would get, whatever the address starts with.
  for (const up of ["../2", "%2E%2e/2", "..\\2", ".\t./2"]) assert.equal(keyOf(`https://video.twimg.com/amplify_video/1/${up}/vid/a.mp4`), "2");
  assert.equal(pictureOf("https://pbs.twimg.com/media/HaRTa62WAAAFQ-D?format=jpg&name=medium"), pictureOf("https://pbs.twimg.com/media/HaRTa62WAAAFQ-D.jpg"));
});

test("the biggest H.264 file first, then smaller ones, other codecs, and the stream last", () => {
  const url = (rest) => `https://video.twimg.com/amplify_video/1/${rest}`;
  const options = optionsFrom([
    { url: url("pl/a.m3u8?tag=29") },
    { url: url("vid/avc1/720x900/b.mp4?tag=29"), bitrate: 2176000 },
    { url: url("vid/hevc/1080x1350/c.mp4?tag=29"), bitrate: 9000000 },
    { url: url("vid/avc1/864x1080/d.mp4?tag=29"), bitrate: 10368000 },
    { url: url("vid/1280x540/old.mp4?tag=12"), bitrate: 2176000 },
    { url: url("vid/avc1/864x1080/d.mp4?tag=29") },
  ]);
  assert.deepEqual(options.map((o) => [o.kind, o.codec, o.width]), [["file", "avc1", 864], ["file", "avc1", 1280], ["file", "avc1", 720], ["file", "hevc", 1080], ["stream", undefined, undefined]]);
  // A file without sound is the whole video, so the worker need not go on to the others. The stream has its sound apart.
  assert.deepEqual(options.map((o) => !!o.silent), [true, true, true, true, false]);
});

test("a feed: every video gets its own files, whatever else the page has loaded", () => {
  const library = libraryOf(fixture("several-videos"), fixture("timeline"), fixture("card"), fixture("photo-and-video"));
  const all = ["several-videos", "timeline", "photo-and-video"].flatMap(entities);
  assert.equal(all.length, 10);
  for (const entity of all) {
    const source = sourceFor(element({ poster: poster(entity) }), library);
    const best = entity.video_info.variants.filter((v) => v.bitrate).sort((a, b) => b.bitrate - a.bitrate)[0];
    assert.equal(source.id, `x:${entity.id_str}`);
    assert.equal(source.options[0].url, best.url);
    assert.equal(source.options[0].kind, "file");
    assert.equal(source.options.at(-1).kind, "stream");
    assert.equal(source.duration, entity.video_info.duration_millis / 1000);
    assert.equal(source.silent, undefined);
  }
});

test("names: the account, then the text without links; a quoted video is its own author's", () => {
  const library = libraryOf(fixture("timeline"), fixture("card"), fixture("several-videos"), fixture("photo-and-video"));
  const titles = Object.fromEntries(["timeline", "several-videos", "photo-and-video"].flatMap(entities).map((e) => [e.id_str, sourceFor(element({ poster: poster(e) }), library).title]));
  assert.equal(titles["2136231875115118592"], "NBA - Snoop Dogg’s “Holiday Wish” Christmas freestyle from 2008 😊 Watch NBA on Christmas Day action");
  assert.equal(titles["2135923818585624576"], "SportsCenter - We get to witness another King James game on Christmas Day 🥹🎄");
  assert.equal(titles["2135778443207835648"], "SpaceX - Starship 43 landing burn and catch on Flight 16");
  assert.match(titles["2136085520694292481"], /^Gunther Eagleman™ - BOOM! Teslas are out here/);
  assert.equal(titles["1577719236209922048"], "Ultima - Test");
  for (const title of Object.values(titles)) assert.ok(title.length <= 100, title);
});

test("a card's video is found inside the card's own JSON", () => {
  const source = sourceFor(element({ poster: "https://pbs.twimg.com/amplify_video_thumb/1349774757969989634/img/b7B-_gc0mOUD6swn.jpg" }), libraryOf(fixture("card")));
  assert.equal(source.options[0].url, "https://video.twimg.com/amplify_video/1349774757969989634/vid/1280x720/AV7bMKd5YgI9is_d.mp4?tag=14");
  assert.equal(source.duration, 324.484);
  assert.equal(source.title, "Brooklyn Nets - WATCH - Sean Marks' full media session after our acquisition of 8-time NBA All-Star");
});

test("what people write is not data, even when it looks like it", () => {
  const [entity] = entities("timeline");
  const real = sourceFor(element({ poster: poster(entity) }), libraryOf(fixture("timeline")));
  // Somebody's text that names bigger files, and more of them, for this very video.
  const variants = Array.from({ length: 9 }, (_, n) => ({ url: `https://video.twimg.com/amplify_video/${entity.id_str}/vid/avc1/4000x4000/${n}.mp4`, bitrate: 9e7 }));
  const text = JSON.stringify({ rest_id: "2", full_text: "Not mine", id_str: entity.id_str, media_url_https: entity.media_url_https, variants });
  const link = { type: "LINK", data: { url: variants[0].url } }; // as in an article
  const theirs = JSON.stringify({ rest_id: "1", details: { full_text: text }, media: [{ ext_alt_text: text }], card: { binding_values: [{ key: "description", value: { string_value: text } }] }, article: { content_state: { entityMap: [link] } } });
  for (const library of [libraryOf(fixture("timeline"), theirs), libraryOf(theirs, fixture("timeline"))]) {
    assert.deepEqual(sourceFor(element({ poster: poster(entity) }), library), real);
  }
  // The same in X's store, for an extension that came later.
  const store = storeOf(JSON.stringify([JSON.parse(fixture("timeline")), JSON.parse(theirs)]));
  const post = "2136258123958796676";
  const late = (from) => sourceFor(element({ poster: poster(entity), player: player(entity, post), store: from }), createLibrary());
  assert.deepEqual(late(store), late(storeOf(fixture("timeline"))));
});

test("X's paths say what is what, its servers' names do not", () => {
  const names = ["timeline", "several-videos", "photo-and-video"];
  for (const [server, other] of [["video.twimg.com", "fred-x.global.ssl.fastly.net"], [/(video|pbs)\.twimg\.com/g, "next-month.example"]]) {
    const moved = (text) => text.replaceAll(server, other);
    const [then, now] = [(text) => text, moved].map((change) => libraryOf(...[...names, "card"].map(fixture).map(change)));
    const expected = (source) => JSON.parse(moved(JSON.stringify(source)));
    for (const name of names) {
      for (const entity of entities(name)) {
        const before = sourceFor(element({ poster: poster(entity) }), then);
        assert.deepEqual(sourceFor(element({ poster: moved(poster(entity)) }), now), expected(before));
        // The same for an extension that came later: from X's player and store.
        const late = (change) => sourceFor(element({ poster: change(poster(entity)), player: JSON.parse(change(JSON.stringify(player(entity, "1")))), store: storeOf(change(fixture(name))) }), createLibrary());
        assert.equal(late(moved).options.length, before.options.length);
        assert.deepEqual(late(moved), expected(late((text) => text)));
      }
    }
    const card = "https://pbs.twimg.com/amplify_video_thumb/1349774757969989634/img/b7B-_gc0mOUD6swn.jpg";
    assert.deepEqual(sourceFor(element({ poster: moved(card) }), now), expected(sourceFor(element({ poster: card }), then)));
  }
});

test("should even the paths change, the number of X's entry still says which video it is", () => {
  const entry = { id_str: "77", video_info: { variants: [{ url: "https://video.twimg.com/v9/small.mp4", bitrate: 1 }, { url: "https://video.twimg.com/v9/big.mp4", bitrate: 2 }, { url: "javascript:1" }] } };
  const source = sourceFor(element({ poster: "https://pbs.twimg.com/amplify_video_thumb/77/img/a.jpg" }), libraryOf(JSON.stringify(entry)));
  assert.deepEqual([source.id, ...source.options.map((o) => o.url)], ["x:77", "https://video.twimg.com/v9/big.mp4", "https://video.twimg.com/v9/small.mp4"]);
});

const player = (entity, post, more = {}) => ({
  content: { contentId: entity.id_str, contentType: "video", tweetId: post, durationMs: entity.video_info.duration_millis, displayMetadata: { artist: "Someone", title: "Something" } },
  poster: poster(entity),
  src: entity.video_info.variants.find((v) => !v.bitrate).url,
  progressiveSrc: entity.video_info.variants.at(-1).url,
  ...more,
});

test("without any reply seen, the player itself is enough", () => {
  const [entity] = entities("timeline");
  const source = sourceFor(element({ poster: poster(entity), player: player(entity, "2136273221947367699") }), createLibrary());
  assert.deepEqual(source.options.map((o) => o.kind), ["file", "stream"]);
  assert.equal(source.options[0].url, entity.video_info.variants.at(-1).url);
  assert.equal(source.title, "Someone - Something");
  assert.equal(source.duration, 23.209);
});

test("a player that names another video than the element shows is not believed", () => {
  const [one, two] = entities("timeline");
  const element1 = () => element({ poster: poster(one), player: player(two, "1") });
  assert.equal(sourceFor(element1(), createLibrary()), null);
  // The replies know the one that is shown: that one, and nothing of the other.
  const source = sourceFor(element1(), libraryOf(fixture("timeline")));
  assert.equal(source.id, `x:${one.id_str}`);
  assert.ok(source.options.every((o) => o.url.includes(one.id_str)));
});

test("a still picture with another video's number: the player's own file counts", () => {
  const [one, two] = entities("timeline");
  const props = { ...player(two, "1"), poster: poster(one) }; // plays two, shows the picture of one
  const source = sourceFor(element({ poster: poster(one), player: props }), libraryOf(fixture("timeline")));
  assert.equal(source.id, `x:${two.id_str}`);
  assert.ok(source.options.every((o) => o.url.includes(two.id_str)));
});

test("a still picture of the author's own: the player with that same picture, or the replies", () => {
  const entity = entities("timeline").find((e) => e.media_url_https.includes("/media/"));
  const other = entities("timeline")[0];
  const shown = poster(entity);
  assert.equal(sourceFor(element({ poster: shown, player: player(entity, "2136114677750903189") }), createLibrary()).id, `x:${entity.id_str}`);
  assert.equal(sourceFor(element({ poster: shown }), libraryOf(fixture("timeline"))).id, `x:${entity.id_str}`);
  assert.equal(sourceFor(element({ poster: shown, player: player(other, "1") }), createLibrary()), null);
  assert.equal(sourceFor(element({ poster: shown }), createLibrary()), null);
});

test("an ad before the video plays in the same element: the post's video is saved", () => {
  const entity = entities("timeline").find((e) => e.media_url_https.includes("/media/"));
  const ad = "https://video.twimg.com/amplify_video/5005/vid/avc1/1280x720/ad.mp4?tag=14";
  const adData = { preroll_id: "1", media_info: { duration_millis: 15000, variants: [{ bit_rate: 1, url: ad }] } };
  const props = player(entity, "2136114677750903189");
  for (const library of [libraryOf(fixture("timeline"), adData), libraryOf(adData), createLibrary()]) {
    assert.equal(sourceFor(element({ poster: poster(entity), src: ad, player: props }), library).id, `x:${entity.id_str}`);
    assert.equal(sourceFor(element({ src: ad, player: props, links: ["/SportsCenter/status/2136114677750903189"] }), library).id, `x:${entity.id_str}`);
    assert.equal(sourceFor(element({ src: ad, player: props }), library), null); // nothing says whose element this is
  }
});

test("a video in two posts is named after the one on screen", () => {
  const variants = [{ bitrate: 1, url: "https://video.twimg.com/amplify_video/1101/vid/avc1/640x360/a.mp4" }];
  const entity = { id_str: "1101", media_url_https: "https://pbs.twimg.com/amplify_video_thumb/1101/img/a.jpg", video_info: { variants: [...variants, { url: "https://video.twimg.com/amplify_video/1101/pl/a.m3u8" }] } };
  const post = (id, name, full_text) => ({ rest_id: id, core: { user_results: { result: { core: { name } } } }, details: { full_text }, media_entities2: [entity] });
  const [maker, other] = [post("2101", "Maker", "I made this"), post("2102", "Reuploader", "look what I found")];
  const props = { ...player(entity, "2101"), content: { contentId: "1101", tweetId: "2101", displayMetadata: { artist: "Maker", title: "I made this" } } };
  assert.equal(sourceFor(element({ poster: entity.media_url_https, player: props }), libraryOf(other)).title, "Maker - I made this");
  assert.equal(sourceFor(element({ poster: entity.media_url_https, player: props }), libraryOf(other, maker)).title, "Maker - I made this");
  assert.equal(sourceFor(element({ poster: entity.media_url_https, links: ["/maker/status/2101"] }), libraryOf(other, maker)).title, "Maker - I made this");
});

test("two videos with the same still picture are not told apart by it", () => {
  const picture = "https://pbs.twimg.com/media/Same.jpg";
  const video = (id) => ({ id_str: id, media_url_https: picture, video_info: { variants: [{ bitrate: 1, url: `https://video.twimg.com/amplify_video/${id}/vid/avc1/1x1/a.mp4` }] } });
  assert.equal(sourceFor(element({ poster: picture }), libraryOf([video("11"), video("22")])), null);
});

test("a broadcast is a stream", () => {
  const src = "https://prod-fastly-p.video.pscp.tv/Transcoding/v1/hls/2YRr/non_transcode/pdxa/periscope-replays-public/master_dynamic_1.m3u8?type=replay";
  const props = {
    content: { contentId: "28_2130031312853422081", contentType: "broadcast", tweetId: "2135872561263280290", mediaAssetUrl: src, displayMetadata: { artist: "SpaceX", title: "Starlink Mission" } },
    poster: "https://pbs.twimg.com/media/HY9kMdcWMAAhmbs.jpg",
    src,
  };
  const source = sourceFor(element({ poster: props.poster, player: props }), libraryOf(fixture("timeline")));
  assert.deepEqual(source.options, [{ kind: "stream", url: src }]);
  assert.equal(source.id, "x:28_2130031312853422081");
  assert.equal(source.title, "SpaceX - Watch Falcon 9 launch 27 @Starlink satellites to orbit from California");
});

test("a GIF is one silent file", () => {
  const gif = {
    rest_id: "1700000000000000000",
    core: { user_results: { result: { core: { name: "Cat" } } } },
    details: { full_text: "https://t.co/abc", display_text_range: [0, 0] },
    media_entities2: [{ id_str: "1699999999999999999", type: "animated_gif", media_url_https: "https://pbs.twimg.com/tweet_video_thumb/F5abc.jpg", video_info: { variants: [{ bitrate: 0, content_type: "video/mp4", url: "https://video.twimg.com/tweet_video/F5abc.mp4" }] } }],
  };
  const file = "https://video.twimg.com/tweet_video/F5abc.mp4";
  const source = sourceFor(element({ src: file }), libraryOf(gif));
  assert.equal(source.silent, true);
  assert.equal(source.id, "x:1699999999999999999");
  assert.deepEqual(source.options.map((o) => o.url), [file]);
  assert.equal(source.title, "Cat - 2023-09-08");
});

test("a repost is named after the post that is shown", () => {
  const library = libraryOf(fixture("repost"));
  assert.equal(library.post("1695424220702888009"), null);
  assert.equal(library.post("1695035013702500677").name, "Benny Johnson");
});

test("X's app of before, messages and embedded posts: other places, same shapes", () => {
  const variants = (id) => [{ bitrate: 2176000, content_type: "video/mp4", url: `https://video.twimg.com/ext_tw_video/${id}/pu/vid/avc1/720x1280/a.mp4?tag=14` }];
  const thumb = (id) => `https://pbs.twimg.com/ext_tw_video_thumb/${id}/pu/img/a.jpg`;
  const library = libraryOf(
    {
      data: { home: { home_timeline_urt: { instructions: [{ entries: [{ content: { itemContent: { tweet_results: { result: { __typename: "TweetWithVisibilityResults", tweet: {
        rest_id: "1800000000000000001",
        core: { user_results: { result: { legacy: { name: "Old App", screen_name: "old" } } } },
        legacy: { id_str: "1800000000000000001", full_text: "@you hi &amp; bye https://t.co/x", display_text_range: [5, 17], extended_entities: { media: [{ id_str: "101", media_url_https: thumb(101), video_info: { duration_millis: 5000, variants: variants(101) } }] } },
      } } } } } }] }] } } },
    },
    { conversation_timeline: { entries: [{ message: { message_data: { id: "5", text: "look", attachment: { video: { id_str: "202", media_url_https: thumb(202), video_info: { variants: variants(202) } } } } } }] } },
    {
      __typename: "Tweet", id_str: "1800000000000000003", text: "an embedded one https://t.co/y", display_text_range: [0, 15], user: { name: "Embedded", screen_name: "emb" },
      mediaDetails: [{ media_url_https: thumb(303), type: "video", video_info: { duration_millis: 7000, variants: variants(303) } }],
      video: { durationMs: 7000, poster: thumb(303), variants: [{ type: "video/mp4", src: variants(303)[0].url }] },
    }
  );
  const from = (id) => sourceFor(element({ poster: thumb(id) }), library);
  assert.equal(from(101).title, "Old App - hi & bye");
  assert.equal(from(101).duration, 5);
  assert.equal(from(202).options[0].url, variants(202)[0].url);
  assert.equal(from(303).title, "Embedded - an embedded one");
  assert.equal(from(303).options.length, 1);
});

test("a repost in X's app of before has the video twice; the name is still the author's", () => {
  const media = [{ id_str: "404", media_url_https: "https://pbs.twimg.com/amplify_video_thumb/404/img/a.jpg", video_info: { duration_millis: 9000, variants: [{ bitrate: 1, url: "https://video.twimg.com/amplify_video/404/vid/avc1/640x360/a.mp4" }] } }];
  const post = (id, name, full_text, more) => ({ __typename: "Tweet", rest_id: id, core: { user_results: { result: { legacy: { name } } } }, legacy: { id_str: id, full_text, extended_entities: { media }, ...more } });
  const inner = post("1800000000000000010", "The Author", "the real text");
  const library = libraryOf({ entries: [post("1800000000000000020", "A Fan", "RT @author: the real te…", { retweeted_status_result: { result: inner } })] });
  assert.equal(sourceFor(element({ poster: media[0].media_url_https }), library).title, "The Author - the real text");
});

// The same post, as X's page keeps it: small records that point at each other.
function storeOf(json) {
  const records = new Map();
  const put = (value) => {
    if (!value || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.some((v) => v && typeof v === "object") ? { __refs: value.map((v) => put(v).__ref) } : value;
    const id = `client:${records.size}`;
    records.set(id, {});
    Object.assign(records.get(id), { __id: id }, Object.fromEntries(Object.entries(value).map(([k, v]) => [k, put(v)])));
    return { __ref: id };
  };
  put(JSON.parse(json));
  // Relay also keeps what it computed for a post as records, with the whole
  // query of the page inside: written out that would be a million objects.
  const huge = new Proxy({}, { ownKeys: () => assert.fail("nobody may walk through this") });
  for (const record of [...records.values()].filter((r) => r.rest_id)) {
    records.set(`${record.__id}:permalink`, { __id: `${record.__id}:permalink`, __typename: "__RELAY_RESOLVER__", __resolverSnapshot: huge, __resolverValue: "https://x.com/a/status/1" });
    record.permalink = { __ref: `${record.__id}:permalink` };
    record.odd = huge;
  }
  records.set("client:deleted", null);
  return { getRecordIDs: () => [...records.keys()], get: (id) => records.get(id) };
}

test("the extension came later than the page: X's store has all of it", () => {
  const [entity] = entities("several-videos");
  const props = player(entity, "1577719286659006464", { progressiveSrc: undefined });
  const source = sourceFor(element({ poster: poster(entity), player: props, store: storeOf(fixture("several-videos")) }), createLibrary());
  assert.deepEqual(source.options.map((o) => o.width ?? o.kind), [1280, 640, 480, "stream"]);
  assert.equal(source.title, "Ultima - Test");
});

test("the extension came later than a card", () => {
  const src = "https://video.twimg.com/amplify_video/1349774757969989634/pl/DAbSHzR7NifE-l3O.m3u8?tag=14";
  const props = { content: { contentId: "1349774757969989634", contentType: "video", tweetId: "1349794411333394432" }, poster: "https://pbs.twimg.com/amplify_video_thumb/1349774757969989634/img/b7B-_gc0mOUD6swn.jpg", src };
  const source = sourceFor(element({ poster: props.poster, player: props, store: storeOf(fixture("card")) }), createLibrary());
  assert.equal(source.options[0].url, "https://video.twimg.com/amplify_video/1349774757969989634/vid/1280x720/AV7bMKd5YgI9is_d.mp4?tag=14");
  assert.match(source.title, /^Brooklyn Nets - WATCH/);
});

test("the extension came later than a broadcast: only its name is in the store", () => {
  const src = "https://prod-fastly-p.video.pscp.tv/Transcoding/v1/hls/2YRr/master_dynamic_1.m3u8?type=replay";
  const props = { content: { contentId: "28_2130031312853422081", contentType: "broadcast", tweetId: "2135872561263280290" }, poster: "https://pbs.twimg.com/media/HY9kMdcWMAAhmbs.jpg", src };
  const source = sourceFor(element({ poster: props.poster, player: props, store: storeOf(fixture("timeline")) }), createLibrary());
  assert.deepEqual(source.options, [{ kind: "stream", url: src }]);
  assert.match(source.title, /^SpaceX - Watch Falcon 9/);
});

test("nothing certain, no answer", () => {
  const library = libraryOf(fixture("timeline"));
  assert.equal(sourceFor(element(), library), null);
  assert.equal(sourceFor(element({ src: "blob:https://x.com/1", links: ["/SpaceX/status/2135780179980992920"] }), library), null); // two videos in that post
  assert.equal(sourceFor(element({ poster: "https://pbs.twimg.com/amplify_video_thumb/999/img/a.jpg" }), library), null);
});

test("no still picture at all: the player counts when the post's own link agrees", () => {
  const [entity] = entities("timeline");
  const props = player(entity, "2136273221947367699");
  assert.equal(sourceFor(element({ player: props, links: ["/NBA/status/2136273221947367699"] }), createLibrary()).id, `x:${entity.id_str}`);
  assert.equal(sourceFor(element({ player: props, links: ["/NBA/status/1"] }), createLibrary()), null);
});

test("file names Edge accepts", () => {
  const title = (text, name = "Zoë") => titleFrom({ name, text, id: "2136273221947367699" });
  assert.equal(title("so 🤷\u200D♂️ what?"), "Zoë - so 🤷 what");
  assert.equal(title("family 👨\u200D👩\u200D👧 day"), "Zoë - family 👨👩👧 day");
  assert.equal(title("\u202Bمرحبا\u202C \u200Fيا\u200E"), "Zoë - مرحبا يا");
  assert.equal(title("Game: 10:30pm | LIVE \"now\" 50/50 <b>"), "Zoë - Game - 10.30pm - LIVE 'now' 50-50 b");
  assert.equal(title("one\r\n\ttwo\u0085\uFEFF three..."), "Zoë - one two three");
  assert.equal(title("ends in a tilde ~"), "Zoë - ends in a tilde");
  assert.equal(title("hi", "~.Name"), "Name - hi");
  assert.equal(title("https://t.co/abc"), "Zoë - 2026-12-25");
  assert.equal(title("これ→https://t.co/AbC最高の試合"), "Zoë - これ→ 最高の試合");
  assert.equal(title("hello", "Con.Artist"), "Con Artist - hello"); // CON, AUX, COM1… are devices for Windows, whatever comes after a dot
  assert.equal(title("hello", "com1.io"), "com1 io - hello");
  assert.equal(title("hello", "Console.log"), "Console.log - hello");
  assert.equal(title("", ""), "X - 2026-12-25");
  assert.equal(titleFrom({ name: "Jack", text: "", id: "20" }), "Jack - 20");
  assert.equal(titleFrom({}), "X");
});

test("a long name is cut between words, never inside an emoji", () => {
  const long = titleFrom({ name: "A", text: "word ".repeat(40) });
  assert.ok(long.length <= 100 && long.endsWith("word"));
  const emoji = titleFrom({ name: "A", text: "😀".repeat(80) });
  assert.ok(emoji.length <= 100 && !/\p{Cs}/u.test(emoji), emoji);
  const oneWord = titleFrom({ name: "A", text: "x".repeat(300) });
  assert.ok(oneWord.length <= 100 && oneWord.length > 50, oneWord);
});

test("a post's number says its day", () => {
  assert.equal(dayOf("2136258123958796676"), "2026-12-25");
  assert.equal(dayOf("20"), null);
  assert.equal(dayOf("gif/abc"), null);
});

test("data of any kind does no harm", () => {
  const library = createLibrary();
  for (const odd of [null, 1, "", "{", "not json", [], [null, [undefined]], { variants: [null, {}, { url: 5 }] }, { video_info: null }, { rest_id: 7, details: { full_text: 3 } }, { rest_id: "7", details: { full_text: "a", display_text_range: 5 } }]) library.add(odd);
  assert.equal(library.video("1"), null);
});

test("it does not grow for ever", () => {
  const library = createLibrary();
  const id = (i) => String(1000 + i);
  for (let i = 0; i < 6000; i++) library.add([{ rest_id: id(i), user: { name: "A" }, text: "b" }, { variants: [{ url: `https://video.twimg.com/amplify_video/${id(i)}/vid/avc1/1x1/a.mp4` }] }]);
  assert.equal(library.post(id(999)), null);
  assert.equal(library.video(id(999)), null);
  assert.ok(library.post(id(1000)) && library.video(id(1000)) && library.post(id(5999)) && library.video(id(5999)));
});
