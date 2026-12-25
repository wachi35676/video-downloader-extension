// The way from a click to a file, in a browser made of paper (browser.mjs):
// every kind of server, several clicks at once, the person interfering, and
// the worker stopped at every single call it makes.
//
// test/e2e/save.mjs checks the main cases in the installed Edge.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Browser, deadly, guarded, leadsTo, mp4, page, refused, silence, status, sticky, video } from "./browser.mjs";

const A = "https://cdn.example/a.mp4";
const B = "https://cdn.example/b.mp4";
const C = "https://cdn.example/c.mp4";
const M3U8 = "https://cdn.example/master.m3u8";
const SITE = "https://www.site.example/";
const HELD = "blob:https://www.site.example/held"; // data a page has made itself

const file = (url, extra) => ({ kind: "file", url, ...extra });
const source = (...options) => ({ id: "site:1", title: "A clip", duration: 10, options });
const playlist = page("#EXTM3U\n#EXT-X-VERSION:3\n", "application/vnd.apple.mpegurl");

async function save(servers, message, ms = 60_000) {
  const edge = new Browser(servers);
  const button = edge.button();
  button.click(message);
  await edge.run(ms);
  assert.deepEqual(edge.problems, []);
  return { edge, button };
}

// The save has ended well: this file, nothing else, and nothing left behind.
function saved({ edge, button }, name = "A clip.mp4") {
  assert.equal(button.state, "done", JSON.stringify(button.last));
  assert.deepEqual(edge.files, [name]);
  assert.deepEqual(edge.list, [`${name} complete`]);
  assert.deepEqual(edge.remains, []);
}
function failed({ edge, button }, reason, text = null) {
  assert.deepEqual([button.state, button.last.reason, button.last.text], ["failed", reason, text]);
  assert.deepEqual(edge.list, []);
  assert.deepEqual(edge.remains, []);
}

// --- Files ----------------------------------------------------------------------------

test("a plain file is an ordinary download", async () => {
  const { edge, button } = await save({ [A]: video(5_000_000) }, { source: source(file(A)) });
  saved({ edge, button });
  assert.deepEqual(button.states, ["downloading", "done"]);
  assert.deepEqual(edge.requests.map((r) => r.by), ["look", "download"]);
  assert.equal(edge.document, null, "no need for the offscreen document");
  assert.deepEqual(edge.notifications, []);
});

test("progress grows, and done comes only with the file", async () => {
  const edge = new Browser({ [A]: video(10_000_000, { speed: 1_000_000 }) });
  const button = edge.button();
  button.click({ source: source(file(A)) });
  await edge.run(5_000);
  assert.equal(button.state, "downloading");
  assert.ok(button.last.progress > 0.3 && button.last.progress < 0.6, String(button.last.progress));
  assert.deepEqual(edge.files, []);
  await edge.run(10_000);
  assert.equal(button.state, "done");
  const steps = button.messages.filter((m) => m.state === "downloading").map((m) => m.progress);
  assert.deepEqual(steps, steps.toSorted((a, b) => a - b));
});

test("a file whose size is unknown has no percentage", async () => {
  const edge = new Browser({ [A]: video(4_000_000, { noRanges: true, speed: 1_000_000 }) });
  const button = edge.button();
  button.click({ source: source(file(A)) });
  await edge.run(2_000);
  edge.current.total = -1;
  await edge.run(1_000);
  assert.equal(button.last.progress, null);
});

test("a server that wants the page's Referer", async () => {
  const result = await save({ [A]: guarded(SITE, video()) }, { source: source(file(A)) });
  saved(result);
  assert.deepEqual(result.edge.requests.map((r) => [r.by, r.referer]), [["look", null], ["look", SITE], ["offscreen", SITE]]);
});

test("… and the site script knows it: the first look has it already", async () => {
  const result = await save({ [A]: guarded(SITE, video()) }, { source: source(file(A, { referrer: "https://elsewhere.example/" })) });
  saved(result);
  // Whatever the page writes there: only its own address is ever sent.
  assert.deepEqual(result.edge.requests.map((r) => [r.by, r.referer]), [["look", SITE], ["offscreen", SITE]]);
});

test("a page instead of a video, unless the Referer is there", async () => {
  saved(await save({ [A]: ({ referer }) => (referer ? video() : page()) }, { source: source(file(A)) }));
});

test("the look is answered and the browser's own request is not", async () => {
  for (const other of [status(403), page(), video(1000)]) {
    const result = await save({ [A]: ({ by }) => (by === "download" ? other : video()) }, { source: source(file(A)) });
    saved(result);
    assert.deepEqual(result.edge.requests.map((r) => r.by), ["look", "download", "offscreen"]);
  }
});

test("a file address that is a manifest", async () => {
  saved(await save({ [M3U8]: ({ by }) => (by === "look" ? playlist : { ...video(), type: "application/vnd.apple.mpegurl" }) }, { source: source(file(M3U8)) }));
});

// --- Options in order --------------------------------------------------------------------

test("the next option is tried when one is no good", async () => {
  const bad = {
    "not found": status(404),
    refused: status(403),
    broken: status(500),
    page: page(),
    json: page('{"error":1}', "application/json"),
    empty: { ...video(0), body: Buffer.alloc(0) },
    "no server": refused,
    "another video": video(1e6, { duration: 25 }),
    "a picture": page("\x89PNG\r\n\x1a\n", "image/png"),
    silent: video(1e6, { silent: true }),
    encrypted: video(1e6, { encrypted: true }),
  };
  for (const [name, answer] of Object.entries(bad)) {
    const result = await save({ [A]: answer, [B]: video() }, { source: source(file(A), file(B)) });
    try {
      saved(result);
    } catch (e) {
      e.message = `${name}: ${e.message}`;
      throw e;
    }
    assert.equal(result.edge.requests.at(-1).url, B, name);
    assert.ok(!result.edge.requests.some((r) => r.url === A && r.by === "download"), `${name}: never in the download list`);
  }
});

test("a server that never answers is left after a while", async () => {
  saved(await save({ [A]: silence, [B]: video() }, { source: source(file(A), file(B)) }, 14_000));
});

test("a download that stands still, or is cut off", async () => {
  for (const answer of [video(5_000_000, { stop: 2_000_000 }), video(5_000_000, { cut: 2_000_000 })]) {
    saved(await save({ [A]: answer, [B]: video() }, { source: source(file(A), file(B)) }, 90_000));
  }
});

test("right but silent is better than nothing, and is said", async () => {
  const result = await save({ [A]: video(1e6, { silent: true }), [B]: status(404) }, { source: source(file(A), file(B)) });
  saved(result);
  assert.equal(result.button.last.silent, true);
});

test("a clip that has no sound at all is nothing to talk about", async () => {
  const result = await save({ [A]: video(1e6, { silent: true }) }, { source: { ...source(file(A)), silent: true } });
  saved(result);
  assert.equal(result.button.last.silent, false);
});

test("all options fail: one clear reason", async () => {
  const cases = [
    [[status(403), status(500)], "refused"],
    [[status(404), silence], "gone"],
    [[page(), page()], "notVideo"],
    [[video(1e6, { encrypted: true }), status(403)], "protected"],
    [[video(1e6, { duration: 99 }), video(1e6, { duration: 98 })], "notFound"],
    [[silence, status(503)], "network"],
  ];
  for (const [[a, b], reason] of cases) failed(await save({ [A]: a, [B]: b }, { source: source(file(A), file(B)) }, 100_000), reason);
});

test("nothing to go by at all", async () => {
  failed(await save({}, {}), "notFound");
  failed(await save({}, { source: null, siteError: "TypeError: x" }), "notFound");
});

test("no site script: what the element itself plays", async () => {
  const { edge, button } = await save({ [A]: video(1e6, { silent: true }) }, { video: { src: A, title: "From the page" } });
  saved({ edge, button }, "From the page.mp4");
  assert.equal(button.last.silent, false, "it plays this very file");
});

test("the site's options failed: the address its player is playing", async () => {
  saved(await save({ [A]: status(403), [B]: video() }, { source: source(file(A)), video: { src: B } }));
});

