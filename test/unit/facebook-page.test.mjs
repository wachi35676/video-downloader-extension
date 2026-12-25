// The Facebook site script on a stand-in page: which video does a click give,
// and what does it do to find out? Real pages are in test/e2e/facebook.mjs.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, test } from "node:test";

let ask;
let answered;
let scripts;
let links;
let requests;
let replies;
globalThis.HTMLVideoElement = class {};
globalThis.window = {
  addEventListener: (type, listener) => type === "vdl:ask" && (ask = listener),
  dispatchEvent: (event) => answered(JSON.parse(event.detail)),
};
globalThis.document = {
  get scripts() {
    return scripts;
  },
  get links() {
    return links;
  },
  querySelectorAll: (selector) => (selector.includes("application/json") ? scripts.filter((s) => s.type === "application/json") : []),
};
globalThis.fetch = async (url) => {
  requests.push(url);
  const text = replies[url];
  return { ok: text !== undefined, text: async () => text };
};
await import("../../src/page/sites/facebook.js");

beforeEach(() => {
  scripts = [];
  links = [];
  requests = [];
  replies = {};
});

const answer = (video) =>
  new Promise((resolve) => {
    answered = resolve;
    ask({ detail: JSON.stringify({ n: 1 }), composedPath: () => [video], preventDefault() {}, stopImmediatePropagation() {} });
  });
const script = (value, type = "application/json") => ({ type, text: value, textContent: value });
const saved = ({ source }) => source && [source.id, source.title, source.options[0].url.match(/\/v\/([^.]+)\./)[1]];

const address = (name, days = 1) => `https://video.example.fbcdn.net/v/${name}.mp4?oe=${Math.floor(Date.now() / 1000 + days * 86_400).toString(16)}`;
const manifest = (seconds, name, days) =>
  `<MPD mediaPresentationDuration="PT${seconds}S"><Period><AdaptationSet><Representation mimeType="video/mp4" codecs="avc1.64001f" width="1280" height="720" bandwidth="9"><BaseURL>${address(name, days)}</BaseURL></Representation></AdaptationSet><AdaptationSet><Representation mimeType="audio/mp4" codecs="mp4a.40.2" bandwidth="9"><BaseURL>${address(`${name}-sound`, days)}</BaseURL></Representation></AdaptationSet></Period></MPD>`;

/** What the site gives its player. */
const player = (id, seconds, days) => ({
  coreVideoPlayerMetaData: { videoFBID: id, isLiveStreaming: false, graphQLVideoDRMInfo: null },
  implementations: [
    { typename: "VideoPlayerNextgendashImplementation", data: { manifest: manifest(seconds, `dash${id}`, days), manifestUrl: null } },
    { typename: "VideoPlayerProgressiveImplementation", data: { hdSrc: address(`hd${id}`, days), sdSrc: address(`sd${id}`, days), mediaStream: null } },
  ],
});
const store = (records) => ({ environment: { getStore: () => ({ getSource: () => ({ get: (id) => records[id], getRecordIDs: () => Object.keys(records) }) }) } });
const post = (id, who, text) => ({ [id]: { id, owner: { __ref: who }, creation_story: { __ref: `S${id}` } }, [who]: { name: who }, [`S${id}`]: { message: { __ref: `M${id}` } }, [`M${id}`]: { text } });

/** A page drawn by React: `outer` props around everything, then one branch of props per video. */
function draw(outer, branches) {
  const root = {};
  const top = { memoizedProps: null, stateNode: root };
  root.current = top;
  let around = top;
  const under = (parent, fiber) => {
    Object.assign(fiber, { return: parent, child: null, sibling: parent.child, alternate: null });
    parent.child = fiber;
    return fiber;
  };
  for (const props of outer) around = under(around, { memoizedProps: props });
  return branches.map(({ props, duration, mark }) => {
    let fiber = around;
    for (const p of props) fiber = under(fiber, { memoizedProps: p });
    const video = Object.assign(new HTMLVideoElement(), { id: "", duration, parentElement: null, closest: () => (mark ? { dataset: { videoId: mark } } : null) });
    video.__reactFiber$x = under(fiber, { memoizedProps: { className: "video" }, stateNode: video });
    return video;
  });
}

