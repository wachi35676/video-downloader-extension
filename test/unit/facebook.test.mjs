// Facebook's data -> what the button saves. The fixtures are cut from real
// pages; whatever needs a sign-in (feed, stories, groups) or a rare video
// (live, protected) is built here in the shape the site's own code reads.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fromEmbed, fromJson, fromPlayer, fromStore, fromTexts, jsonIn } from "../../src/page/facebook/records.js";
import { nameOf, secondsIn, sourceOf, startOf, tracksIn, usable } from "../../src/page/facebook/source.js";

const fixture = (name) => fs.readFileSync(path.join(import.meta.dirname, "../fixtures/facebook", name), "utf8");
const NOW = Date.parse("2026-12-25"); // the fixtures' addresses were good then
const fromPage = (name, id) => sourceOf({ id, ...fromTexts(jsonIn(fixture(name)), id) }, NOW);
const tag = (url) => JSON.parse(atob(new URL(url).searchParams.get("efg"))).vencode_tag;

/** An fbcdn address: `width` as in its note, good until `until`. */
const address = (name, { width, until = NOW + 86_400_000 } = {}) => {
  const efg = btoa(JSON.stringify({ vencode_tag: `xpv_progressive.FACEBOOK..C3.${width}.dash_h264-basic-gen2_720p` }));
  return `https://video.example.fbcdn.net/v/${name}.mp4?${width ? `efg=${encodeURIComponent(efg)}&` : ""}oe=${Math.floor(until / 1000).toString(16).toUpperCase()}`;
};
const track = (name, attributes, set = "", inside = "") =>
  `<AdaptationSet ${set}>${inside}<Representation id="${name}" bandwidth="1000" ${attributes}><BaseURL>${address(name).replace(/&/g, "&amp;")}</BaseURL><SegmentBase indexRange="1-2"/></Representation></AdaptationSet>`;
const picture = (name, codec, width, height) => track(name, `mimeType="video/mp4" codecs="${codec}" width="${width}" height="${height}"`);
const sound = (name, codec = "mp4a.40.5", set = "", inside = "") => track(name, `mimeType="audio/mp4" codecs="${codec}"`, set, inside);
const manifest = (...sets) => `<?xml version="1.0"?>\n<MPD mediaPresentationDuration="PT0H1M4.500S"><Period>${sets.join("")}</Period></MPD>`;
const nameIn = (url) => url.match(/\/v\/([^.]+)\./)[1];
const plan = (source) => source.options.map((o) => (o.kind === "media" ? o.candidates.map(nameIn).join("+") : nameIn(o.url)));

test("a reel's page: each id gives its own reel, none its neighbour's", () => {
  const expected = [
    ["1195289147628387", 9.57, 480, "Beast Camp Training - When your trying to help your partner out with an arrest and #FAAFO games"],
    ["1491046195556859", 15.67, 576, "Beast Camp Training - This dynamic movement engages quadriceps, glutes, hamstrings, and core muscles"],
    ["1686156792069453", 14.1, 576, "Beast Camp Training - Decline push-ups are a more advanced variation that offers significant"],
  ];
  const all = expected.map(([id, seconds, width, title]) => {
    const source = fromPage("reel-page.html", id);
    assert.equal(source.id, `facebook:${id}`);
    assert.equal(source.title, title);
    assert.ok(Math.abs(source.duration - seconds) < 0.01);
    assert.equal(source.options[0].kind, "file");
    assert.equal(source.options[0].width, width);
    return source.options[0].url;
  });
  assert.equal(new Set(all).size, 3);
  assert.equal(fromPage("reel-page.html", "1501763377546051"), null); // not on this page
});

test("a reel whose sound Facebook removed is called silent; the others are not", () => {
  assert.equal(fromPage("reel-page.html", "1195289147628387").silent, true);
  assert.equal(fromPage("reel-page.html", "1491046195556859").silent, undefined);
});

