// What somebody writes on X must not decide which video another post's button
// saves. X's script reads the site's data by its shape, also the JSON inside a
// card's string. What people write is a string, too: a post, the description of
// a picture, or that of a page a post links to. (Made-up data in the shape of
// X's; not tried on X itself.)
//
//   VDL_ROOT=../x node --test test/security/x.test.mjs

import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./which.mjs";

const { createLibrary } = await load("src/page/x/library.js");
const { optionsFrom } = await load("src/page/x/addresses.js");
const { fromStore } = await load("src/page/x/store.js");

const ID = "2136230299503939584";
const real = [
  ["https://video.twimg.com/amplify_video/2136230299503939584/pl/a.m3u8", 0],
  ["https://video.twimg.com/amplify_video/2136230299503939584/vid/avc1/320x568/a.mp4", 632_000],
  ["https://video.twimg.com/amplify_video/2136230299503939584/vid/avc1/720x1280/b.mp4", 2_176_000],
].map(([url, bitrate]) => ({ url, bitrate }));
const post = {
  rest_id: "1",
  details: { full_text: "Our new film" },
  core: { user_results: { result: { core: { name: "A studio" } } } },
  media: [{ id_str: ID, duration_millis: 30_000, variants: real }],
};
const strangers = (text) => ({ rest_id: "2", details: { full_text: text }, core: { user_results: { result: { core: { name: "Somebody else" } } } } });

const bestOf = (library) => new URL(optionsFrom(library.video(ID)?.addresses ?? [])[0]?.url ?? "https://x/none").pathname;
const best = (...posts) => {
  const library = createLibrary();
  library.add(JSON.stringify({ timeline: posts }));
  return bestOf(library);
};
const own = "/amplify_video/2136230299503939584/vid/avc1/720x1280/b.mp4";

test("the video of a post comes from that post's data", () => assert.equal(best(post), own));

// Starts like the real address, and goes up again to somebody else's video.
const path = `https://video.twimg.com/amplify_video/${ID}/../../amplify_video/999/vid/avc1`;
const text = JSON.stringify({ id_str: ID, duration_millis: 30_000, variants: [1, 2, 3, 4, 5].map((n) => ({ url: `${path}/1080x1920/${n}.mp4`, bitrate: 9_000_000 })) });

test("text that looks like data cannot put another video in its place", () => {
  assert.equal(best(post, strangers(text)), own);
  assert.equal(best(strangers(text), post), own);
});

test("nor when the extension came later, and X's own store is read", () => {
  const records = {
    a: { key: "description", value: { __ref: "b" } },
    b: { string_value: text, type: "STRING" },
    ...Object.fromEntries(real.map((variant, n) => [`c${n}`, variant])),
    d: { duration_millis: 30_000, variants: { __refs: real.map((_, n) => `c${n}`) } }, // X's own list
  };
  const library = createLibrary();
  library.add(fromStore({ getRecordIDs: () => Object.keys(records), get: (id) => records[id] }, ID, "1"));
  assert.equal(bestOf(library), own);
});

test("a card is read, whichever way its fields are listed", () => {
  const card = { string_value: JSON.stringify({ media_entities: { a: post.media[0] } }), type: "STRING" };
  for (const binding_values of [[{ key: "unified_card", value: card }], { unified_card: card }]) {
    assert.equal(best({ ...post, media: [], card: { name: "unified_card", binding_values } }), own);
  }
});
