// DASH: what is taken of a manifest, and how a live one is followed.

import assert from "node:assert/strict";
import http from "node:http";
import test, { after, before } from "node:test";
import "./engine-rig.mjs"; // a DOMParser
import { dashPlaylists, mediaPlaylist, Window } from "../../src/offscreen/dash-live.js";
import { choose, periodsOf, read } from "../../src/offscreen/dash.js";
import { Net } from "../../src/offscreen/net.js";
import { makePlan } from "../../src/offscreen/plan.js";

const V = `mimeType="video/mp4" codecs="avc1.64001e" width="640" height="360" bandwidth="500000"`;
const A = `mimeType="audio/mp4" codecs="mp4a.40.2" bandwidth="96000"`;
const set = (inner) => `<AdaptationSet>${inner}</AdaptationSet>`;
const mpd = (attributes, ...periods) => `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" ${attributes}>${periods.join("")}</MPD>`;

// --- A window that slides

// `count` segments of 2 s from number `from` on; `more`: behind each address.
const windowOf = (from, { count = 5, more = "", part = 0, clock = (n) => n * 2 } = {}) =>
  Array.from({ length: count }, (_, i) => ({ url: `https://a/${from + i}.m4s${more}`, offset: 0, length: null, duration: 2, part, time: clock(from + i, i) }));

// Slides over `windows` and gives, for each, which segments a reader that knows
// numbers only would fetch, by the number in their address.
function follow(windows) {
  const window = new Window();
  let last = -1;
  return windows.map((segments) => {
    const { number, segments: listed } = window.slide(segments);
    const fetched = listed.filter((_, i) => number + i > last).map((s) => Number(s.url.match(/(\d+)\.m4s/)[1]));
    last = Math.max(last, number + listed.length - 1);
    return fetched.join(" ");
  });
}

test("each segment of a live window is listed as new once", () => {
  assert.deepEqual(follow([windowOf(10), windowOf(11), windowOf(11), windowOf(14)]), ["10 11 12 13 14", "15", "", "16 17 18"]);
});

test("the same segments at other addresses are not new (Facebook)", () => {
  const odd = { more: "?without" };
  const windows = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20].map((from) => windowOf(from, from === 13 ? odd : {}));
  assert.deepEqual(follow(windows), ["10 11 12 13 14", "15", "16", "17", "18", "19", "20", "21", "22", "23", "24"]);
  // Signed anew each time.
  assert.deepEqual(follow([10, 11, 13].map((from) => windowOf(from, { more: `?${from}` }))), ["10 11 12 13 14", "15", "16 17"]);
});

test("a manifest whose windows all start at zero is followed by addresses", () => {
  const clock = (_, i) => i * 2;
  assert.deepEqual(follow([10, 11, 13, 13, 14].map((from) => windowOf(from, { clock }))), ["10 11 12 13 14", "15", "16 17", "", "18"]);
});

test("a server that lags behind, and one that lists some late", () => {
  assert.deepEqual(follow([windowOf(20), windowOf(18), windowOf(3), windowOf(21)]), ["20 21 22 23 24", "", "", "25"]);
  const late = windowOf(10, { count: 6 });
  assert.deepEqual(follow([late.filter((_, i) => i !== 3), late, windowOf(11, { count: 6 })]), ["10 11 12 14 15", "", "16"]);
});

test("the stream is over: all of it is listed, but only the rest is new", () => {
  assert.deepEqual(follow([windowOf(10), windowOf(0, { count: 17 })]), ["10 11 12 13 14", "15 16"]);
});

test("a new period is a cut, also when its beginning has left the window", () => {
  const window = new Window();
  const text = (segments) => mediaPlaylist(window.slide(segments), null, false).split("\n").filter((l) => /SEQUENCE|DISCONTINUITY|^http/.test(l)).join(" ").replaceAll("#EXT-X-", "").replaceAll("https://a/", "");
  const next = (from, count) => windowOf(from, { count, part: 30 });
  assert.equal(text(windowOf(12, { count: 3 })), "MEDIA-SEQUENCE:0 DISCONTINUITY-SEQUENCE:0 12.m4s 13.m4s 14.m4s");
  assert.equal(text([...windowOf(14, { count: 1 }), ...next(15, 2)]), "MEDIA-SEQUENCE:2 DISCONTINUITY-SEQUENCE:0 14.m4s DISCONTINUITY 15.m4s 16.m4s");
  assert.equal(text(next(16, 3)), "MEDIA-SEQUENCE:4 DISCONTINUITY-SEQUENCE:1 16.m4s 17.m4s 18.m4s");
});

// --- What is taken