test("watch and a page's videos: the whole HD file, then its separate tracks, then SD", () => {
  const watch = fromPage("watch-page.html", "647537299265662");
  assert.equal(watch.title, "InfoPico - Padre enseña a su hijo a cómo bañar un recién nacido junto con su gato y se hace viral");
  assert.ok(Math.abs(watch.duration - 136.09) < 0.01);
  assert.deepEqual(watch.options.map((o) => [o.kind, o.width]), [["file", 720], ["media", 720], ["file", 224]]);
  assert.match(tag(watch.options[0].url), /C3\.720\./);

  const nasa = fromPage("page-videos.html", "1536636381659400");
  assert.equal(nasa.title, "NASA - National Aeronautics and Space Administration - NASA: Best of 2026");
  assert.deepEqual(nasa.options.map((o) => [o.kind, o.width]), [["file", 1280], ["media", 1280], ["file", 640]]);
});

test("the manifest's tracks", () => {
  const xml = manifest(picture("v", "avc1.64001f", 1280, 720), sound("a"));
  const [v, a] = tracksIn(xml);
  assert.deepEqual([v.type, v.codec, v.width, v.height, a.type, a.codec], ["video", "avc1.64001f", 1280, 720, "audio", "mp4a.40.5"]);
  assert.equal(v.url, address("v")); // "&amp;" undone
  assert.equal(secondsIn(xml), 64.5);
  assert.equal(secondsIn('<MPD mediaPresentationDuration="P0Y0M0DT1H2M3S">'), 3723);
  assert.equal(secondsIn('<MPD type="dynamic">'), null);
  assert.deepEqual(tracksIn(undefined), []);
  // Live manifests name segments, not files; protected ones cannot be used
  assert.deepEqual(tracksIn('<MPD><AdaptationSet><Representation id="1"><SegmentTemplate media="$Number$.m4s"/></Representation></AdaptationSet></MPD>'), []);
  assert.deepEqual(tracksIn(manifest(track("p", 'mimeType="video/mp4" codecs="avc1.64001f"', "", '<ContentProtection schemeIdUri="urn:mpeg:dash:mp4protection:2011"/>'))), []);
});

test("separate H.264 tracks go first only when they are larger than the whole file", () => {
  const facts = { id: "1", hd: address("hd", { width: 720 }), sd: address("sd", { width: 360 }) };
  const with_ = (...sets) => plan(sourceOf({ ...facts, xml: manifest(...sets, sound("a")) }, NOW));
  assert.deepEqual(with_(picture("same", "avc1.64001f", 720, 1280)), ["hd", "same+a", "sd"]);
  assert.deepEqual(with_(picture("small", "avc1.4d001e", 360, 640)), ["hd", "sd", "small+a"]);
  assert.deepEqual(with_(picture("same", "avc1.64001f", 720, 1280), picture("larger", "avc1.640028", 1080, 1920)), ["larger+a", "hd", "sd"]);
  // VP9 and AV1 do not play everywhere: never before a whole H.264 file
  assert.deepEqual(with_(picture("vp9", "vp09.00.40.08", 1080, 1920)), ["hd", "sd", "vp9+a"]);
  assert.deepEqual(with_(picture("vp9", "vp09.00.40.08", 1080, 1920), picture("h264", "avc1.64001f", 720, 1280)), ["hd", "h264+a", "sd"]);
});

test("without an HD file, the separate tracks go before the small one", () => {
  const xml = manifest(picture("v", "avc1.64001f", 1280, 720), sound("a"));
  assert.deepEqual(plan(sourceOf({ id: "1", sd: address("sd", { width: 640 }), xml }, NOW)), ["v+a", "sd"]);
  assert.deepEqual(plan(sourceOf({ id: "1", sd: address("sd"), xml }, NOW)), ["v+a", "sd"]);
  assert.deepEqual(plan(sourceOf({ id: "1", hd: address("hd"), xml }, NOW)), ["hd", "v+a"]);
  const small = manifest(picture("v", "avc1.4d001e", 640, 360), sound("a"));
  assert.deepEqual(plan(sourceOf({ id: "1", sd: address("sd"), xml: small }, NOW)), ["sd", "v+a"]);
});