test("a feed: every player gives its own video, whatever its neighbours are", async () => {
  const feed = store({ ...post("70001", "Ann", "one"), ...post("70002", "Bob", "two"), ...post("70003", "Cid", "three") });
  const [a, b, c] = draw([{ value: feed }], [
    { props: [{ story: {} }, player("70001", 10)], duration: 10 },
    { props: [{ story: {} }, player("70002", 20)], duration: 20.02 },
    { props: [{ story: {} }, player("70003", 30)], duration: NaN }, // not loaded yet
  ]);
  assert.deepEqual(saved(await answer(b)), ["facebook:70002", "Bob - two", "hd70002"]);
  assert.deepEqual(saved(await answer(c)), ["facebook:70003", "Cid - three", "hd70003"]);
  assert.deepEqual(saved(await answer(a)), ["facebook:70001", "Ann - one", "hd70001"]);
  assert.deepEqual(requests, []);
});

test("a player reused for the next post gives the new one", async () => {
  const feed = store({ ...post("70001", "Ann", "one"), ...post("70002", "Bob", "two") });
  const [video] = draw([{ value: feed }], [{ props: [player("70001", 10)], duration: 10 }]);
  assert.equal(saved(await answer(video))[0], "facebook:70001");
  // React draws into a second copy of its tree; the element goes on pointing at the first
  const copy = (fiber) => {
    const other = { ...fiber, alternate: fiber };
    fiber.alternate = other;
    return other;
  };
  const path = [];
  for (let f = video.__reactFiber$x; f; f = f.return) path.unshift(copy(f));
  path.forEach((fiber, i) => Object.assign(fiber, { return: path[i - 1] ?? null, child: path[i + 1] ?? null }));
  path.at(-2).memoizedProps = player("70002", 25);
  path[0].stateNode.current = path[0];
  video.duration = 25;
  assert.deepEqual(saved(await answer(video)), ["facebook:70002", "Bob - two", "hd70002"]);
});

test("a player that is drawn elsewhere and only shown in the post still gets its name", async () => {
  const feed = store({ ...post("70001", "Ann", "one"), ...post("70002", "Bob", "two") });
  const [inPost] = draw([{ value: feed }], [{ props: [{ story: {} }] }]); // an element of the post
  const [video] = draw([], [{ props: [player("70002", 20)], duration: 20 }]); // a tree of its own
  video.parentElement = { parentElement: inPost }; // the frame that is moved from place to place
  assert.deepEqual(saved(await answer(video)), ["facebook:70002", "Bob - two", "hd70002"]);
  video.parentElement = { parentElement: null }; // nowhere a store: the file is right all the same
  assert.deepEqual(saved(await answer(video)), ["facebook:70002", "Facebook - 70002", "hd70002"]);
});

test("an advert inside a player is the advert", async () => {
  const [video] = draw([player("70001", 100)], [{ props: [{ overlay: true }, player("70009", 6)], duration: 6 }]);
  assert.equal(saved(await answer(video))[0], "facebook:70009");
});

test("facts that do not fit the element are not used", async () => {
  const one = (more) => draw([], [{ props: [player("70001", 10)], ...more }])[0];
  assert.equal((await answer(one({ duration: 14 }))).source, null); // plays something of another length
  assert.equal(saved(await answer(one({ duration: 10, mark: "70001" })))[0], "facebook:70001");
  assert.equal((await answer(one({ duration: NaN, mark: "70002" }))).source, null); // marked as another video
  assert.equal((await answer(one({ duration: 11, mark: "70002" }))).source, null);
  // A reel shown for another one has two ids; the exact length settles it
  assert.equal(saved(await answer(one({ duration: 10.01, mark: "70002" })))[0], "facebook:70001");
});

test("an element that plays a plain file", async () => {
  const [video] = draw([], [{ props: [player("70001", 10)], duration: 10 }]);
  const plays = async (src, duration) => {
    Object.assign(video, { currentSrc: src, duration });
    return saved(await answer(video));
  };
  const right = ["facebook:70001", "Facebook - 70001", "hd70001"];
  assert.deepEqual(await plays(`${address("sd70001")}&_nc_sc=1`, NaN), right); // one of this video's files: the larger one is saved
  assert.deepEqual(await plays(address("signed-anew"), 10.1), right); // another address, but exactly as long
  assert.equal(await plays(address("an-advert"), 11), null); // the worker then takes the element's own file
  assert.equal(await plays(address("an-advert"), NaN), null);
  assert.deepEqual(await plays("blob:https://www.facebook.com/1", 11), right);
});

