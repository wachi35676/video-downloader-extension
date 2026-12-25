// Which stream belongs to which player (extension/match.js). A wrong
// answer is worse than none, so half of these expect none.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseManifest } from "../../extension/manifests.js";
import { agrees, clash, fetchedFiles, match } from "../../extension/match.js";

const NOW = 1_800_000_000_000;

/** A finished HLS playlist or master, as streamsFor() hands it over. */
const stream = (name, { duration = 60, sizes = [[1280, 720]], first = 0, ...more } = {}) => ({
  url: `https://cdn.example/${name}/master.m3u8`,
  type: "HLS",
  master: true,
  unknown: false,
  children: sizes.map((_, i) => ({ url: `https://cdn.example/${name}/v${i}.m3u8`, video: true })),
  sizes: sizes.map(([width, height]) => ({ width, height })),
  levels: sizes.map((s) => Math.min(...s)).sort((a, b) => b - a),
  duration,
  live: false,
  drm: false,
  slop: 0,
  pieces: [],
  first: NOW + first,
  time: NOW + first,
  named: false,
  elsewhere: false,
  ...more,
});

/** A player that began to load at `since` and had its length at `ready`. */
const player = ({ since = 0, ready = 500, ...more } = {}) => ({
  src: "blob:https://site.example/1",
  streamed: true,
  duration: 60,
  live: false,
  width: 1280,
  height: 720,
  since: NOW + since,
  ready: ready == null ? null : NOW + ready,
  buffered: [],
  requests: [],
  others: [],
  ...more,
});
const other = (o) => player(o);

const names = (found) => found.streams.map((s) => s.url.split("/")[3]);
const picks = (video, streams, ...expected) => assert.deepEqual(names(match(video, streams)), expected);
const unsure = (video, streams) => {
  const found = match(video, streams);
  assert.deepEqual([names(found), found.why], [[], "seenUnsure"]);
};
const nothing = (video, streams) => assert.deepEqual(names(match(video, streams)), []);

describe("one player", () => {
  test("its only stream", () => picks(player(), [stream("film")], "film"));
  test("asked for before the element was made", () => picks(player({ since: 5000, ready: 5400 }), [stream("film")], "film"));
  test("a stream of another length is not it", () => nothing(player(), [stream("trailer", { duration: 31 })]));
  test("the film among an advert and the next film", () =>
    picks(player({ duration: 634.6 }), [stream("advert", { duration: 15 }), stream("film", { duration: 634.57, first: 200 }), stream("next", { duration: 420, first: 300 })], "film"));
  test("a stream asked for after the player knew its film", () => nothing(player(), [stream("next", { first: 9000 })]));
  test("the player corrects its length at the end", () => picks(player({ duration: 12.0714, buffered: [[0, 12.0714]] }), [stream("film", { duration: 12 })], "film"));
  test("lengths rounded to whole seconds", () => picks(player({ duration: 611.3 }), [stream("film", { duration: 620, slop: 31 })], "film"));
  test("a manifest nobody could read, alone", () => picks(player(), [stream("film", { unknown: true, duration: null, sizes: [] })], "film"));
  test("a manifest nobody could read, next to one that fits", () =>
    picks(player(), [stream("odd", { unknown: true, duration: null, sizes: [] }), stream("film")], "film"));
});

describe("adverts", () => {
  test("clicked while the advert plays: the advert, not the film", () =>
    picks(player({ duration: 15, since: 0, ready: 300 }), [stream("advert", { duration: 15 }), stream("film", { duration: 600, first: 100 })], "advert"));
  test("the film was not seen loading: nothing, not the advert", () => nothing(player({ duration: 600 }), [stream("advert", { duration: 15 })]));
  test("the same element, advert first, then the film", () =>
    picks(player({ duration: 600, since: 20_000, ready: 20_400, others: [other({ duration: 15, since: 0, ready: 300 })] }), [stream("advert", { duration: 15 }), stream("film", { duration: 600, first: 100 })], "film"));
});