test("… but not when the player is at something else, an advert", async () => {
  const servers = { [A]: status(403), [B]: video(1e6, { duration: 30 }) };
  failed(await save(servers, { source: source(file(A)), video: { src: B, duration: 30 } }), "refused");
  const { edge, button } = await save({ [A]: status(403) }, { source: source(file(A)), video: { src: HELD, duration: 30 } });
  failed({ edge, button }, "refused");
});

// Feeds load the neighbours' videos ahead. One of nearly the same length must
// never be saved under this one's name (found by the agent for TikTok).
test("the site's options failed: never what else the tab has loaded", async () => {
  const clip = { duration: 13.37, since: Date.UTC(2026, 11, 25, 11, 59), ready: Date.UTC(2026, 11, 25, 11, 59, 1), opened: Date.UTC(2026, 11, 25, 11, 58), frameUrl: SITE };
  const loaded = { frameId: 0, documentId: "doc-7", initiator: "https://www.site.example", type: "video/mp4", size: 1e6, ranged: true, first: clip.since, time: clip.ready };
  const click = async (message) => {
    const edge = new Browser({ [A]: status(403), [B]: video(1e6, { duration: 13.9 }), [M3U8]: video(1e6, { duration: 13.9 }) });
    edge.storage = { media: { 7: [{ ...loaded, url: B }] }, streams: { 7: [{ ...loaded, url: M3U8 }] } };
    const button = edge.button();
    button.click(message);
    await edge.run(60_000);
    return { edge, button };
  };
  const result = await click({ source: { ...source(file(A)), duration: 13.37 }, video: clip });
  failed(result, "refused");
  assert.deepEqual([...new Set(result.edge.requests.map((r) => r.url))], [A], "nothing else is even asked for");
});

test("the page itself knows more: its title, and why there is nothing", async () => {
  const camera = await save({}, { video: { src: "blob:srcObject", camera: true } });
  failed(camera, "notFound", "seenCamera");
  failed(await save({}, { video: { src: "blob:https://www.site.example/1", protected: true } }), "protected");
  failed(await save({}, { video: { src: "" } }), "notFound", "seenNotStarted");
});

test("without a title from the site's script, the page's own is used", async () => {
  saved(await save({ [A]: video() }, { source: { options: [file(A)] }, video: { title: "What the page says" } }), "What the page says.mp4");
  saved(await save({ [A]: video() }, { source: { options: [file(A)] }, video: { pageTitle: "Only the tab's title" } }), "Only the tab's title.mp4");
});

// --- What the page holds itself -------------------------------------------------------------------

test("a film the page holds as a blob: address", async () => {
  const edge = new Browser({});
  edge.blobs.set(HELD, { size: 3_000_000 });
  edge.inPage.openBlob = (url) => (url === HELD ? { type: "video/webm", size: 3_000_000 } : null);
  const button = edge.button();
  button.click({ video: { src: HELD, title: "Held" } });
  await edge.run(20_000);
  saved({ edge, button }, "Held.webm");
  assert.deepEqual(edge.requests, [], "nothing is loaded a second time");
});

test("a file only the page can load: read there, part by part", async () => {
  const MADE = "blob:https://www.site.example/made";
  const edge = new Browser({ [A]: status(404) });
  const button = edge.button();
  let parts = 0;
  Object.assign(edge.inPage, {
    readPart: (url, from, step) => ({ blob: `blob:part-${from}`, size: Math.min(step, 20_000_000 - from), total: 20_000_000, type: "video/mp4" }),
    keepPart: () => !!++parts,
    joinParts: () => (edge.blobs.set(MADE, { size: 20_000_000 }), MADE),
  });
  button.click({ video: { src: A, title: "Inside" } });
  await edge.run(30_000);
  saved({ edge, button }, "Inside.mp4");
  assert.equal(parts, 3);
});

test("… is looked at there, too, and no further when it is not the one", async () => {
  // To the worker the server says nothing; only the page gets an answer.
  const inside = async (body, video = {}) => {
    const edge = new Browser({ [A]: status(404) });
    const button = edge.button();
    const asked = [];
    let dropped = 0;
    Object.assign(edge.inPage, {
      readPart: (url, from, step) => (asked.push(from), { blob: `blob:part-${from}`, size: Math.min(step, 20_000_000 - from), total: 20_000_000, type: "video/mp4" }),
      keepPart: () => ({ start: asked.length > 1 ? "" : Buffer.from(body).toString("base64") }),
      joinParts: () => (edge.blobs.set(HELD, { size: 20_000_000 }), HELD),
      dropParts: () => void dropped++,
    });
    button.click({ video: { src: A, title: "Inside", ...video } });
    await edge.run(30_000);
    return { edge, button, asked: asked.length, dropped };
  };
  const good = await inside(mp4({ duration: 60 }), { duration: 60 });
  saved(good, "Inside.mp4");
  assert.deepEqual([good.asked, good.dropped], [3, 0]);
  // (Of the two answers the person is told the one that says more: tell.js.)
  for (const [what, body, reason] of [["protected", mp4({ encrypted: true }), "protected"], ["another film", mp4({ duration: 5 }), "gone"], ["a page", "<!doctype html>", "gone"]]) {
    const result = await inside(body, { duration: 60 });
    failed(result, reason);
    assert.deepEqual([result.asked, result.dropped], [1, 1], what);
  }
});

test("… and when the page cannot either", async () => {
  failed(await save({ [A]: status(404) }, { video: { src: A } }), "gone");
});

// --- Streams ------------------------------------------------------------------------------------

test("a stream", async () => {
  const result = await save({ [M3U8]: guarded(SITE, video()) }, { source: source({ kind: "stream", url: M3U8 }) });
  saved(result);
  assert.deepEqual(result.button.states, ["downloading", "done"]);
});

test("picture and sound in two files", async () => {
  const result = await save({ [A]: video(), [B]: video() }, { source: source({ kind: "media", candidates: [A, B] }) });
  saved(result);
  assert.deepEqual(result.edge.requests.map((r) => [r.url, r.referer]), [[A, SITE], [B, SITE]]);
});

test("a stream fails, a file follows", async () => {
  saved(await save({ [M3U8]: status(403), [A]: video() }, { source: source({ kind: "stream", url: M3U8 }, file(A)) }));
});

test("a stream without the sound it should have", async () => {
  const result = await save({ [M3U8]: video(1e6, { silent: true }) }, { source: source({ kind: "stream", url: M3U8 }) });
  saved(result);
  assert.equal(result.button.last.silent, true);
});

test("a live stream is recorded until the button says stop", async () => {
  const edge = new Browser({ [M3U8]: video(1e6, { live: true }) });
  const button = edge.button();
  const id = button.click({ source: source({ kind: "stream", url: M3U8 }) });
  await edge.run(100_000);
  assert.deepEqual([button.state, button.last.live, button.last.progress], ["recording", true, null]);
  assert.equal(edge.badge, "REC");
  const answer = button.ask({ type: "save-stop", id });
  await edge.run(5_000);
  assert.deepEqual(await answer, { ok: true });
  saved({ edge, button });
  assert.equal(edge.badge, "");
});

test("saved in a lesser version than the site has: said by the job, or by the site's script", async () => {
  const stream = { kind: "stream", url: M3U8 };
  const of = async (servers, option) => (await save(servers, { source: source(option) })).button.last.lesser;
  assert.equal(await of({ [M3U8]: video(1e6, { lesser: 360 }) }, stream), 360);
  assert.equal(await of({ [M3U8]: video(1e6, { lesser: 360 }) }, { ...stream, lesser: 480 }), 360, "the job knows better");
  assert.equal(await of({ [M3U8]: video() }, { ...stream, lesser: 480 }), 480);
  assert.equal(await of({ [A]: video() }, { ...file(A), lesser: 480 }), 480);
  for (const lesser of [undefined, null, 0, -1, 1.5, 10_000, "360", {}]) assert.equal(await of({ [A]: video() }, { ...file(A), lesser }), undefined, String(lesser));
});

test("the offscreen document crashes: once more, and then the next option", async () => {
  const edge = new Browser({ [M3U8]: video(50_000_000, { speed: 1e6 }), [A]: video() });
  const button = edge.button();
  button.click({ source: source({ kind: "stream", url: M3U8 }, file(A)) });
  await edge.run(3_000);
  edge.closeDocument();
  await edge.run(14_000);
  assert.ok(edge.document, "it was started again");
  edge.closeDocument();
  await edge.run(30_000);
  saved({ edge, button });
  assert.equal(edge.requests.at(-1).url, A);
});

