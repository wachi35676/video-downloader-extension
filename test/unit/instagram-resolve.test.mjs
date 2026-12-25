import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { dig, fixture, page, player, redux, relay } from "../fixtures/instagram/page.mjs";
import { resolve } from "../../src/page/instagram/resolve.js";

// The fixtures' addresses are good until late December 2026.
beforeEach(() => mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-25T12:00:00Z") }));
afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
});

const reel = dig(fixture("reel-page"), "if_not_gated_logged_out");
const [first, second] = dig(fixture("reels-feed"), "xig_logged_out_reels_feed").edges.map((edge) => edge.node);
const lengthOf = (media) => Number(media.video_dash_manifest.match(/mediaPresentationDuration="PT([\d.]+)S"/)[1]);
const store = { value: { environment: relay(fixture("relay-reel")) } };
const kinds = (source) => source.options.map((option) => option.kind).join();

test("a reel: the player's own data, and the store for the rest", async () => {
  const source = await resolve(page({ address: "https://www.instagram.com/reel/DhTZOV0RKxB/", duration: 8.68, above: [...player(reel), {}, store] }));
  assert.equal(source.id, "instagram:4058698625851894849");
  assert.equal(source.title, "433 - THE COLDEST VIDEO YOU’LL SEE TODAY. 🥶");
  assert.equal(source.duration, 8.682812);
  assert.equal("silent" in source, false);
  assert.equal(kinds(source), "file,media"); // the browser downloads the whole file by itself
  assert.equal(source.options[0].url, reel.video_versions[0].url);
  assert.equal(source.options[1].candidates.length, 2);
  assert.equal(source.options[1].codec, "avc1.64001f, mp4a.40.5");
});

test("the feed: each element gives its own reel, whatever the address says", async () => {
  for (const [media, code] of [[first, second.code], [second, first.code]]) {
    const around = player(media === first ? second : first); // the closest player counts
    const video = page({ address: `https://www.instagram.com/reels/${code}/`, duration: lengthOf(media), above: [...player(media), ...around], scripts: [fixture("reels-feed")] });
    const source = await resolve(video);
    assert.equal(source.id, `instagram:${media.pk}`);
    assert.equal(source.options[0].url, media.video_versions[0].url);
    assert.ok(source.title.startsWith(media.user.username));
  }
});

test("the player's kind and data may look different: read by shape", async () => {
  const above = [{ coreVideoPlayerMetaData: { videoFBID: first.pk } }, { implementations: [{ typename: "VideoPlayerNextgendashImplementation", data: { engine: { xml: first.video_dash_manifest } } }] }];
  const source = await resolve(page({ duration: lengthOf(first), above }));
  assert.equal(source.id, `instagram:${first.pk}`);
  assert.equal(kinds(source), "media"); // no whole file known, so the separate picture and sound
});

test("never the neighbour: data that does not fit what the element plays is not used", async () => {
  const wrong = { above: player(first), duration: lengthOf(second), scripts: [fixture("reels-feed")] };
  assert.equal(await resolve(page(wrong)), null);
  // … unless the page itself says which post this is, and the length agrees
  assert.equal((await resolve(page({ ...wrong, address: `https://www.instagram.com/reels/${second.code}/` }))).id, `instagram:${second.pk}`);
  assert.equal((await resolve(page({ ...wrong, link: `/someone/reel/${second.code}/` }))).id, `instagram:${second.pk}`);
  assert.equal((await resolve(page({ ...wrong, article: ["/someone/", `/p/${second.code}/`, `/p/${second.code}/liked_by/`] }))).id, `instagram:${second.pk}`);
});

test("without the player's data: only what the page ties to the element, and only if the length agrees", async () => {
  const known = { address: `https://www.instagram.com/reels/${first.code}/`, duration: lengthOf(first), scripts: [fixture("reels-feed")] };
  assert.equal((await resolve(page(known))).id, `instagram:${first.pk}`);
  assert.equal(await resolve(page({ ...known, top: 760 })), null); // the next one, peeping in from below
  assert.equal(await resolve(page({ ...known, duration: 99 })), null);
  assert.equal(await resolve(page({ ...known, duration: NaN })), null);
  assert.equal(await resolve(page({ ...known, article: [`/p/${first.code}/`, `/p/${second.code}/`] })), null); // two posts: which one?
  assert.equal(await resolve(page({ ...known, address: "https://www.instagram.com/" })), null);
  assert.equal(await resolve(page({ ...known, scripts: [] })), null);
});