test("the sound: AAC that plays everywhere, and the original instead of a dubbed one", () => {
  const chosen = (...sounds) => plan(sourceOf({ id: "1", xml: manifest(picture("v", "avc1.64001f", 1280, 720), ...sounds) }, NOW))[0];
  assert.equal(chosen(sound("usac", "mp4a.40.42"), sound("aac", "mp4a.40.2")), "v+aac");
  assert.equal(chosen(sound("opus", "opus")), "v+opus");
  const role = (value) => `<Role schemeIdUri="urn:mpeg:dash:role:2011" value="${value}"/>`;
  assert.equal(chosen(sound("dubbed", "mp4a.40.2", 'lang="es"', role("dub")), sound("original", "mp4a.40.5", 'lang="en"', role("main"))), "v+original");
});

test("addresses stop working after some days; then others are needed", () => {
  const old = { until: NOW - 1000 };
  assert.equal(usable(address("x"), NOW), true);
  assert.equal(usable(address("x", old), NOW), false);
  assert.equal(usable("https://video.example.fbcdn.net/v/no-date.mp4", NOW), true);
  assert.equal(usable("https://www.facebook.com/dash_mpd_debug.mpd?v=1&dummy=.mpd", NOW), false);
  assert.equal(usable("blob:https://www.facebook.com/1", NOW), false);
  assert.deepEqual(plan(sourceOf({ id: "1", hd: address("hd", old), sd: address("sd") }, NOW)), ["sd"]);
  assert.equal(sourceOf({ id: "1", hd: address("hd", old), sd: address("sd", old) }, NOW), null);
  assert.equal(sourceOf({ id: "1" }, NOW), null);
});

test("live: the stream, without a length", () => {
  const source = sourceOf({ id: "1", owner: "NASA", live: true, xml: '<MPD type="dynamic"/>', seconds: 0, sd: "https://video.example.fbcdn.net/live/1.m3u8", streams: ["https://video.example.fbcdn.net/live/1.mpd"] }, NOW);
  assert.deepEqual(source.options, [
    { kind: "stream", url: "https://video.example.fbcdn.net/live/1.mpd" },
    { kind: "stream", url: "https://video.example.fbcdn.net/live/1.m3u8" },
  ]);
  assert.equal(source.duration, undefined);
  assert.equal(source.silent, undefined);
});

test("protected videos are refused", () => {
  assert.throws(() => sourceOf({ id: "1", hd: address("hd"), locked: true }, NOW), /protected/);
  // `drm_info` alone says nothing: every video has one
  const drm = (uri, map = {}) => fromJson({ id: "7", drm_info: JSON.stringify({ widevine_cert: "…", graph_api_video_license_uri: uri, video_license_uri_map: map }) }, "7");
  assert.equal(drm(null)?.locked, undefined);
  assert.equal(drm("https://www.facebook.com/video/license").locked, true);
  assert.equal(drm(null, { widevine: "https://www.facebook.com/license" }).locked, true);
});

test("file names", () => {
  assert.equal(nameOf({ id: "7", owner: "NASA", title: "Liftoff of Artemis", text: "We are going" }), "NASA - Liftoff of Artemis");
  assert.equal(nameOf({ id: "7", owner: "NASA", text: "Liftoff\n\nof   Artemis" }), "NASA - Liftoff of Artemis");
  assert.equal(nameOf({ id: "7", owner: "NASA" }), "NASA - 7");
  assert.equal(nameOf({ id: "7", text: "Liftoff" }), "Liftoff");
  assert.equal(nameOf({ id: "7" }), "Facebook - 7");
  assert.equal(nameOf({}), "Facebook");
  assert.equal(startOf("one two three, four", 14), "one two three");
  assert.equal(startOf("発射".repeat(40), 10), "発射".repeat(5)); // no spaces to cut at
  assert.equal(startOf("🚀".repeat(12), 10), "🚀".repeat(10)); // not through the middle of one
  assert.ok(nameOf({ owner: "N".repeat(200), text: "word ".repeat(100) }).length <= 100);
});