const net = () => new Net({ page: "https://a/" });
const template = (name, more = "") => `<SegmentTemplate initialization="${name}-i.mp4" media="${name}-$Number$.m4s" startNumber="0" duration="2" ${more}/>`;
const plan = (text, quality) => makePlan(net(), { url: "https://a/m.mpd", text }, quality);
const names = (list) => list.map((s) => s.url.slice(10)).join(" ");

test("the film decides how large the picture is, not the advert before it", async () => {
  const version = (id, width, height, bandwidth) => `<Representation id="${id}" mimeType="video/mp4" codecs="avc1.64001e" width="${width}" height="${height}" bandwidth="${bandwidth}">${template(id)}</Representation>`;
  const advert = `<Period duration="PT4S">${set(version("ad", 640, 360, 1) + version("ad-large", 1920, 1080, 2))}</Period>`;
  const small = `<Period duration="PT4S">${set(version("small", 640, 360, 1))}</Period>`;
  const film = `<Period duration="PT6S">${set(version("film-small", 640, 360, 1) + version("film", 1280, 720, 2) + version("film-large", 1920, 1080, 3))}</Period>`;
  assert.equal(names((await plan(mpd('type="static"', small, film))).picture), "small-0.m4s small-1.m4s film-large-0.m4s film-large-1.m4s film-large-2.m4s");
  assert.match(names((await plan(mpd('type="static"', advert, film), { maxLines: 720 })).picture), /^ad-0.* film-0/);
});

test("a period without a length ends where the next one starts", async () => {
  const period = (attributes, name) => `<Period ${attributes}>${set(`<Representation id="${name}" ${V}>${template(name)}</Representation>`)}</Period>`;
  const { picture } = await plan(mpd('type="static" mediaPresentationDuration="PT10S"', period('start="PT0S"', "a"), period('start="PT4S"', "b")));
  assert.equal(names(picture), "a-0.m4s a-1.m4s b-0.m4s b-1.m4s b-2.m4s");
  // A stream that was live, with its start by the clock.
  const past = await plan(mpd('type="static" mediaPresentationDuration="PT4S"', period('start="PT1700000000S"', "a")));
  assert.equal(names(past.picture), "a-0.m4s a-1.m4s");
});

test("a live stream stays with the version it began with", () => {
  const version = (id, bandwidth) => `<Representation id="${id}" ${V.replace("500000", bandwidth)}/>`;
  const versions = (...list) => periodsOf(read(mpd('type="dynamic" availabilityStartTime="2026-01-01T00:00:00Z"', `<Period start="PT0S">${set(list.join(""))}</Period>`)), "https://a/m.mpd");
  const [like] = choose(versions(version("1", 700), version("2", 900)), {}, 0);
  assert.equal(like.picture.id, "2");
  assert.equal(choose(versions(version("1", 1000), version("2", 900), version("3", 5000)), {}, 0, like)[0].picture.id, "2");
  assert.equal(choose(versions(version("1", 1000)), {}, 0, like)[0].picture.id, "1");
});

// --- A live manifest, asked for again and again

let server;
let site;
let answer = () => "";
const asked = [];
before(async () => {
  server = http.createServer((req, res) => {
    asked.push(req.url);
    res.writeHead(200, { "content-type": "application/dash+xml" }).end(answer(asked.length));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  site = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test("a live manifest is asked for anew where it says, whatever the page had", async () => {
  const runs = (from) => `<SegmentTemplate timescale="1" initialization="i-$RepresentationID$.mp4" media="$RepresentationID$-$Time$.m4s"><SegmentTimeline><S t="${from}" d="2" r="2"/></SegmentTimeline></SegmentTemplate>`;
  const text = (from) =>
    mpd('type="dynamic" availabilityStartTime="1970-01-01T00:00:00Z"', "<Location>/moved.mpd?a=1&amp;b=2</Location>", `<Period start="PT0S">${set(`${runs(from)}<Representation id="v" ${V}/>`)}</Period>`);
  asked.length = 0;
  answer = () => text(12);
  const own = new Net({ page: site, texts: { [`${site}/m.mpd`]: text(10), [`${site}/moved.mpd?a=1&b=2`]: text(10) } });
  const [master, picture] = dashPlaylists(own, { url: `${site}/m.mpd`, text: text(10) }, {}).values();
  const playlist = async () => (await picture()).text.split("\n").filter((l) => l.startsWith("http")).map((l) => l.match(/(\d+)\.m4s/)[1]).join(" ");
  assert.match((await master()).text, /RESOLUTION=640x360/);
  assert.equal(await playlist(), "10 12 14");
  await new Promise((r) => setTimeout(r, 1100));
  assert.equal(await playlist(), "12 14 16");
  assert.deepEqual(asked, ["/moved.mpd?a=1&b=2"]);
});