test("a carousel: the slide's video, the post's name", async () => {
  const post = dig(fixture("carousel-page"), "if_not_gated_logged_out");
  const slides = post.carousel_media.filter((slide) => slide.video_versions);
  assert.equal(slides.length, 3);
  for (const slide of slides) {
    const source = await resolve(page({ address: "https://www.instagram.com/p/BQ0eAlwhDrw/?img_index=2", duration: lengthOf(slide), above: player(slide), scripts: [fixture("carousel-page")] }));
    assert.equal(source.id, `instagram:${slide.pk}`);
    assert.match(source.title, /^instagram - Surprise!/);
    assert.equal(source.silent, true);
    assert.equal(source.options[1].candidates.length, 1); // rightly without sound
    // The same without the player: of the post's videos the only one with this length
    const again = await resolve(page({ address: "https://www.instagram.com/p/BQ0eAlwhDrw/", duration: lengthOf(slide), scripts: [fixture("carousel-page")] }));
    assert.equal(again.id, source.id);
  }
});

test("a carousel with two videos of one length: without the player nothing tells them apart", async () => {
  const twin = (pk) => ({ pk, video_versions: [{ url: `https://scontent.cdninstagram.com/${pk}.mp4` }], video_duration: 10 });
  const post = { pk: "1", code: "Ctwins1", user: { username: "someone" }, carousel_media: [twin("2"), twin("3")] };
  const slide = { address: "https://www.instagram.com/p/Ctwins1/", duration: 10, scripts: [post] };
  assert.equal(await resolve(page(slide)), null);
  assert.equal((await resolve(page({ ...slide, above: [{ videoFBID: "3" }] }))).id, "instagram:3");
});

test("a picture whose sound is missing from the manifest is not offered", async () => {
  const mute = { ...reel, video_dash_manifest: reel.video_dash_manifest.replace(/<AdaptationSet id="1"[\s\S]*?<\/AdaptationSet>/, "") };
  assert.ok(!mute.video_dash_manifest.includes("mp4a"));
  const source = await resolve(page({ duration: lengthOf(reel), above: player(mute), scripts: [{ ...mute, has_audio: true }] }));
  assert.equal(kinds(source), "file");
  assert.equal("silent" in source, false);
});

test("an embed: a plain file, matched by its address", async () => {
  const media = dig(fixture("embed-context"), "shortcode_media");
  const post = { id: media.id, code: media.shortcode, owner: media.owner, caption: media.edge_media_to_caption.edges[0].node.text, videoUrl: media.video_url, videoDuration: media.video_duration, hasAudio: false, isVideo: true, sidecarChildren: [] };
  const embed = { address: "https://www.instagram.com/reel/DhVXif0gKQu/embed/", src: `${media.video_url}&other=signature`, duration: 19.37, above: [{ fillsFrame: false, post }] };
  const source = await resolve(page(embed));
  assert.equal(source.id, "instagram:4059254164843177006");
  assert.match(source.title, /^natgeo - Reindeer/);
  assert.equal("silent" in source, false); // it only says "false" because it does not know
  // Another file of the same length under the post's own address is the same video; another length is not.
  const other = { ...embed, src: "https://scontent.cdninstagram.com/other.mp4" };
  assert.equal((await resolve(page(other))).id, source.id);
  assert.equal(await resolve(page({ ...other, duration: 30 })), null);
});

test("Threads: plain files, its own name", async () => {
  const posts = dig(fixture("threads-reply"), "mediaData").edges.flatMap((edge) => edge.node.thread_items.map((item) => item.post));
  for (const post of posts) {
    const source = await resolve(page({ address: "https://www.threads.com/@natgeo", src: post.video_versions[0].url, duration: lengthOf(post), above: player(post, { oz: false }), scripts: [fixture("threads-reply")] }));
    assert.equal(source.id, `threads:${post.pk}`);
    assert.equal(source.silent, post.has_audio ? undefined : true);
    assert.equal(kinds(source), "file,media");
    assert.deepEqual([source.options[0].width, source.options[0].height], [720, 1280]);
  }
  // One file has many addresses, as every reply signs it anew.
  const [post] = posts;
  const signed = page({ address: "https://www.threads.com/@natgeo", src: `${post.video_versions[0].url}&oh=other`, above: player(post, { oz: false }) });
  assert.equal((await resolve(signed)).id, `threads:${post.pk}`);
});