test("a reel shared from Instagram has a username for a name", () => {
  const reel = { data: { creation_story: { message: null, short_form_video_context: { playback_video: { id: "7", playable_url: address("ig") }, video_owner: { __typename: "InstagramUserV2", username: "nasa" } } }, id: "7" } };
  assert.equal(sourceOf(fromJson(reel, "7"), NOW).title, "nasa");
  assert.equal(nameOf({ id: "7", ...fromJson(reel, "7") }), "nasa - 7");
});

test("a made-up title is not used", () => {
  const video = (more) => fromJson({ id: "7", owner: { name: "InfoPico" }, ...more }, "7");
  assert.equal(video({ savable_title: { text: "InfoPico's video" } }).title, undefined);
  assert.equal(video({ savable_title: { text: "Control Oftalmológico" } }).title, "Control Oftalmológico");
  assert.equal(video({ video_title: "Gol", savable_title: { text: "x" } }).title, "Gol");
  assert.equal(video({ __typename: "Video", name: "Open 14" }).title, "Open 14"); // all that a live stream has
  assert.equal(video({ __typename: "Video", name: "", savable_title: { text: "InfoPico's video" } }).title, undefined);
  assert.equal(video({ __typename: "VideoChannel", name: "Sport" }).title, undefined); // the name of something else
  assert.equal(video({ title_with_fallback: "Open 14" }).title, "Open 14");
  assert.equal(video({ title_with_fallback: "InfoPico was live" }).title, undefined);
});

// What the site's store holds: flat records, field names with arguments.
const store = (records) => ({ get: (id) => records[id], getRecordIDs: () => Object.keys(records) });
const VIDEO = {
  __typename: "Video",
  id: "77",
  "if_viewer_should_use_video_delivery_response(negate:true)": { __ref: "77" }, // itself
  "playlist(scrubbing_preference:\"MPEG_DASH\")": manifest(picture("v", "avc1.64001f", 1280, 720), sound("a")),
  "playable_url(scrubbing_preference:\"MPEG_DASH\")": "https://www.facebook.com/dash_mpd_debug.mpd?v=77&dummy=.mpd",
  playable_url: address("sd", { width: 640 }),
  "playable_url(quality:\"HD\")": address("hd", { width: 1280 }),
  playable_duration_in_ms: 64_500,
  is_live_streaming: false,
};

test("the site's store: a video that knows its post", () => {
  const facts = fromStore(
    store({
      77: { ...VIDEO, owner: { __ref: "5" }, creation_story: { __ref: "S" }, title: { __ref: "client:77:title" } },
      5: { name: "NASA" },
      S: { message: { __ref: "client:S:message" } },
      "client:S:message": { text: "We are going" },
      "client:77:title": { text: "Liftoff" },
    }),
    "77"
  );
  assert.deepEqual([facts.owner, facts.title, facts.text, facts.seconds], ["NASA", "Liftoff", "We are going", 64.5]);
  assert.deepEqual(plan(sourceOf({ id: "77", ...facts }, NOW)), ["hd", "v+a", "sd"]);
});

test("news feed and groups: a post that names its video, next to other posts", () => {
  const post = (story, video, who, text) => ({
    [story]: { __typename: "Story", actors: { __refs: [who] }, message: { __ref: `client:${story}:message` }, attachments: { __refs: [`client:${story}:attachments:0`] } },
    [`client:${story}:message`]: { text },
    [`client:${story}:attachments:0`]: { __typename: "StoryAttachment", media: { __ref: video } },
    [who]: { name: `Person ${who}` },
    [video]: { ...VIDEO, id: video, "playable_url(quality:\"HD\")": address(`hd${video}`, { width: 1280 }) },
  });
  const feed = store({ ...post("A", "71", "1", "first"), ...post("B", "72", "2", "second"), ...post("C", "73", "3", "third") });
  for (const [id, title] of [["71", "Person 1 - first"], ["72", "Person 2 - second"], ["73", "Person 3 - third"]]) {
    const source = sourceOf({ id, ...fromStore(feed, id) }, NOW);
    assert.equal(source.title, title);
    assert.equal(nameIn(source.options[0].url), `hd${id}`);
  }
  assert.equal(fromStore(feed, "74"), null);
});