describe("several players in one frame", () => {
  test("different lengths", () => {
    const streams = [stream("a", { duration: 60 }), stream("b", { duration: 75, first: 10 })];
    picks(player({ duration: 60, others: [other({ duration: 75 })] }), streams, "a");
    picks(player({ duration: 75, others: [other({ duration: 60 })] }), streams, "b");
  });
  test("lengths half a second apart", () => {
    const streams = [stream("a", { duration: 60.02 }), stream("b", { duration: 60.52, first: 10 })];
    picks(player({ duration: 60, others: [other({ duration: 60.5 })] }), streams, "a");
    picks(player({ duration: 60.5, others: [other({ duration: 60 })] }), streams, "b");
  });
  test("the same length, another picture size", () => {
    const streams = [stream("wide"), stream("tall", { sizes: [[720, 1280]] })];
    picks(player({ others: [other({ width: 720, height: 1280 })] }), streams, "wide");
    picks(player({ width: 720, height: 1280, others: [other()] }), streams, "tall");
  });
  test("nothing tells them apart: no answer", () => unsure(player({ others: [other()] }), [stream("a"), stream("b", { first: 10 })]));
  test("started one after the other: by the clock", () => {
    const streams = [stream("a", { first: 0 }), stream("b", { first: 30_000 })];
    picks(player({ others: [other({ since: 30_000, ready: 30_500 })] }), streams, "a");
    picks(player({ since: 30_000, ready: 30_500, others: [other()] }), streams, "b");
  });
  test("one stream in two players", () => picks(player({ others: [other()] }), [stream("film")], "film"));
  test("only a neighbour's stream was seen, and it is nearly as long", () => {
    const clicked = player({ duration: 13.37, others: [other({ duration: 40 })] });
    unsure(clicked, [stream("next", { duration: 13.9 })]);
    picks(clicked, [stream("own", { duration: 13.4 })], "own");
    picks(player({ duration: 13.37 }), [stream("the only one there is", { duration: 13.9 })], "the only one there is");
  });
  test("its own stream was missed: not the neighbour's", () => {
    nothing(player({ duration: 60, others: [other({ duration: 61 })] }), [stream("b", { duration: 61 })]);
    nothing(player({ duration: 600, others: [other({ duration: 602.5 })] }), [stream("b", { duration: 602.52 })]);
  });
});

