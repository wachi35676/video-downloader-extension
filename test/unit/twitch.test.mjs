import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { ask, h, load, page } from "./others-page.mjs";

// Two clips as Twitch's own page was told about them on 25 December 2026, cut
// down to what is read here; the tokens are made up. The first is from 2025 and
// H.264 in all lists. The second is three days old: its player gets AV1.
const answers = JSON.parse(fs.readFileSync(new URL("../fixtures/twitch/clips.json", import.meta.url), "utf8"));
const GQL = "https://gql.twitch.tv/gql";
const OLD = "CulturedAmazingKuduDatSheffy-TiZ_-ixAGYR3y2Uy";
const NEW = "ChillyWonderfulShallotWutFace-7xX-uMiUG6f9BRwn";
const NEW_FILES = "https://d1ndex63qxojbr.cloudfront.net/nauth/74fd82e4-e93c-427d-a338-88deb82f7182";

const { learn, filesOf } = await load("twitch", "https://www.twitch.tv/");
const known = new Map();
for (const answer of answers) learn(JSON.stringify(answer), known);
const [older, newer] = known.values();

const list = (options) => options.map((o) => `${o.codec} ${o.height} ${new URL(o.url).pathname.split("/").slice(3).join("/")}`);
const player = (currentSrc = "", duration = NaN) => Object.assign(h("video"), { currentSrc, duration });

/** The page asks for its clips, all in one request as it often does, and reads the answer. */
async function visit(address, json = answers) {
  page(address);
  window.replies = { [GQL]: JSON.stringify(json) };
  await (await window.fetch(GQL, { method: "POST" })).text();
  await new Promise((resolve) => setTimeout(resolve, 10));
}

test("a clip that plays in AV1 is saved from the list with H.264", () => {
  assert.deepEqual(list(filesOf(newer, `${NEW_FILES}/landscape/av1/source/index.mp4`)), [
    "h264 720 landscape/h264/720/index.mp4",
    "av1 720 landscape/av1/source/index.mp4",
    "av1 480 landscape/av1/480/index.mp4",
    "av1 360 landscape/av1/360/index.mp4",
  ]);
});

test("the biggest first, and every file once, though both lists have it", () => {
  assert.deepEqual(list(filesOf(older, "")), ["h264 1080 landscape/avc/1080/index.mp4", "h264 720 landscape/avc/720/index.mp4", "h264 480 landscape/avc/480/index.mp4", "h264 360 landscape/avc/360/index.mp4"]);
});

test("a player with the picture for phones gets that picture", () => {
  assert.deepEqual(list(filesOf(older, older.files.at(-1).sourceURL))[0], "h264 1536 portrait/avc/864/index.mp4");
  assert.ok(list(filesOf(newer, `${NEW_FILES}/portrait/av1/480/index.mp4`)).every((file) => file.includes(" portrait/av1/")));
});

test("files from before there were two pictures", () => {
  const files = [360, 1080].map((quality) => ({ quality: String(quality), sourceURL: `https://production.assets.clips.twitchcdn.net/AT-cm%7C1-${quality}.mp4` }));
  assert.deepEqual(filesOf({ files, key: "sig=1&token=2" }, files[0].sourceURL).map((o) => o.url), ["https://production.assets.clips.twitchcdn.net/AT-cm%7C1-1080.mp4?sig=1&token=2", "https://production.assets.clips.twitchcdn.net/AT-cm%7C1-360.mp4?sig=1&token=2"]);
});

test("the clip in the player, not the one the page is named after", async () => {
  await visit(`https://www.twitch.tv/xqc/clip/${OLD}`);
  const { source } = await ask(player(`${NEW_FILES}/landscape/av1/480/index.mp4?token=1&sig=2`, 10.483333));
  assert.equal(source.id, `twitch:${NEW}`);
  assert.equal(source.title, "tastyteacups - I mustache you a question");
  assert.equal(source.duration, 10.483333);
  const { searchParams } = new URL(source.options[0].url);
  assert.equal(JSON.parse(searchParams.get("token")).clip_slug, NEW);
  assert.match(searchParams.get("sig"), /^[0-9a-f]{40}$/);
});

test("on another site, before anybody has pressed play", async () => {
  await visit(`https://clips.twitch.tv/embed?clip=${OLD}&parent=example.com`);
  const { source } = await ask(player());
  assert.equal(source.id, `twitch:${OLD}`);
  assert.equal(source.title, "xQc - A day in the life of xQc");
  assert.equal(source.duration, 60);
});

test("anything but a clip is left to the worker", async () => {
  await visit("https://www.twitch.tv/xqc");
  assert.equal((await ask(player("blob:https://www.twitch.tv/1"))).source, null);
  assert.equal((await ask(player())).source, null);
});

test("a clip that may not be shown has no files", () => {
  const known = new Map();
  learn(JSON.stringify({ data: { clip: { id: "1", playbackAccessToken: null, videoQualities: [], assets: [], __typename: "Clip" } } }), known);
  assert.equal(known.get("1").files, undefined);
});