test("the same feed as the site's replies have it: nested, the text in a section of its own", () => {
  const unit = (id, who, text) => ({
    node: { __typename: "Story", comet_sections: { content: { story: { actors: [{ name: who }], comet_sections: { message: { story: { message: { text } } } }, attachments: [{ styles: { attachment: { media: { __typename: "Video", id, videoDeliveryLegacyFields: { id, browser_native_hd_url: address(`hd${id}`) } } } } }] } } } },
  });
  const reply = { data: { viewer: { news_feed: { edges: [unit("71", "Ann", "first"), unit("72", "Bob", "second")] } } } };
  for (const [id, title] of [["71", "Ann - first"], ["72", "Bob - second"]]) {
    const source = sourceOf({ id, ...fromTexts([JSON.stringify(reply)], id) }, NOW);
    assert.equal(source.title, title);
    assert.deepEqual(plan(source), [`hd${id}`]);
  }
});

test("a video in a comment, one of several in a post, and a story: whose is it?", () => {
  const video = (id) => ({ __typename: "Video", id, playable_url: address(`v${id}`) });
  const records = store({
    P: { actors: { __refs: ["1"] }, message: { __ref: "client:P:message" } },
    "client:P:message": { text: "the post" },
    "client:P:attachments:0": { all_subattachments: { __ref: "client:P:attachments:0:all_subattachments" } },
    "client:P:attachments:0:all_subattachments:nodes:1": { media: { __ref: "81" } },
    C: { author: { __ref: "2" }, body: { __ref: "client:C:body" } },
    "client:C:body": { text: "the comment" },
    "client:C:attachments:0:styles:attachment": { media: { __ref: "82" } },
    1: { name: "Ann" },
    2: { name: "Bob" },
    81: video("81"),
    82: video("82"),
  });
  assert.equal(nameOf(fromStore(records, "81")), "Ann - the post");
  assert.equal(nameOf(fromStore(records, "82")), "Bob - the comment");

  const nested = {
    node: {
      actors: [{ name: "Ann" }],
      message: { text: "the post" },
      feedback: { comments: [{ author: { name: "Bob" }, body: { text: "the comment" }, attachments: [{ media: video("82") }] }] },
    },
    bucket: { story_bucket_owner: { name: "Cid" }, unified_stories: { edges: [{ node: { attachments: [{ media: video("83") }] } }] } },
  };
  assert.equal(nameOf(fromJson(nested, "82")), "Bob - the comment");
  assert.equal(nameOf({ id: "83", ...fromJson(nested, "83") }), "Cid - 83");
});

const DELIVERY = {
  progressive_urls: [
    { progressive_url: address("sd", { width: 640 }), failure_reason: null, metadata: { quality: "SD" } },
    { progressive_url: address("hd", { width: 1280 }), failure_reason: null, metadata: { quality: "HD" } },
  ],
  dash_manifests: [{ manifest_xml: VIDEO["playlist(scrubbing_preference:\"MPEG_DASH\")"], failure_reason: null }],
  dash_manifest_urls: [{ manifest_url: "https://www.facebook.com/dash_mpd_debug.mpd?v=77&dummy=.mpd" }],
  hls_playlist_urls: [],
};