// --- Signed in ----------------------------------------------------------------
// Not checked on the site: the tests run signed out. The replies below are
// written by hand after the shapes that the site's own code reads.

const media = { ...reel, id: `${reel.pk}_253625977` };
const surfaces = {
  "home feed": { data: { xdt_api__v1__feed__timeline__connection: { edges: [{ node: { media } }] } } },
  reels: { data: { xdt_api__v1__clips__home__connection_v2: { edges: [{ node: { media } }] } } },
  saved: { items: [{ media }], more_available: true },
  "a profile's reels": { items: [{ media }], paging_info: {} },
  "a post in a message": { inbox: { threads: [{ items: [{ item_type: "clip", clip: { clip: media } }] }] } },
  "a post's own page": { items: [media], num_results: 1 },
};
for (const [name, reply] of Object.entries(surfaces)) {
  test(`signed in, ${name}`, async () => {
    const source = await resolve(page({ duration: lengthOf(reel), above: player(reel), scripts: [reply] }));
    assert.equal(source.title, "433 - THE COLDEST VIDEO YOU’LL SEE TODAY. 🥶");
    assert.equal(kinds(source), "file,media");
  });
}

test("signed in, a story: the reel around it has the name", async () => {
  const { user, caption, ...item } = media;
  const reply = { data: { xdt_api__v1__feed__reels_media: { reels_media: [{ id: "253625977", user, items: [{ ...item, user: { pk: "253625977" }, caption: null }] }] } } };
  assert.equal((await resolve(page({ address: "https://www.instagram.com/stories/433/1/", duration: lengthOf(reel), above: player(reel), scripts: [reply] }))).title, "433 - DhTZOV0RKxB");
});

test("signed in, a story without the player's data: its number is in the address", async () => {
  const items = dig(fixture("highlight-page"), "items").filter((item) => item.video_versions);
  assert.ok(items.length > 1);
  for (const item of items) {
    const story = { address: `https://www.instagram.com/stories/natgeo/${item.pk}/`, duration: lengthOf(item), scripts: [fixture("highlight-page")] };
    assert.equal((await resolve(page(story))).id, `instagram:${item.pk}`);
    assert.equal(await resolve(page({ ...story, duration: 7 })), null);
    // A highlight's address has the number of the highlight, not of the item.
    assert.equal(await resolve(page({ ...story, address: `https://www.instagram.com/stories/highlights/${item.pk}/` })), null);
  }
});

test("signed in, adverts between the posts, with one video or several to swipe", async () => {
  const [one, two] = [first, second].map((m, i) => ({ ...m, id: `${m.pk}_9${i}`, caption: { text: `Buy ${i}` }, user: { pk: "9", username: "shop" } }));
  const ad = (...items) => ({ data: { xdt_api__v1__feed__timeline__connection: { edges: [{ node: { media } }, { node: { ad: { ad_id: "1", media_id: "77", items } } }] } } });
  const click = (item, reply) => resolve(page({ duration: lengthOf(item), above: player(item), scripts: [reply] }));
  assert.equal((await click(one, ad(one))).title, "shop - Buy 0");
  for (const item of [one, two]) {
    const source = await click(item, ad(one, { ...two, caption: null, user: null }));
    assert.equal(source.id, `instagram:${item.pk}`);
    assert.equal(source.options[0].url, item.video_versions[0].url);
  }
  // The store gives such an advert the shape of a carousel, under a number that is not one.
  const wrapped = { ...one, pk: "77_ad_carousel", id: undefined, carousel_media: [one, { ...two, user: null, caption: null }] };
  assert.equal((await click(two, wrapped)).title, "shop - Buy 0");
});