// One file is enough to keep the document's only thread busy for good, or to
// crash the process it shares with the worker.
for (const [what, bad] of [["gets stuck", sticky], ["crashes, and the worker with it", deadly]]) {
  const BAD = "https://cdn.example/bad.m3u8";
  const streams = [1, 2, 3].map((i) => `https://cdn.example/${i}.m3u8`);
  const servers = { [BAD]: bad, [A]: video(), ...Object.fromEntries(streams.map((url) => [url, video(20e6, { speed: 1e6 })])) };
  const stream = (url, title) => ({ source: { id: url, title, duration: 10, options: [{ kind: "stream", url }] } });

  test(`the offscreen document ${what}: only the save that did it fails`, async () => {
    const edge = new Browser(servers);
    const buttons = streams.map((url, i) => edge.button({ tabId: 10 + i, url: `${SITE}${i}` }));
    buttons.forEach((button, i) => button.click(stream(streams[i], `Good ${i}`)));
    await edge.run(3_000);
    const button = edge.button();
    button.click(stream(BAD, "Bad"));
    await edge.run(6 * 60_000);
    assert.deepEqual([button.state, button.last.reason], ["failed", "other"]);
    assert.deepEqual(buttons.map((b) => b.state), ["done", "done", "done"]);
    assert.deepEqual(edge.files.toSorted(), ["Good 0.mp4", "Good 1.mp4", "Good 2.mp4"]);
    assert.equal(edge.requests.filter((r) => r.url === BAD).length, 2, "once more, and no more");
    assert.deepEqual([edge.remains, edge.problems], [[], []]);
    // The next one has nothing to suffer from it.
    button.click(stream(streams[0], "Later"));
    await edge.run(60_000);
    assert.equal(button.state, "done");
    assert.ok(edge.documents <= 4, `${edge.documents} documents`);
  });

  test(`the offscreen document ${what}: the next option is tried, and there is an end`, async () => {
    const edge = new Browser(servers);
    const button = edge.button();
    button.click({ source: source({ kind: "stream", url: BAD }, file(A)) });
    await edge.run(2 * 60_000);
    saved({ edge, button });
    // A page that has nothing else to offer: it does not go on for ever.
    button.click({ source: { ...source(...Array.from({ length: 12 }, () => ({ kind: "stream", url: BAD }))), id: "site:2" } });
    const before = edge.documents;
    await edge.run(3 * 60_000);
    assert.equal(button.state, "failed");
    assert.equal(edge.documents - before, 4, "two of them, each twice");
  });

  test(`the offscreen document ${what}: not again beside a recording`, async () => {
    const edge = new Browser({ ...servers, [SITE + "post/9"]: video(200e6, { speed: 1e6 }) });
    const recorded = edge.button({ tabId: 9, url: SITE + "post/9" });
    const button = edge.button();
    button.click(stream(BAD, "Bad"));
    await edge.run(100);
    recorded.click({ record: true, look: {} });
    await edge.run(6 * 60_000);
    assert.deepEqual([button.state, recorded.state], ["failed", "done"]);
    assert.equal(edge.requests.filter((r) => r.url === BAD).length, 1);
    assert.deepEqual([edge.files.length, edge.remains, edge.problems], [1, [], []]);
  });
}

test("after a bad option, a good one that is lost through somebody else's fault gets its second try, too", async () => {
  const BAD = "https://cdn.example/bad.m3u8";
  const edge = new Browser({ [BAD]: sticky, [M3U8]: video(20e6, { speed: 2e6 }) });
  const button = edge.button();
  button.click({ source: source({ kind: "stream", url: BAD }, { kind: "stream", url: M3U8 }) });
  while (!edge.requests.some((r) => r.url === M3U8)) await edge.run(500);
  await edge.run(2_000);
  edge.closeDocument();
  await edge.run(60_000);
  saved({ edge, button });
});

test("the offscreen document is lost with a finished file nobody has copied yet: it is made again", async () => {
  const edge = new Browser({ [M3U8]: video() });
  const button = edge.button();
  let lost = 0;
  edge.stopAt = (n, call) => {
    if (call !== "downloads.download" || lost++) return;
    edge.closeDocument();
    return "before";
  };
  button.click({ source: source({ kind: "stream", url: M3U8 }) });
  await edge.run(60_000);
  saved({ edge, button });
});

test("who has lost the offscreen document once has it alone, until the file is copied", async () => {
  const BAD = "https://cdn.example/bad.m3u8";
  const edge = new Browser({ [M3U8]: video(600e6, { speed: 300e6 }), [BAD]: deadly }); // copied at 100 MB/s
  const button = edge.button();
  const id = button.click({ source: source({ kind: "stream", url: M3U8 }) });
  await edge.run(600);
  edge.closeDocument();
  while (edge.documents < 2) await edge.run(100);
  const bad = button.click({ source: { id: "bad", title: "Bad", options: [{ kind: "stream", url: BAD }] } });
  await edge.run(60_000);
  assert.deepEqual([button.about(id).state, button.about(bad).state], ["done", "failed"]);
  assert.equal(edge.requests.filter((r) => r.url === M3U8).length, 2);
  assert.deepEqual([edge.files, edge.remains, edge.problems], [["A clip.mp4"], [], []]);
});

test("the person gives up a save whose offscreen document is stuck", async () => {
  const edge = new Browser({ [M3U8]: sticky, [A]: video() });
  const button = edge.button();
  const id = button.click({ source: source({ kind: "stream", url: M3U8 }, file(A)) });
  await edge.run(2_000);
  button.ask({ type: "save-stop", id });
  await edge.run(3_000);
  assert.equal(button.state, "cancelled");
  assert.ok(Object.values(edge.storage.saves).every((save) => save.told), "nothing is left to do for it");
  await edge.run(60_000);
  assert.deepEqual([edge.files, edge.remains, edge.problems], [[], [], []]);
});

test("the offscreen document is closed when it is not needed any more", async () => {
  const { edge } = await save({ [M3U8]: video() }, { source: source({ kind: "stream", url: M3U8 }) }, 10_000);
  assert.ok(edge.document);
  await edge.run(30_000);
  assert.equal(edge.document, null);
});

// --- Several at once ------------------------------------------------------------------------------

test("twelve quick clicks: ten at once, all saved, no two mixed up", async () => {
  const servers = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`https://cdn.example/${i}.mp4`, video(5_000_000 + i, { speed: 1_000_000 })]));
  const edge = new Browser(servers);
  const button = edge.button();
  for (let i = 0; i < 12; i++) button.click({ source: { id: `site:${i}`, title: `Clip ${i}`, options: [file(`https://cdn.example/${i}.mp4`)] } });
  await edge.run(2_000);
  assert.equal([...edge.downloads.values()].filter((d) => d.state === "in_progress").length, 10);
  assert.equal(edge.badge, "12");
  await edge.run(30_000);
  assert.deepEqual(edge.problems, []);
  assert.deepEqual(edge.files.toSorted(), Array.from({ length: 12 }, (_, i) => `Clip ${i}.mp4`).toSorted());
  for (const item of edge.downloads.values()) assert.equal(item.name, `Clip ${item.url.match(/(\d+)\.mp4/)[1]}.mp4`);
  assert.equal(edge.badge, "");
});

// What the button says about a page that has loaded a lot is long, and Edge
// keeps 10 MB for the whole extension.
test("twenty quick clicks on a page that has loaded a lot, with a stop of the worker", async () => {
  const requests = Array.from({ length: 500 }, (_, i) => ({ url: `https://cdn.example/${i}?${"x".repeat(1500)}`, by: "fetch", type: "image/webp", size: 1e4, first: 1, last: 2, times: 1, inside: false }));
  for (const known of [true, false]) {
    for (const ms of [20, 150, 700, 3_000]) {
      const urls = Array.from({ length: 20 }, (_, i) => `https://cdn.example/clip${i}.mp4`);
      const edge = new Browser(Object.fromEntries(urls.map((url) => [url, video(3e6, { speed: 2e6 })])));
      const button = edge.button();
      const ids = urls.map((url, i) => button.click({ source: known ? { id: `v${i}`, options: [file(url)] } : null, video: { src: url, title: `Clip ${i}`, requests } }));
      await edge.run(ms);
      edge.kill();
      await edge.run(120_000);
      assert.deepEqual([...new Set(ids.map((id) => button.about(id).state))], ["done"], `${known ? "known" : "searched for"}, stopped after ${ms} ms`);
      assert.deepEqual([edge.files.length, edge.remains, edge.problems], [20, [], []]);
    }
  }
});