test("the newer way to give addresses, in the page and in the store", () => {
  const page = { data: { node: { id: "77", videoDeliveryLegacyFields: null, videoDeliveryResponseFragment: { videoDeliveryResponseResult: DELIVERY } } } };
  assert.deepEqual(plan(sourceOf(fromJson(page, "77"), NOW)), ["hd", "v+a", "sd"]);

  const refs = (list) => ({ __refs: list });
  const facts = fromStore(
    store({
      77: { id: "77", "if_viewer_should_use_video_delivery_response": { __ref: "77" }, 'video_delivery_response(video_delivery_request:{"x":[{}]})': { __ref: "R" } },
      R: { progressive_urls: refs(["R0", "R1"]), dash_manifests: refs(["R2"]), dash_manifest_urls: refs([]), hls_playlist_urls: refs([]) },
      R0: { ...DELIVERY.progressive_urls[0], metadata: { __ref: "M0" } },
      R1: { ...DELIVERY.progressive_urls[1], metadata: { __ref: "M1" } },
      R2: DELIVERY.dash_manifests[0],
      M0: { quality: "SD" },
      M1: { quality: "HD" },
    }),
    "77"
  );
  assert.deepEqual(plan(sourceOf(facts, NOW)), ["hd", "v+a", "sd"]);
});

test("the player's own props: a post, a story, a video message, a live stream", () => {
  const player = (coreVideoPlayerMetaData, ...data) => fromPlayer({ coreVideoPlayerMetaData, implementations: data.map((d) => ({ typename: "VideoPlayer…Implementation", data: d })) });
  const dash = { manifest: manifest(picture("v", "avc1.64001f", 1280, 720), sound("a")), manifestUrl: null };
  const post = player({ videoFBID: "77", isLiveStreaming: false, graphQLVideoDRMInfo: null }, dash, dash, { hdSrc: address("hd"), sdSrc: address("sd"), mediaStream: null });
  assert.equal(post.id, "77");
  assert.deepEqual(plan(sourceOf(post, NOW)), ["hd", "v+a", "sd"]);

  // the component that picks a player has the same things one level down
  const wrapped = fromPlayer({ coreVideoPlayerProps: { coreVideoPlayerMetaData: { videoFBID: "77" } }, implementations: [{ data: { hdSrc: address("hd") } }] });
  assert.deepEqual([wrapped.id, wrapped.hd], ["77", address("hd")]);

  const message = player({}, { hdSrc: null, sdSrc: address("message") });
  assert.deepEqual(plan(sourceOf(message, NOW)), ["message"]);
  assert.equal(sourceOf(message, NOW).title, "Facebook");

  const live = player({ videoFBID: "78", isLiveStreaming: true }, { manifest: '<MPD type="dynamic"/>', manifestUrl: "https://video.example.fbcdn.net/live/78.mpd" }, { hdSrc: null, sdSrc: null, mediaStream: {} });
  assert.deepEqual(sourceOf(live, NOW).options, [{ kind: "stream", url: "https://video.example.fbcdn.net/live/78.mpd" }]);

  assert.throws(() => sourceOf(player({ videoFBID: "79", graphQLVideoDRMInfo: { graphApiVideoLicenseUri: "https://x" } }, dash), NOW), /protected/);
});

test("the old player on other sites: the element's own data, or nothing", () => {
  const script = fixture("embed-script.txt");
  const facts = fromEmbed(script, "u_0_5_ym");
  assert.equal(facts.id, "647537299265662");
  const source = sourceOf(facts, NOW);
  assert.deepEqual(source.options.map((o) => [o.kind, o.width]), [["file", 720], ["media", 720], ["file", 224]]);
  assert.equal(fromEmbed(script, "u_0_4_cg"), null); // another element of the page
  assert.equal(fromEmbed(script, "nope"), null);
  assert.equal(fromEmbed('s.handle({"elements":[["__elem_1","u_0_5_ym",1]', "u_0_5_ym"), null); // cut off
});

test("only the texts that name the video are read, and broken ones do no harm", () => {
  const good = JSON.stringify({ id: "77", playable_url: address("sd") });
  assert.deepEqual(plan(sourceOf(fromTexts(['{"id":"77', '{"id":"78"}', good], "77"), NOW)), ["sd"]);
  assert.equal(fromTexts([good], "78"), null);
});
