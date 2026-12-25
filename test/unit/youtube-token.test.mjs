import assert from "node:assert/strict";
import { test } from "node:test";
import { fileName, readRequest, remember, tokenFor } from "../../extension/youtube-token.js";
import { playerRequest, REAL, STAND_IN } from "../fixtures/youtube/request.mjs";

const SABR = "https://rr3---sn-abc.googlevideo.com/videoplayback?expire=1&id=o-X&sabr=1";
const MINE = "1700000000000001";
const NEIGHBOUR = "1700000000000002";

const read = ({ size = REAL, fill = 1, ...options }) => readRequest(SABR, new Uint8Array(Buffer.from(playerRequest({ ...options, token: size ? new Uint8Array(size).fill(fill) : undefined }), "base64")));
const bytes = (token) => [...Buffer.from(token, "base64url")];
const myFiles = [137, 136, 140, 251].map((itag) => fileName(itag, MINE)); // what the player reply lists
const after = (...requests) => requests.map(read).reduce(remember, []);

test("reads the token and the files a request is for", () => {
  for (const buffered of [false, true]) {
    const found = read({ stamp: MINE, buffered });
    assert.equal(found.real, true);
    assert.deepEqual(found.files.sort(), [`136:${MINE}`, `251:${MINE}`]);
    assert.deepEqual(bytes(found.token), Array(REAL).fill(1));
  }
});

test("a player that asks for one file at a time names all that in the address", () => {
  const token = Buffer.alloc(REAL, 9).toString("base64url");
  const url = `https://rr3---sn-abc.googlevideo.com/videoplayback?itag=140&lmt=${MINE}&pot=${token}%3D%3D&range=0-1000`;
  for (const body of [undefined, new Uint8Array([120, 0])]) assert.deepEqual(readRequest(url, body), { token, real: true, files: [`140:${MINE}`] });
});

test("the token of this video, though the newest request is for the next Short", () => {
  const found = tokenFor(after({ stamp: MINE, fill: 1 }, { stamp: NEIGHBOUR, fill: 2 }), myFiles);
  assert.equal(bytes(found.token)[0], 1);
});

test("never a neighbour's token", () => {
  assert.equal(tokenFor(after({ stamp: NEIGHBOUR }), myFiles), null);
  assert.equal(tokenFor([], myFiles), null);
  assert.equal(tokenFor(undefined, undefined), null);
});

test("a real token beats a stand-in, a newer one an older one", () => {
  const first = after({ stamp: MINE, size: STAND_IN });
  assert.equal(tokenFor(first, myFiles).real, false);
  const list = after({ stamp: MINE, size: STAND_IN }, { stamp: MINE, fill: 2 }, { stamp: MINE, fill: 3 }, { stamp: MINE, size: STAND_IN, fill: 4 });
  assert.equal(list.length, 1, "one entry per video");
  const best = tokenFor(list, myFiles);
  assert.deepEqual([best.real, bytes(best.token)[0]], [true, 3]);
});

test("a change of resolution is still the same video", () => {
  const list = after({ stamp: MINE, video: 134, fill: 1 }, { stamp: MINE, video: 137, fill: 1 });
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].files.sort(), [`134:${MINE}`, `137:${MINE}`, `251:${MINE}`]);
});

test("a long evening in the feed: the latest videos stay, and stay small", () => {
  const list = Array.from({ length: 100 }, (_, i) => ({ stamp: String(1700000000001000 + i) })).map(read).reduce(remember, []);
  assert.equal(list.length, 24);
  assert.ok(tokenFor(list, [`136:1700000000001099`]));
  assert.ok(JSON.stringify(list).length < 12_000);
});

test("requests without a token, and things that are no such request", () => {
  assert.equal(read({ stamp: MINE, size: 0 }), null);
  for (const junk of [undefined, [], [120, 0], [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255], [18, 200], [...Buffer.from("hello there")]]) assert.equal(readRequest(SABR, junk && new Uint8Array(junk)), null);
});