test("a server that does not answer holds up nobody else", async () => {
  const edge = new Browser({ [A]: ({ by }) => (by === "download" ? silence : video()), [B]: video(1e6), [C]: status(404) });
  const button = edge.button();
  button.click({ source: { id: "1", title: "Stuck", options: [file(A), file(C)] } });
  await edge.run(1_000);
  const id = button.click({ source: { id: "2", title: "Quick", options: [file(B)] } });
  await edge.run(1_500);
  assert.equal(button.about(id).state, "done");
});

test("streams of different sites run side by side, each with its own Referer", async () => {
  const other = "https://cdn.example/other.m3u8";
  const edge = new Browser({ [M3U8]: guarded(SITE, video(5e6, { speed: 1e6 })), [other]: guarded("https://two.example/", video(5e6, { speed: 1e6 })) });
  const one = edge.button();
  const two = edge.button({ tabId: 8, url: "https://two.example/watch" });
  one.click({ source: { title: "One", options: [{ kind: "stream", url: M3U8 }] } });
  two.click({ source: { title: "Two", options: [{ kind: "stream", url: other }] } });
  await edge.run(3_000);
  assert.deepEqual([one.state, two.state], ["downloading", "downloading"]);
  await edge.run(20_000);
  assert.deepEqual(edge.files.toSorted(), ["One.mp4", "Two.mp4"]);
  assert.deepEqual(edge.remains, []);
});

test("the same video twice by accident is one download, and both buttons know", async () => {
  const edge = new Browser({ [A]: video(5_000_000, { speed: 1_000_000 }) });
  const button = edge.button();
  button.click({ source: source(file(A)) });
  await edge.run(1_000);
  const again = edge.button({ tabId: 8 });
  again.click({ source: source(file(A)) });
  button.click({ source: source(file(A)) });
  await edge.run(20_000);
  assert.deepEqual(edge.files, ["A clip.mp4"]);
  assert.deepEqual([button.state, again.state], ["done", "done"]);
});

test("the same video again on purpose is saved as (1)", async () => {
  const edge = new Browser({ [A]: video() });
  const button = edge.button();
  button.click({ source: source(file(A)) });
  await edge.run(10_000);
  button.click({ source: source(file(A)) });
  await edge.run(10_000);
  assert.deepEqual(edge.files, ["A clip.mp4", "A clip (1).mp4"]);
  assert.equal(button.state, "done");
});

test("two videos behind one address keep their own names", async () => {
  const edge = new Browser({ [A]: video(5e6, { speed: 1e6 }) });
  const button = edge.button();
  button.click({ source: { id: "site:1", title: "First", options: [file(A)] } });
  button.click({ source: { id: "site:2", title: "Second", options: [file(A)] } });
  await edge.run(20_000);
  assert.deepEqual(edge.files.toSorted(), ["First.mp4", "Second.mp4"]);
});

test("a player that goes on to the next video under the same blob: address", async () => {
  const edge = new Browser({ [M3U8]: video(20e6, { speed: 1e6 }), [A]: video() });
  const button = edge.button();
  button.click({ source: { title: "First", options: [{ kind: "stream", url: M3U8 }] } });
  await edge.run(2_000);
  button.click({ source: { title: "Second", options: [file(A)] }, video: { duration: 33 } });
  await edge.run(60_000);
  assert.deepEqual(edge.files.toSorted(), ["First.mp4", "Second.mp4"]);
});

// --- Recording, the last resort -------------------------------------------------------------------------

test("a failure offers to record only when that can help, and the button could", async () => {
  const cases = [
    [{ [A]: status(403) }, true, true],
    [{ [A]: status(403) }, false, undefined],
    [{ [A]: video(1e6, { encrypted: true }) }, true, undefined], // protected: nothing to be done
  ];
  for (const [servers, canRecord, offered] of cases) assert.equal((await save(servers, { source: source(file(A)), canRecord })).button.last.record, offered);
  const edge = new Browser({ [A]: video() });
  edge.diskFull = true;
  const button = edge.button();
  button.click({ source: source(file(A)), canRecord: true });
  await edge.run(20_000);
  assert.deepEqual([button.last.reason, button.last.record], ["diskFull", undefined]);
});

test("recording goes on in the page that was loaded again", async () => {
  const edge = new Browser({ [SITE + "post/1"]: video(20e6, { speed: 1e6 }) });
  const button = edge.button();
  const id = button.click({ record: true, quick: true, look: { path: [0, "video"] }, source: null });
  await edge.run(3_000);
  const [job] = edge.document.jobs.values();
  assert.equal(job.last.type, "stream-progress");
  button.close();
  const reloaded = edge.button({ documentId: "doc-7-again" });
  await edge.run(60_000);
  assert.deepEqual([reloaded.state, reloaded.last.id], ["done", id]);
  assert.equal(edge.files.length, 1);
  assert.deepEqual(edge.notifications, []);
});

test("a recording that cannot be made is not offered again, and says why", async () => {
  failed(await save({}, { record: true, look: null, canRecord: true }), "notFound");
  const { edge, button } = await save({ [SITE + "post/1"]: status(500) }, { record: true, look: {}, canRecord: true });
  assert.deepEqual([button.state, button.last.record, edge.remains], ["failed", undefined, []]);
});

test("the button hears at once which player is recorded, and that the person has to start it", async () => {
  const edge = new Browser({ [SITE + "post/1"]: video(90e6, { speed: 1e6 }) });
  const button = edge.button();
  button.click({ record: true, look: {} });
  await edge.run(5_000);
  const [job] = edge.document.jobs.values();
  edge.clock.clear(job.timer); // only what follows is said
  const says = async (extra) => {
    job.say({ type: "stream-progress", recording: true, progress: 0.05, total: null, ...extra });
    await edge.run(100);
    return [button.last.path, !!button.last.waiting];
  };
  const path = [0, "video"];
  await says({});
  assert.deepEqual(await says({ path }), [path, false]);
  assert.deepEqual(await says({ path, waiting: true }), [path, true]);
  assert.deepEqual(await says({ path, waiting: false }), [path, false]);
  const { length } = button.messages;
  await says({ path, waiting: false });
  assert.equal(button.messages.length, length, "nothing new, nothing said");
});

test("recordings take no place from other saves", async () => {
  const pages = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`${SITE}r/${i}`, video(90e6, { speed: 1e6 })]));
  const edge = new Browser({ ...pages, [M3U8]: video() });
  for (let i = 0; i < 6; i++) edge.button({ tabId: 20 + i, url: `${SITE}r/${i}` }).click({ record: true, look: {} });
  const button = edge.button();
  button.click({ source: source({ kind: "stream", url: M3U8 }) });
  await edge.run(10_000);
  assert.equal(button.state, "done");
});

// --- The person ---------------------------------------------------------------------------------------

test("cancelled in Edge's own list: no error, no other option", async () => {
  for (const act of ["cancel", "erase"]) {
    const edge = new Browser({ [A]: video(50e6, { speed: 1e6 }), [B]: video() });
    const button = edge.button();
    button.click({ source: source(file(A), file(B)) });
    await edge.run(3_000);
    edge[act]();
    await edge.run(30_000);
    assert.equal(button.state, "cancelled", act);
    assert.deepEqual(edge.list, act === "cancel" ? ["A clip.mp4 interrupted USER_CANCELED"] : [], "Edge's own entry stays, with its way to try again");
    assert.deepEqual(edge.files, []);
    assert.ok(!edge.requests.some((r) => r.url === B));
    assert.deepEqual(edge.notifications, []);
  }
});

test("paused for an hour, and then on", async () => {
  const edge = new Browser({ [A]: video(10e6, { speed: 1e6 }), [B]: video() });
  const button = edge.button();
  button.click({ source: source(file(A), file(B)) });
  await edge.run(3_000);
  edge.pause();
  await edge.run(3_600_000);
  assert.equal(button.states.at(-1), "paused");
  edge.pause(false);
  await edge.run(20_000);
  saved({ edge, button });
  assert.deepEqual(button.states, ["downloading", "paused", "downloading", "done"]);
});