test("without the site's store, the name comes from the page's scripts", async () => {
  scripts = [script('{"unrelated":1}'), script(JSON.stringify({ data: { id: "70001", title: { text: "Launch" }, owner: { name: "NASA" } } }))];
  const [video] = draw([], [{ props: [player("70001", 10)], duration: 10 }]);
  assert.deepEqual(saved(await answer(video)), ["facebook:70001", "NASA - Launch", "hd70001"]);
  assert.deepEqual(requests, []);
});

test("a tab left open for days: addresses from the page's scripts, else from the video's own page, once", async () => {
  const [video] = draw([{ value: store(post("70001", "NASA", "Launch")) }], [{ props: [player("70001", 10, -1)], duration: 10 }]);
  assert.equal((await answer(video)).source, null);
  assert.deepEqual(requests, ["/watch/?v=70001"]);

  const page = (name) => JSON.stringify({ data: { video: { id: "70001", videoDeliveryLegacyFields: { id: "70001", browser_native_hd_url: address(name), dash_manifest_xml_string: manifest(10, name) } } } });
  requests = [];
  replies["/watch/?v=70001"] = `<html><script type="application/json" data-sjs>${page("new")}</script></html>`;
  assert.deepEqual(saved(await answer(video)), ["facebook:70001", "NASA - Launch", "new"]);
  assert.deepEqual(requests, ["/watch/?v=70001"]);

  requests = [];
  scripts = [script(page("here"))];
  assert.deepEqual(saved(await answer(video)), ["facebook:70001", "NASA - Launch", "here"]);
  assert.deepEqual(requests, []);
});

test("only an id around the element: its length must agree", async () => {
  scripts = ["70001", "70002"].map((id) => script(JSON.stringify({ id, owner: { name: `Owner ${id}` }, title: "t", playable_duration_in_ms: 10_000, browser_native_hd_url: address(`page${id}`) })));
  const [video] = draw([], [{ props: [{ videoID: "70002" }, { other: 1 }], duration: 10 }]);
  assert.deepEqual(saved(await answer(video)), ["facebook:70002", "Owner 70002 - t", "page70002"]);
  for (const duration of [NaN, 11, Infinity]) assert.equal((await answer(Object.assign(video, { duration }))).source, null); // some other video on that page
});

test("nothing known: no answer, and no request", async () => {
  const [video] = draw([{ value: 1 }], [{ props: [{ id: "5" }], duration: 10 }]);
  assert.deepEqual(await answer(video), { n: 1, source: null });
  assert.deepEqual(requests, []);
});

test("a protected video says so", async () => {
  const props = player("70001", 10);
  props.coreVideoPlayerMetaData.graphQLVideoDRMInfo = { graphApiVideoLicenseUri: "https://www.facebook.com/license" };
  const [video] = draw([], [{ props: [props], duration: 10 }]);
  const { source, error } = await answer(video);
  assert.equal(source, null);
  assert.match(error, /^facebook: this video is protected/);
});

test("embedded on another site: tied by the element's id, named by the page's links", async () => {
  scripts = [script("var other = 1", ""), script(fs.readFileSync(path.join(import.meta.dirname, "../fixtures/facebook/embed-script.txt"), "utf8").replace(/oe=[0-9A-F]{8}/g, "oe=7FFFFFFF"), "")];
  links = [
    { href: "https://www.facebook.com/watch/infopico/?ref=embed_video", title: "InfoPico", textContent: "" },
    { href: "https://www.facebook.com/watch/?ref=embed_video&v=647537299265662", title: "", textContent: "Padre enseña a su hijo" },
  ];
  const video = Object.assign(new HTMLVideoElement(), { id: "u_0_5_ym", duration: 136.06, parentElement: null, closest: () => null });
  const { source } = await answer(video);
  assert.equal(source.id, "facebook:647537299265662");
  assert.equal(source.title, "InfoPico - Padre enseña a su hijo");
  assert.equal(source.options[0].width, 720);
  assert.deepEqual(requests, []);
  assert.equal((await answer(Object.assign(video, { id: "u_0_5_xx" }))).source, null);
});