test("signed in, the Reels tab: the next one is loading already, the one clicked is saved", async () => {
  const reply = { data: { xdt_api__v1__clips__home__connection_v2: { edges: [first, second].map((m) => ({ node: { media: { ...m, id: `${m.pk}_9` } } })) } } };
  for (const [shown, other] of [[first, second], [second, first]]) {
    // Swiped, and the address is still that of the reel before.
    const source = await resolve(page({ address: `https://www.instagram.com/reels/${other.code}/`, duration: lengthOf(shown), above: player(shown), scripts: [reply] }));
    assert.equal(source.id, `instagram:${shown.pk}`);
    // An element that has loaded nothing yet knows no length. Its player still says which reel it is for.
    const waiting = await resolve(page({ address: `https://www.instagram.com/reels/${shown.code}/`, duration: NaN, top: 760, above: player(other), scripts: [reply] }));
    assert.equal(waiting.id, `instagram:${other.pk}`);
  }
});

test("signed in, stories of one length that go on by themselves: the player says which, not the address", async () => {
  const item = (pk) => ({ pk, id: `${pk}_9`, code: `Cstory${pk}`, video_duration: 15, video_versions: [101, 102].map((type) => ({ type, url: `https://scontent.cdninstagram.com/${pk}.mp4` })), user: { pk: "9" }, caption: null });
  const reply = { reels_media: [{ id: "9", user: { username: "someone" }, items: [item("51"), item("52")] }] };
  const story = { address: "https://www.instagram.com/stories/someone/51/", duration: 15, scripts: [reply] };
  const source = await resolve(page({ ...story, above: player(item("52"), { oz: false }) }));
  assert.equal(source.id, "instagram:52");
  assert.equal(source.title, "someone - Cstory52");
  assert.ok(source.options.every((o) => o.url.endsWith("/52.mp4")));
});

test("signed in, a photo with music has no video, and the video next to it in the post is not taken for it", async () => {
  const { video_versions, video_dash_manifest, ...photo } = { ...media, pk: "61", id: "61_9", code: "Cphoto61" };
  photo.music_metadata = { music_info: { music_asset_info: { progressive_download_url: "https://scontent.cdninstagram.com/song.mp4" } } };
  photo.media_type = 1;
  const alone = { address: "https://www.instagram.com/p/Cphoto61/", duration: 30, scripts: [{ items: [photo] }] };
  assert.equal(await resolve(page(alone)), null);
  assert.equal(await resolve(page({ ...alone, above: [{ videoFBID: "61" }] })), null);
  const mixed = { pk: "60", code: "Cmixed60", user: { username: "someone" }, carousel_media: [photo, reel] };
  assert.equal(await resolve(page({ ...alone, address: "https://www.instagram.com/p/Cmixed60/", scripts: [mixed] })), null);
});

test("signed in, the older Redux store", async () => {
  const state = { posts: { byId: new Map([[reel.pk, { id: reel.pk, code: reel.code, ownerId: "253625977", caption: "From the store" }]]) }, users: { users: new Map([["253625977", { username: "433" }]]) } };
  assert.equal((await resolve(page({ duration: lengthOf(reel), above: [...player(reel), { store: redux(state) }] }))).title, "433 - From the store");
});

test("a video that no post is known for, as in a message, is still saved", async () => {
  const source = await resolve(page({ address: "https://www.instagram.com/direct/t/1/", duration: lengthOf(reel), above: player(reel) }));
  assert.equal(source.title, `Instagram - ${reel.pk}`);
  assert.equal(source.options[0].url, reel.video_versions[0].url);
});

test("one place the site has changed does not hide the others", async () => {
  mock.method(console, "debug", () => {});
  const broken = { environment: { getStore: () => ({ getSource: () => null }) } };
  const source = await resolve(page({ duration: 8.68, above: [...player(reel), broken, { store: { getState: () => null } }, store] }));
  assert.equal(source.title, "433 - THE COLDEST VIDEO YOU’LL SEE TODAY. 🥶");
});