test("Edge asks whether to keep the file: it waits as long as the person does", async () => {
  const edge = new Browser({ [A]: video(), [B]: video() });
  const button = edge.button();
  edge.nextItem = { danger: "uncommon" };
  button.click({ source: source(file(A), file(B)) });
  await edge.run(600_000);
  assert.deepEqual([button.states.at(-1), button.last.text], ["paused", "noteAsking"]);
  edge.current.danger = "accepted";
  await edge.run(5_000);
  saved({ edge, button });
});

test("cancelled while the finished file is copied from the offscreen document: no dead entry stays", async () => {
  const edge = new Browser({ [A]: guarded(SITE, video(400e6, { speed: 400e6 })) });
  const button = edge.button();
  button.click({ source: source(file(A)) });
  await edge.run(2_500);
  edge.cancel();
  await edge.run(5_000);
  assert.deepEqual([button.state, edge.list, edge.remains], ["cancelled", [], []]);
});

test("Edge asks where to save each file: it waits, also over a stop of the worker", async () => {
  const edge = new Browser({ [A]: video(3e6), [B]: video() });
  const button = edge.button();
  edge.nextItem = { asks: true };
  button.click({ source: source(file(A), file(B)) });
  await edge.run(300_000);
  assert.deepEqual([button.states.at(-1), button.last.text], ["paused", "noteWhere"]);
  edge.kill();
  await edge.run(300_000);
  assert.deepEqual([button.states.at(-1), button.last.text, edge.downloads.size], ["paused", "noteWhere", 1]);
  edge.choose();
  await edge.run(5_000);
  saved({ edge, button });
});

test("… and gives up when the person does not want it", async () => {
  const edge = new Browser({ [A]: video(3e6), [B]: video() });
  const button = edge.button();
  edge.nextItem = { asks: true };
  button.click({ source: source(file(A), file(B)) });
  await edge.run(10_000);
  edge.cancel();
  await edge.run(5_000);
  assert.deepEqual([button.state, edge.list], ["cancelled", ["? interrupted USER_CANCELED"]]);
});

test("save-stop gives up a save that is running", async () => {
  for (const servers of [{ [A]: video(50e6, { speed: 1e6 }) }, { [A]: guarded(SITE, video(50e6, { speed: 1e6 })) }, { [A]: silence }]) {
    const edge = new Browser(servers);
    const button = edge.button();
    const id = button.click({ source: source(file(A)) });
    await edge.run(3_000);
    button.ask({ type: "save-stop", id });
    await edge.run(30_000);
    assert.equal(button.state, "cancelled");
    assert.deepEqual([edge.list, edge.remains, edge.problems], [[], [], []]);
  }
});

test("the tab is closed: the save goes on, and a notification says how it ended", async () => {
  const edge = new Browser({ [A]: video(5e6, { speed: 1e6 }) });
  const button = edge.button();
  button.click({ source: source(file(A)) });
  await edge.run(1_000);
  button.close();
  await edge.run(20_000);
  assert.deepEqual(edge.files, ["A clip.mp4"]);
  assert.deepEqual(edge.notifications.map((n) => n.message), ["notifySaved|A clip"]);
});

test("Edge puts the tab to sleep meanwhile: it holds nothing up, and hears the end when it wakes", async () => {
  for (const [servers, state, notes] of [
    [{ [A]: video(5e6, { speed: 1e6 }) }, "done", []],
    [{ [A]: status(404) }, "failed", ["notifyFailed|A clip|errGone"]],
  ]) {
    const edge = new Browser(servers);
    const button = edge.button();
    button.click({ source: source(file(A)) });
    await edge.run(50);
    button.asleep = true;
    await edge.run(30_000);
    assert.deepEqual([button.state, edge.notifications.map((n) => n.message), edge.badge], ["preparing", notes, ""]);
    assert.ok(Object.values(edge.storage.saves).every((save) => save.told), "put away all the same");
    button.wake();
    await edge.run(100);
    assert.equal(button.state, state);
    assert.deepEqual([edge.remains, edge.problems], [[], []]);
  }
});

test("a failure nobody can see on the page becomes a notification, one that is seen does not", async () => {
  for (const [visible, wanted] of [[true, []], [false, ["notifyFailed|A clip|errGone"]]]) {
    const edge = new Browser({ [A]: status(404) });
    edge.button({ visible }).click({ source: source(file(A)) });
    await edge.run(20_000);
    assert.deepEqual(edge.notifications.map((n) => n.message), wanted);
  }
});

// --- The PC -----------------------------------------------------------------------------------------------

test("offline: said at once, and the other options are not tried", async () => {
  const edge = new Browser({ [A]: video(), [B]: video() });
  edge.online = false;
  const button = edge.button();
  button.click({ source: source(file(A), file(B)) });
  await edge.run(2_000);
  assert.deepEqual([button.state, button.last.reason], ["failed", "offline"]);
  assert.equal(edge.requests.length, 1);
});

test("the connection is lost for half a minute: the download goes on after that", async () => {
  const edge = new Browser({ [A]: video(20e6, { speed: 1e6 }), [B]: video() });
  const button = edge.button();
  button.click({ source: source(file(A), file(B)) });
  await edge.run(5_000);
  edge.online = false;
  await edge.run(30_000);
  assert.equal(button.states.at(-1), "paused");
  edge.online = true;
  await edge.run(40_000);
  saved({ edge, button });
});

test("the connection stays away: it ends, with the reason", async () => {
  const edge = new Browser({ [A]: video(20e6, { speed: 1e6 }), [B]: video() });
  const button = edge.button();
  button.click({ source: source(file(A), file(B)) });
  await edge.run(5_000);
  edge.online = false;
  await edge.run(90_000);
  failed({ edge, button }, "offline");
});

test("a full disk is not the fault of the option", async () => {
  const edge = new Browser({ [A]: video(5e6), [B]: video() });
  edge.diskFull = true;
  const button = edge.button();
  button.click({ source: source(file(A), file(B)) });
  await edge.run(20_000);
  failed({ edge, button }, "diskFull");
  assert.ok(!edge.requests.some((r) => r.url === B));
});

test("the PC sleeps for two hours in the middle", async () => {
  const edge = new Browser({ [A]: video(20e6, { speed: 1e6 }), [B]: video() });
  const button = edge.button();
  button.click({ source: source(file(A), file(B)) });
  await edge.run(5_000);
  edge.clock.now += 2 * 3_600_000;
  await edge.run(60_000);
  saved({ edge, button });
});

// --- Names --------------------------------------------------------------------------------------------------

test("titles from the page", async () => {
  const cases = [
    ["خوب\u200cصورت شام کا منظر ❤️\u200d🩹", "خوب صورت شام کا منظر ❤️🩹.mp4"],
    ["../../Startup/evil.exe", "Startup-evil exe.mp4"],
    ["CON", "_CON.mp4"],
    ["\u202egnp.exe", "gnp exe.mp4"],
  ];
  for (const [title, name] of cases) saved(await save({ [A]: video() }, { source: { ...source(file(A)), title } }), name);
});

test("a name the browser refuses all the same is replaced by a plain one", async () => {
  const edge = new Browser({ [A]: video() });
  edge.refuses = /clip/;
  const button = edge.button();
  button.click({ source: { ...source(file(A)), id: "x:2136273221947367699" } });
  await edge.run(10_000);
  saved({ edge, button }, "X video 2136273221947367699.mp4");
});

test("of a finished save, nothing is kept but how it went", async () => {
  const secret = `${A}?key=1234`;
  const { edge, button } = await save({ [secret]: video(), [B]: status(404) }, { source: { ...source(file(secret)), title: "A private film" } });
  saved({ edge, button }, "A private film.mp4");
  button.click({ source: { ...source(file(B)), id: "site:2", title: "Another film" } });
  await edge.run(10_000);
  assert.equal(button.state, "failed");
  const kept = JSON.stringify(edge.storage.saves);
  assert.equal(Object.keys(edge.storage.saves).length, 2);
  for (const word of ["private", "Another", "1234", "example"]) assert.ok(!kept.includes(word), `${word} in ${kept}`);
  // Edge stops the worker for having nothing to do. Whatever wakes it more than an hour later clears that away, too.
  edge.kill();
  await edge.run(3_700_000);
  button.click({ source: source(file(A)) });
  await edge.run(100);
  assert.equal(Object.keys(edge.storage.saves).length, 1);
});