describe("evidence from the pieces that were loaded", () => {
  const playlist = (name, first) => {
    const m = parseManifest(`https://cdn.example/${name}/index.m3u8`, `#EXTM3U\n${Array.from({ length: 15 }, (_, i) => `#EXTINF:4.0,\ns${i}.ts\n`).join("")}#EXT-X-ENDLIST`);
    return { ...m, first: NOW + first, time: NOW + first, named: false, elsewhere: false };
  };
  const asked = (name, from, to) => Array.from({ length: to - from }, (_, i) => ({ url: `https://cdn.example/${name}/s${from + i}.ts`, first: NOW, last: NOW }));

  test("the seconds in the buffer are the seconds that were fetched", () => {
    const video = player({ buffered: [[0, 20]], requests: [...asked("a", 0, 5), ...asked("b", 0, 1)], others: [other()] });
    assert.equal(agrees(playlist("a", 0), video), 1);
    assert.ok(agrees(playlist("b", 0), video) < 0.25);
    picks(video, [playlist("a", 0), playlist("b", 5)], "a");
    picks({ ...video, buffered: [[0, 4]] }, [playlist("a", 0), playlist("b", 5)], "b");
  });
  test("a playlist that was only looked at loses", () => {
    const video = player({ buffered: [[0, 20]], requests: asked("film", 0, 5) });
    picks(video, [playlist("film", 0), playlist("next", 5)], "film");
  });
  test("both loaded the same amount: no answer", () => {
    const video = player({ buffered: [[0, 20]], requests: [...asked("a", 0, 5), ...asked("b", 0, 5)], others: [other({ buffered: [[0, 20]] })] });
    unsure(video, [playlist("a", 0), playlist("b", 5)]);
  });
});

describe("one player, one film after the other", () => {
  const [l1, l2] = [other({ since: 0, ready: 500 }), other({ since: 30_000, ready: 30_500 })];
  test("the next film of the same length", () => picks(player({ since: 30_000, ready: 30_500, others: [l1] }), [stream("first"), stream("second", { first: 30_100 })], "second"));
  test("back to the first one", () =>
    picks(player({ since: 60_000, ready: 60_500, others: [l1, l2] }), [stream("first", { time: NOW + 60_100 }), stream("second", { first: 30_100 })], "first"));
  test("the next film, loaded ahead of time", () =>
    picks(player({ since: 30_000, ready: 30_200, others: [l1] }), [stream("first"), stream("second", { first: 5000 }), stream("third", { first: 40_000 })], "second"));
});

describe("facts that contradict each other decide nothing", () => {
  const cut = (name, duration) => {
    const m = parseManifest(`https://cdn.example/${name}/index.m3u8`, `#EXTM3U\n${Array.from({ length: 15 }, (_, i) => `#EXTINF:${duration / 15},\ns${i}.ts\n`).join("")}#EXT-X-ENDLIST`);
    return { ...m, first: NOW, time: NOW, named: false, elsewhere: false };
  };
  const asked = (name, n) => Array.from({ length: n }, (_, i) => ({ url: `https://cdn.example/${name}/s${i}.ts`, first: NOW, last: NOW }));
  test("the pieces say one, the length the other", () =>
    unsure(player({ duration: 60, buffered: [[0, 20]], requests: asked("b", 5), others: [other()] }), [cut("a", 60), cut("b", 60.6)]));
  test("both say the same", () => picks(player({ duration: 60, buffered: [[0, 20]], requests: asked("a", 5), others: [other()] }), [cut("a", 60), cut("b", 60.6)], "a"));
});

describe("the same film under several addresses", () => {
  test("playlists of a master are not films of their own", () => {
    const master = stream("film");
    const variant = { ...stream("film"), url: master.children[0].url, master: false, children: [] };
    picks(player(), [variant, master], "film");
  });
  test("HLS and DASH of one film: no contradiction", () => {
    const hls = stream("8f3a91c2d4e5");
    const dash = { ...stream("8f3a91c2d4e5"), url: "https://cdn.example/8f3a91c2d4e5/manifest.mpd", type: "DASH", children: [] };
    assert.equal(match(player(), [hls, dash]).streams.length, 2);
  });
  test("another server's copy", () => {
    const copy = { ...stream("film"), url: "https://backup.example/media/film/master.m3u8" };
    assert.equal(match(player(), [stream("film", { children: [{ url: "https://x.example/one/720.m3u8", video: true }] }), { ...copy, children: [{ url: "https://x.example/one/720.m3u8", video: true }] }]).streams.length, 2);
  });
  test("two films with alike addresses stay two", () => unsure(player({ others: [other()] }), [stream("lesson-01"), stream("lesson-02")]));
  test("the only player there ever was, and two streams of its odd length", () => {
    assert.equal(match(player({ duration: 60.27 }), [stream("eu-cdn", { duration: 60.27 }), stream("us-cdn", { duration: 60.29 })]).streams.length, 2);
    // A round length is one that many clips have.
    unsure(player(), [stream("a"), stream("b")]);
    unsure(player({ duration: 60.6 }), [stream("a", { duration: 60 }), stream("b", { duration: 61.2 })]);
  });
});

describe("live", () => {
  const live = (name, more) => stream(name, { live: true, duration: 12, ...more });
  test("a live player takes the live stream", () => picks(player({ live: true, duration: null }), [stream("advert", { duration: 15 }), live("channel")], "channel"));
  test("a player that shows how much there has been so far, just as long as a film next to it", () =>
    picks(player({ duration: 60.02, growing: true, others: [other()] }), [live("channel"), stream("film")], "channel"));
  test("a film's player does not", () => nothing(player({ duration: null, live: true }), [stream("film")]));
  test("the channel before is not this one", () =>
    picks(player({ live: true, duration: null, since: 60_000, ready: 61_000, others: [other({ live: true, duration: null })] }), [live("before"), live("now", { first: 59_500 })], "now"));
  test("two channels side by side: no answer", () => unsure(player({ live: true, duration: null, others: [other({ live: true, duration: null })] }), [live("a"), live("b")]));
});

describe("requests from somewhere else", () => {
  test("count when the length fits", () => picks(player(), [stream("film", { elsewhere: true })], "film"));
  test("do not count without proof", () => {
    nothing(player(), [stream("film", { elsewhere: true, unknown: true, duration: null })]);
    nothing(player({ duration: null }), [stream("film", { elsewhere: true })]);
  });
  test("the frame's own come first", () => picks(player(), [stream("theirs", { elsewhere: true }), stream("own")], "own"));
});

describe("what the page's player says", () => {
  test("decides between equals", () => picks(player({ others: [other()] }), [stream("a"), stream("b", { named: true })], "b"));
  test("nobody could read the one it names: one that fits is better", () => picks(player(), [stream("named", { named: true, unknown: true, duration: null, sizes: [] }), stream("film")], "film"));
  test("… but it is better than another one nobody could read", () =>
    picks(player(), [stream("a", { unknown: true, duration: null, sizes: [] }), stream("b", { named: true, unknown: true, duration: null, sizes: [] })], "b"));
  test("is not believed against the length", () => picks(player(), [stream("a"), stream("b", { named: true, duration: 300 })], "a"));
});

test("clash() needs a reason", () => {
  assert.equal(clash(stream("a"), player()), null);
  assert.equal(clash(stream("a", { duration: 63 }), player()), "length");
  assert.equal(clash(stream("a", { duration: 4000 }), player({ duration: 3950 })), null); // 1.5 %
  assert.equal(clash(stream("a", { first: 2000 }), player()), "late");
  assert.equal(clash(stream("a", { first: 2000 }), player({ ready: null })), null);
});

describe("files a player fetched without a manifest", () => {
  const file = (name, { size = 4e6, first = 0, ranged = true } = {}) => ({ url: `https://cdn.example/${name}`, size, ranged, first: NOW + first, time: NOW + first });
  const files = (video, list) => fetchedFiles(video, list).files.map((f) => f.url.split("/").slice(3).join("/"));

  test("picture and sound of one film", () => assert.deepEqual(files(player(), [file("x/video.mp4"), file("x/audio.m4a", { size: 9e5 })]), ["x/video.mp4", "x/audio.m4a"]));
  test("numbered pieces are not files", () => {
    const pieces = Array.from({ length: 6 }, (_, i) => file(`x/seg-${i}.m4s`, { size: 4e5, ranged: false }));
    assert.deepEqual(fetchedFiles(player(), pieces), { files: [], why: "seenPieces" });
  });
  test("a file fetched after the film was known is another one", () => assert.deepEqual(files(player(), [file("x/video.mp4"), file("y/next.mp4", { first: 60_000 })]), ["x/video.mp4"]));
  test("… but not a better version of the same", () => assert.deepEqual(files(player(), [file("x/360.mp4"), file("x/1080.mp4", { first: 60_000 })]), ["x/360.mp4", "x/1080.mp4"]));
  test("two players with films of one length, loading at once: no answer", () =>
    assert.deepEqual(fetchedFiles(player({ others: [other()] }), [file("x/video.mp4"), file("y/video.mp4")]), { files: [], why: "seenUnsure" }));
  test("two players with films of one length, one after the other", () => {
    const list = [file("x/video.mp4", { first: 100 }), file("y/video.mp4", { first: 30_100 })];
    assert.deepEqual(files(player({ others: [other({ since: 30_000, ready: 30_500 })] }), list), ["x/video.mp4"]);
    assert.deepEqual(files(player({ since: 30_000, ready: 30_500, others: [other()] }), list), ["y/video.mp4"]);
  });
  test("far too small or too big to be it", () => assert.deepEqual(files(player({ duration: 600 }), [file("x/beep.mp3", { size: 40_000 }), file("x/film.mp4", { size: 5e7 })]), ["x/film.mp4"]));
});