test("a tab left open for days: signed in, one request for new addresses", async () => {
  mock.timers.setTime(Date.parse("2027-01-10T12:00:00Z"));
  const fresh = { ...media, video_versions: [{ type: 101, url: "https://scontent.cdninstagram.com/new.mp4?oe=6BFFFFFF" }], video_dash_manifest: null };
  const asked = mock.method(globalThis, "fetch", async () => ({ ok: true, json: async () => ({ items: [fresh], status: "ok" }) }));
  const old = { duration: lengthOf(reel), above: [...player(reel), store], scripts: [{ headers: { "X-IG-App-ID": "123456" } }] };

  const source = await resolve(page({ ...old, cookie: "csrftoken=x; ds_user_id=42" }));
  assert.equal(asked.mock.callCount(), 1);
  const [address, { headers }] = asked.mock.calls[0].arguments;
  assert.equal(address, `/api/v1/media/${reel.pk}/info/`);
  assert.deepEqual(headers, { "X-IG-App-ID": "123456" });
  assert.deepEqual(source.options.map((o) => o.url), ["https://scontent.cdninstagram.com/new.mp4?oe=6BFFFFFF"]);
  assert.equal(source.title, "433 - THE COLDEST VIDEO YOU’LL SEE TODAY. 🥶");

  await resolve(page(old)); // signed out it would only be refused
  await resolve(page({ ...old, address: "https://www.threads.com/@433", cookie: "ds_user_id=42" }));
  assert.equal(asked.mock.callCount(), 1);
});

test("no request while the addresses are good", async () => {
  const asked = mock.method(globalThis, "fetch", async () => assert.fail("asked"));
  await resolve(page({ duration: lengthOf(reel), above: player(reel), cookie: "ds_user_id=42" }));
  assert.equal(asked.mock.callCount(), 0);
});

test("a much sharper picture goes first, if chat apps can play it", async () => {
  const tagged = (lines) => `https://scontent.cdninstagram.com/a.mp4?efg=${encodeURIComponent(btoa(JSON.stringify({ vencode_tag: `xpv_progressive.INSTAGRAM.CLIPS.C3.${lines}.dash_baseline_1_v1` })))}`;
  /** Which way comes first, for a whole file with so many lines. The manifest's best has 720. */
  const order = async (lines, change = (xml) => xml) =>
    kinds(await resolve(page({ duration: lengthOf(reel), above: player({ ...reel, video_versions: [{ url: tagged(lines) }, { url: tagged(lines) }], video_dash_manifest: change(reel.video_dash_manifest) }) })));
  assert.equal(await order(720), "file,media");
  assert.equal(await order(640), "file,media");
  assert.equal(await order(554), "file,media"); // 1.2996 times
  assert.equal(await order(553), "media,file"); // 1.302 times
  assert.equal(await order(480), "media,file");
  assert.equal(await order(720, (xml) => xml.replaceAll('width="720" height="1280"', 'width="1080" height="1920"')), "media,file");
  assert.equal(await order("sd"), "file,media"); // not known

  const picture = (codec) => (xml) => xml.replaceAll(/codecs="avc1[^"]*"/g, `codecs="${codec}"`);
  assert.equal(await order(480, picture("vp09.00.30.08")), "file,media");
  assert.equal(await order(480, picture("av01.0.04M.08")), "file,media");
  assert.equal(await order(480, (xml) => xml.replaceAll(/codecs="mp4a[^"]*"/g, 'codecs="opus"')), "file,media");

  // An original without sound: the picture alone, and that is said.
  const [slide] = dig(fixture("carousel-page"), "carousel_media").filter((media) => media.video_dash_manifest); // 640 lines
  const silent = await resolve(page({ duration: lengthOf(slide), above: player({ ...slide, video_versions: [{ url: tagged(480) }, { url: tagged(480) }] }) }));
  assert.equal(kinds(silent), "media,file");
  assert.equal(silent.silent, true);
  assert.equal(silent.options[0].candidates.length, 1);
});

test("live: the manifest's address is all there is", async () => {
  const above = [{ videoFBID: "42", isLiveStreaming: true, implementations: [{ data: { manifest: null, manifestUrl: "https://live.test/x.mpd?a=1" } }] }];
  const source = await resolve(page({ duration: Infinity, above }));
  assert.deepEqual(source.options, [{ kind: "stream", url: "https://live.test/x.mpd?a=1" }]);
});