// --- What a page must not be able to do ------------------------------------------------------------------------

test("only addresses of the web, and none of the person's own network", async () => {
  const bad = [
    ...["file:///C:/x.mp4", "javascript:alert(1)", "data:video/mp4;base64,AAAA", "blob:https://www.site.example/x", "ftp://x.example/a.mp4", "chrome://settings", "chrome-extension://x/y", "//cdn.example/a.mp4"],
    ...["http://localhost/a.mp4", "http://127.0.0.1:8080/a.mp4", "http://127.1/a.mp4", "http://2130706433/a.mp4", "http://0x7f.0.0.1/a.mp4", "http://[::1]/a.mp4", "http://[::ffff:127.0.0.1]/a.mp4"],
    ...["http://192.168.1.1/a.mp4", "http://10.0.0.5/a.mp4", "http://172.20.1.1/a.mp4", "http://169.254.169.254/a.mp4", "http://router/a.mp4", "http://nas.local/a.mp4"],
    ...["http://user:pass@cdn.example/a.mp4", `https://cdn.example/${"x".repeat(20_000)}`, "", null, 5, {}],
  ];
  for (const url of bad) {
    const edge = new Browser(new Proxy({}, { get: () => video() }));
    const button = edge.button();
    button.click({ source: source(file(url), { kind: "stream", url }, { kind: "media", candidates: [url, A] }, { kind: "youtube", url }) });
    await edge.run(20_000);
    assert.deepEqual(edge.requests, [], String(url));
    assert.equal(button.state, "failed", String(url));
  }
});

test("an address that is only written in the page is checked like a site's option", async () => {
  // The player gives no address away, and the page writes one of the router next to it.
  const inside = "http://192.168.1.1/a.mp4";
  const edge = new Browser(new Proxy({}, { get: () => video() }));
  edge.inPage.measure = (urls, limit) => urls.map(() => ({ width: 1280, height: 720, duration: 10 }));
  const button = edge.button();
  button.click({ video: { src: "", count: 1, addresses: [{ url: inside, by: "link" }], frameUrl: SITE } });
  await edge.run(20_000);
  assert.equal(button.state, "failed");
  assert.ok(!edge.requests.some((r) => r.by !== "seen" && r.url === inside), JSON.stringify(edge.requests));
});

test("an advert in a page of the person's own network is not a part of it", async () => {
  const inside = "http://192.168.1.1/a.mp4";
  const frames = [
    { url: "https://adverts.example/frame", origin: "https://adverts.example" },
    { url: "about:srcdoc", origin: "null" }, // sandboxed
    { url: "about:blank", origin: "https://adverts.example" },
    { url: "data:text/html,x", origin: "null" },
  ];
  for (const frame of frames) {
    const edge = new Browser({ [inside]: video(), [A]: video() });
    const button = edge.button({ url: "http://192.168.1.10/start", frameId: 3 });
    Object.assign(button.sender, frame);
    button.click({ source: source(file(inside), { kind: "stream", url: inside }, file(A)) });
    await edge.run(20_000);
    assert.deepEqual([button.state, [...new Set(edge.requests.map((r) => r.url))]], ["done", [A]], frame.url);
  }
  // A frame that such a page has made itself is one.
  const edge = new Browser({ [inside]: video() });
  const button = edge.button({ url: "http://192.168.1.10/start", frameId: 3 });
  Object.assign(button.sender, { url: "about:blank", origin: "http://192.168.1.10" });
  button.click({ source: source(file(inside)) });
  await edge.run(20_000);
  assert.equal(button.state, "done");
});

test("what a redirect finds in the person's own network is not saved", async () => {
  const inside = "http://192.168.1.1/a.mp4";
  const servers = { [inside]: video(), [A]: leadsTo(inside, video()), [B]: leadsTo("https://other.example/b.mp4", video()), "http://nas.local/c.mp4": leadsTo(inside, video()) };
  failed(await save(servers, { source: source(file(A)) }), "refused");
  saved(await save(servers, { source: source(file(A), file(B)) }));
  const edge = new Browser(servers);
  const button = edge.button({ url: "http://nas.local/films" });
  button.click({ source: source(file("http://nas.local/c.mp4")) });
  await edge.run(20_000);
  assert.equal(button.state, "done");
});

test("… also when only the browser's own request is sent there", async () => {
  const inside = "http://192.168.1.1/a.mp4";
  const servers = { [A]: ({ by }) => (by === "download" ? leadsTo(inside, video()) : video()) };
  const { edge, button } = await save(servers, { source: source(file(A)) });
  saved({ edge, button });
  assert.deepEqual(edge.requests.map((r) => r.by), ["look", "download", "offscreen"]);
});

test("a player in a page of the internet may be at a file inside, when it has really loaded it", async () => {
  const url = "http://192.168.1.20:8096/a.mp4";
  const loaded = await save({ [url]: video() }, { video: { src: url, count: 1, duration: 10, title: "A clip", frameUrl: SITE } });
  saved(loaded);
  // Only written there: nobody is asked.
  const { edge, button } = await save({ [url]: video() }, { video: { src: url, count: 1, duration: null, title: "A clip", frameUrl: SITE } });
  assert.deepEqual([button.state, edge.requests], ["failed", []]);
});

test("cookies go to the page's own site, and to no other", async () => {
  const own = "https://media.site.example/a.mp4";
  const { edge } = await save({ [own]: status(403), [A]: status(403) }, { source: source(file(own), file(A), { kind: "stream", url: own }, { kind: "stream", url: A }) });
  assert.ok(edge.requests.length >= 4);
  for (const { url, cookies, by } of edge.requests) assert.equal(cookies, url === own, `${by} ${url}`);
});

test("a page's own server may send on to another one, which is asked again as a stranger would", async () => {
  const [own, elsewhere] = ["https://www.site.example/get/1", "https://files.example/1.mp4"];
  const { edge, button } = await save({ [own]: leadsTo(elsewhere, video()), [elsewhere]: video() }, { source: source(file(own)) });
  saved({ edge, button });
  assert.deepEqual(edge.requests.map(({ url, by, cookies }) => [url, by, cookies]), [[own, "look", true], [elsewhere, "look", false], [own, "download", true]]);
});

test("what another site shows only to this person does not matter", async () => {
  // Strangers get a trailer there, members the film. The page has named it, and
  // would hear from the next request which of the two this person is.
  const film = ({ cookies }) => video(cookies ? 50e6 : 5e6);
  const probe = "https://evil.example/probe.mp4";
  const { edge, button } = await save({ [A]: film, [probe]: video() }, { source: source(file(A), file(probe)) });
  saved({ edge, button });
  assert.ok(!edge.requests.some((r) => r.url === probe));
});

test("a page of the person's own network may name its own files", async () => {
  const url = "http://192.168.1.20:8096/a.mp4";
  const edge = new Browser({ [url]: video() });
  const button = edge.button({ url: "http://192.168.1.20:8096/web/" });
  button.click({ source: source(file(url)) });
  await edge.run(20_000);
  assert.equal(button.state, "done");
});

test("messages made of nonsense", async () => {
  const edge = new Browser({ [A]: video() });
  const button = edge.button();
  const odd = [undefined, null, 5, "x", [], {}, { options: 5 }, { options: [null, 5, "x", {}, { kind: "file" }, { kind: "constructor", url: A }] }, { id: {}, title: {}, duration: "x", options: [{ kind: "media", candidates: "x" }] }];
  for (const source of odd) button.click({ source });
  for (const video of [undefined, null, 5, {}]) button.ask({ type: "save", id: `v${String(video)}`, video });
  await edge.run(60_000);
  assert.deepEqual(edge.list, []);
  assert.deepEqual(edge.remains, []);
  assert.equal(edge.badge, "");
  assert.ok(button.messages.filter((m) => m.state === "failed").length >= 5);
});

test("a page's script cannot speak for the popup or the offscreen document", async () => {
  const edge = new Browser({ [A]: video(50e6, { speed: 1e6 }) });
  const button = edge.button();
  button.click({ source: source({ kind: "stream", url: A }) });
  await edge.run(2_000);
  const [key] = edge.document.jobs.keys();
  button.ask({ type: "stream-done", key, files: [{ url: B, suffix: "", ext: ".exe" }] });
  button.ask({ type: "enqueue-one", job: { kind: "file", url: B, title: "x" } });
  button.ask({ type: "stop-live", key });
  await edge.run(2_000);
  assert.equal(button.state, "downloading");
  assert.ok(!edge.requests.some((r) => r.url === B));
});

// --- The toolbar popup ---------------------------------------------------------------------------------------------

test("the popup's downloads: listed there, a notification at the end, never twice at once", async () => {
  const edge = new Browser({ [A]: guarded(SITE, video(5e6, { speed: 1e6 })), [M3U8]: video(5e6, { speed: 1e6 }) });
  const job = { kind: "file", url: A, title: "From the popup", documentUrl: SITE, pageUrl: SITE, sourceTabId: 7 };
  const answers = [edge.popup(job), edge.popup({ ...job, kind: "stream", url: M3U8, title: "A stream" })];
  await edge.run(1_000);
  assert.deepEqual(await Promise.all(answers), [{ added: 1 }, { added: 1 }]);
  const twice = edge.popup(job);
  await edge.run(500);
  assert.deepEqual(await twice, { added: 0 });
  assert.deepEqual(Object.values(edge.storage.active).map((e) => e.job.title).toSorted(), ["A stream", "From the popup"]);
  await edge.run(30_000);
  assert.deepEqual(edge.files.toSorted(), ["A stream.mp4", "From the popup.mp4"]);
  assert.deepEqual(edge.notifications.map((n) => n.message).toSorted(), ["notifySaved|A stream", "notifySaved|From the popup"]);
  assert.deepEqual([edge.storage.active, edge.storage.queue, edge.remains, edge.problems], [{}, [], [], []]);
});

test("the popup's other kinds: what the page holds, and what only it can load", async () => {
  const MADE = "blob:https://www.site.example/made";
  const edge = new Browser({});
  edge.blobs.set(HELD, { size: 3_000_000 });
  Object.assign(edge.inPage, {
    readPart: () => ({ blob: "blob:part", size: 1000, total: 1000, type: "video/webm" }),
    keepPart: () => true,
    joinParts: () => (edge.blobs.set(MADE, { size: 1000 }), MADE),
  });
  const job = { documentUrl: SITE, pageUrl: SITE, sourceTabId: 7, frameId: 0 };
  edge.popup({ ...job, kind: "direct", url: HELD, title: "Held", ext: ".mov" });
  edge.popup({ ...job, kind: "page", url: A, title: "Inside" });
  await edge.run(20_000);
  assert.deepEqual(edge.files.toSorted(), ["Held.mov", "Inside.webm"]);
  assert.deepEqual([edge.remains, edge.problems], [[], []]);
});

test("a live stream from the popup is recorded until it is stopped there", async () => {
  const edge = new Browser({ [M3U8]: video(1e6, { live: true }) });
  edge.popup({ kind: "stream", url: M3U8, title: "Live", documentUrl: SITE, pageUrl: SITE, sourceTabId: 7 });
  await edge.run(60_000);
  const [[key, entry]] = Object.entries(edge.storage.active);
  assert.equal(entry.live, true);
  assert.deepEqual(edge.notifications.map((n) => n.message), ["notifyRecording"]);
  edge.popupStop(key);
  await edge.run(5_000);
  assert.deepEqual(edge.files, ["Live.mp4"]);
});

// --- The worker is stopped ---------------------------------------------------------------------------------------------

const ODD = "https://CDN.example/Übung 1|2.mp4#t=5"; // the browser writes this address in its own way
const JOURNEYS = {
  "an address the browser writes differently": [{ "https://cdn.example/%C3%9Cbung%201|2.mp4": video(3e6, { speed: 1e6 }) }, { source: source(file(ODD)) }],
  "a plain file": [{ [A]: video(3e6, { speed: 1e6 }) }, { source: source(file(A)) }],
  "a guarded file": [{ [A]: guarded(SITE, video(3e6, { speed: 1e6 })) }, { source: source(file(A)) }],
  "a stream": [{ [M3U8]: video(3e6, { speed: 1e6 }) }, { source: source({ kind: "stream", url: M3U8 }) }],
  "the third option": [{ [A]: status(404), [B]: video(3e6, { cut: 1e6 }), [C]: video(3e6, { speed: 1e6 }) }, { source: source(file(A), file(B), file(C)) }],
  "a stream, found without the site's help": [{ [M3U8]: video(3e6, { speed: 1e6 }) }, { video: { src: M3U8, title: "A clip" } }],
  "a file only the offscreen document gets": [{ [A]: ({ by }) => (by === "download" ? status(403) : video(3e6, { speed: 1e6 })) }, { source: source(file(A)) }],
};

for (const [name, [servers, message]] of Object.entries(JOURNEYS)) {
  test(`stopped at every call, before it and right after it: ${name}`, async () => {
    const whole = await save(servers, message);
    saved(whole);
    const { calls } = whole.edge;
    assert.ok(calls > 20, String(calls));
    let restarts = 0;
    for (let at = 1; at <= calls; at++) {
      for (const when of ["before", "after"]) {
        const edge = new Browser(servers);
        const button = edge.button();
        let where;
        edge.stopAt = (n, call) => (n === at ? ((where = `${when} call ${n}, ${call}`), when) : undefined);
        button.click(message);
        await edge.run(120_000);
        try {
          assert.ok(where, "it was stopped");
          if (edge.starts > 1) restarts++;
          assert.deepEqual(edge.problems, []);
          saved({ edge, button });
          assert.deepEqual(edge.notifications, []);
          if (!edge.worker) edge.start(); // a page is opened, for instance
          await edge.run(100);
          assert.equal(edge.badge, "");
        } catch (e) {
          e.message = `stopped ${where}: ${e.message}`;
          throw e;
        }
      }
    }
    // Only a stop after the very last event has nothing to start it again.
    assert.ok(restarts > calls * 2 * 0.8, `started again ${restarts} times of ${calls * 2}`);
  });
}

// Each save writes the others down with it, in the middle of whatever they do.
const TOGETHER = {
  "three different videos": [
    { [A]: video(3e6, { speed: 1e6 }), [B]: guarded(SITE, video(3e6, { speed: 1e6 })), [M3U8]: video(3e6, { speed: 1e6 }) },
    [{ source: { id: "1", title: "One", options: [file(A)] } }, { video: { src: M3U8, title: "Two" } }, { video: { src: B, title: "Three" } }],
  ],
  "two videos behind one address": [{ [A]: video(3e6, { speed: 1e6 }) }, ["One", "Two"].map((title) => ({ source: { id: title, title, options: [file(A)] } }))],
};
for (const [name, [servers, messages]] of Object.entries(TOGETHER)) test(`several clicks at once, stopped at every call: ${name}`, async () => {
  const names = messages.map(({ source, video }) => `${source?.title ?? video.title}.mp4`).toSorted();
  const run = async (stopAt) => {
    const edge = new Browser(servers);
    const button = edge.button();
    edge.stopAt = stopAt;
    const ids = messages.map((message) => button.click(message));
    await edge.run(120_000);
    return { edge, ends: ids.map((id) => button.about(id).state) };
  };
  const { edge } = await run();
  const { calls } = edge;
  for (let at = 1; at <= calls; at++) {
    for (const when of ["before", "after"]) {
      let where;
      const { edge, ends } = await run((n, call) => (n === at ? ((where = `${when} call ${n}, ${call}`), when) : undefined));
      assert.deepEqual([ends, edge.files.toSorted(), edge.remains, edge.problems], [messages.map(() => "done"), names, [], []], `stopped ${where}`);
    }
  }
});

test("stopped over and over, every two seconds", async () => {
  for (const [name, [servers, message]] of Object.entries(JOURNEYS)) {
    const edge = new Browser(servers);
    const button = edge.button();
    button.click(message);
    for (let i = 0; i < 6; i++) {
      await edge.run(2_000);
      edge.kill();
    }
    await edge.run(120_000);
    try {
      saved({ edge, button });
      assert.deepEqual(edge.problems, []);
    } catch (e) {
      e.message = `${name}: ${e.message}`;
      throw e;
    }
  }
});

test("stopped while Edge waits for the file's name: asked for again, with its name", async () => {
  for (const ms of [120, 250, 600, 1_500]) {
    const edge = new Browser({ [A]: video(3e6, { speed: 1e6 }) });
    const button = edge.button();
    edge.answersLate = 1_800;
    button.click({ source: source(file(A)) });
    await edge.run(ms);
    edge.answersLate = 0;
    edge.kill();
    await edge.run(60_000);
    saved({ edge, button });
    assert.deepEqual(edge.problems, []);
  }
});

test("… and nobody was there until Edge had taken a name from the address", async () => {
  const edge = new Browser({ [A]: video(40e6, { speed: 1e6 }) });
  const button = edge.button();
  edge.answersLate = 1_800;
  button.click({ source: source(file(A)) });
  await edge.run(600);
  edge.answersLate = 0;
  edge.kill();
  button.asleep = true; // it does not ask how things are going
  await edge.run(14_000);
  assert.deepEqual([edge.worker, edge.list], [null, ["? in_progress"]]);
  await edge.run(60_000);
  button.wake();
  await edge.run(10_000);
  saved({ edge, button });
});

test("stopped again and again before the offscreen document has been told: that is no loss", async () => {
  const edge = new Browser({ [M3U8]: video() });
  const button = edge.button();
  let stops = 0;
  edge.stopAt = (n, call, message) => (call === "runtime.sendMessage" && message.url && ++stops <= 6 ? "before" : undefined);
  button.click({ source: source({ kind: "stream", url: M3U8 }) });
  await edge.run(3 * 60_000);
  saved({ edge, button });
  assert.deepEqual([stops, edge.requests.length], [7, 1]);
});

test("after a stop, who was at work in the offscreen document goes on before others begin", async () => {
  const [one, two] = ["https://cdn.example/1.m3u8", "https://cdn.example/2.m3u8"];
  const edge = new Browser({ [one]: video(20e6, { speed: 1e6 }), [two]: video(30e6, { speed: 1e6 }) });
  const button = edge.button();
  const click = (url) => button.click({ source: { id: url, title: url.at(-6), duration: 10, options: [{ kind: "stream", url }] } });
  const ids = [click(one)];
  await edge.run(1_000);
  edge.closeDocument();
  ids.push(click(two));
  await edge.run(15_000);
  // The first has lost its document, wants to have the new one alone, and waits.
  const jobs = () => [...edge.document.jobs.keys()].length;
  assert.deepEqual([edge.requests.map((r) => r.url), jobs()], [[one, two], 1]);
  edge.kill();
  await edge.run(12_000);
  assert.deepEqual([edge.starts, jobs()], [2, 1]);
  await edge.run(60_000);
  assert.deepEqual([ids.map((id) => button.about(id).state), edge.requests.length, edge.remains, edge.problems], [["done", "done"], 3, [], []]);
});

test("given up before Edge has begun the download, and then a stop: it is taken back all the same", async () => {
  for (const [late, delay] of [[2_500, 100], [0, 3_000], [0, 15_000]]) {
    const edge = new Browser({ [A]: ({ by }) => video(40e6, { speed: 1e6, delay: by === "download" ? delay : 100 }) });
    const button = edge.button();
    edge.answersLate = late;
    const id = button.click({ source: source(file(A)) });
    await edge.run(800);
    button.ask({ type: "save-stop", id }).catch(() => {});
    await edge.run(200);
    assert.equal(button.state, "cancelled", "said at once");
    edge.answersLate = 0;
    edge.kill();
    await edge.run(1_000);
    edge.start(); // a page is opened, for instance
    await edge.run(60_000);
    assert.deepEqual([button.state, edge.list, edge.remains, edge.problems], ["cancelled", [], [], []], `answered ${late} ms late, after ${delay} ms`);
  }
});

test("stopped while a slow server has not answered the download yet: one file", async () => {
  for (const delay of [3_000, 9_000, 20_000]) {
    for (const ms of [250, 1_000, 2_500]) {
      const edge = new Browser({ [A]: ({ by }) => video(3e6, { speed: 1e6, delay: by === "download" ? delay : 100 }) });
      const button = edge.button();
      button.click({ source: source(file(A)) });
      await edge.run(ms);
      edge.kill();
      await edge.run(120_000);
      try {
        saved({ edge, button });
        assert.deepEqual(edge.problems, []);
      } catch (e) {
        e.message = `answer after ${delay} ms, stopped after ${ms} ms: ${e.message}`;
        throw e;
      }
    }
  }
});

test("two downloads of one address, and a stop before either has its id", async () => {
  const servers = { [A]: ({ by }) => video(3e6, { speed: 1e6, delay: by === "download" ? 1_500 : 100 }) };
  for (const ms of [250, 500, 1_000]) {
    const edge = new Browser(servers);
    const button = edge.button();
    const ids = ["One", "Two"].map((title) => button.click({ source: { id: title, title, options: [file(A)] } }));
    await edge.run(ms);
    edge.kill();
    await edge.run(120_000);
    assert.deepEqual([ids.map((id) => button.about(id).state), edge.files.toSorted(), edge.remains, edge.problems], [["done", "done"], ["One.mp4", "Two.mp4"], [], []], `stopped after ${ms} ms`);
  }
});

test("the first answer is lost and the click is sent again: one file", async () => {
  const edge = new Browser({ [A]: video(3e6, { speed: 1e6 }) });
  const button = edge.button();
  const id = button.click({ id: "the-same", source: source(file(A)) });
  button.click({ id, source: source(file(A)) });
  await edge.run(1_000);
  button.click({ id, source: source(file(A)) });
  await edge.run(20_000);
  button.click({ id, source: source(file(A)) }); // also when it has long ended
  await edge.run(20_000);
  assert.deepEqual(edge.files, ["A clip.mp4"]);
});

test("the browser was closed in the middle of a save, and opened again", async () => {
  const edge = new Browser({ [A]: video(50e6, { speed: 1e6 }), [B]: guarded(SITE, video(400e6, { speed: 400e6 })) });
  const button = edge.button();
  button.click({ source: { ...source(file(A)), id: "site:1" } });
  button.click({ source: { ...source(file(B)), id: "site:2", title: "Two" } });
  await edge.run(2_500);
  edge.disk.add("half.part");
  // The first is being downloaded, the second is being copied from the offscreen document.
  assert.deepEqual([...edge.downloads.values()].map((d) => [d.state, d.url.slice(0, 5)]), [["in_progress", "https"], ["in_progress", "blob:"]]);
  edge.restart();
  await edge.run(5_000);
  assert.deepEqual(edge.list, ["A clip.mp4 interrupted USER_SHUTDOWN"], "the person can resume the first one in the list");
  assert.deepEqual([[...edge.disk], edge.problems], [[], []]);
});

test("the browser was restarted: the button hears that nothing is running", async () => {
  const edge = new Browser({ [A]: video(50e6, { speed: 1e6 }) });
  const button = edge.button();
  const id = button.click({ source: source(file(A)) });
  await edge.run(2_000);
  edge.kill();
  edge.storage = {};
  const answer = button.ask({ type: "save-check", id });
  await edge.run(1_000);
  assert.deepEqual(await answer, { state: "cancelled" });
});

// --- For "Copy details" in the popup ----------------------------------------------------------

test("a failure is kept with what was tried, and without any address of a file", async () => {
  const { edge } = await save({ [A]: status(403), [B]: status(404) }, { source: source(file(`${A}?sig=secret`), file(B)) });
  const [one, ...more] = edge.local.failures;
  assert.equal(more.length, 0);
  assert.deepEqual(one.given, ["file cdn.example", "file cdn.example"]);
  assert.deepEqual(one.tried.slice(0, 2).map(({ option }) => option), ["file cdn.example", "file cdn.example"]);
  assert.ok(one.tried.every(({ reason }) => reason));
  assert.ok(one.page.startsWith("https://www.site.example/") && one.build === "build 1" && one.reason);
  assert.doesNotMatch(JSON.stringify(one), /secret|a\.mp4|A clip/);
});

test("what went well, and what the person cancelled, leaves nothing", async () => {
  assert.equal((await save({ [A]: video() }, { source: source(file(A)) })).edge.local.failures, undefined);
});
