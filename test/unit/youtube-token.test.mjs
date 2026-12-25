import assert from "node:assert/strict";
import { test } from "node:test";
import { readBody, tokenFor } from "../../src/offscreen/youtube-token.js";
import { parsed } from "../fixtures/youtube/formats.mjs";
import { playerRequest, REAL, STAND_IN } from "../fixtures/youtube/request.mjs";

const MINE = "1700000000000001";
const NEIGHBOUR = "1700000000000002";

const body = ({ stamp, size = REAL, fill = 1, buffered }) => playerRequest({ stamp, buffered, token: size ? new Uint8Array(size).fill(fill) : undefined });
const bytes = (token) => [...Buffer.from(token, "base64url")];
const formats = parsed({ stamp: MINE });

test("reads the token and the files a request is for", () => {
  const read = readBody(body({ stamp: MINE, buffered: true }));
  assert.equal(read.real, true);
  assert.deepEqual([...read.files].sort(), [`136:${MINE}`, `251:${MINE}`]);
  assert.equal(bytes(read.token).length, REAL);
});

test("the token of this video, though the newest request is for the next Short", () => {
  const found = tokenFor([body({ stamp: MINE, fill: 1 }), body({ stamp: NEIGHBOUR, fill: 2 })], formats);
  assert.equal(bytes(found.token)[0], 1);
});

test("never a neighbour's token", () => {
  assert.equal(tokenFor([body({ stamp: NEIGHBOUR })], formats), null);
  assert.equal(tokenFor([], formats), null);
  assert.equal(tokenFor(undefined, formats), null);
});

test("a real token beats a stand-in, a newer one an older one", () => {
  const first = tokenFor([body({ stamp: MINE, size: STAND_IN, fill: 1 })], formats);
  assert.equal(first.real, false);
  const both = [body({ stamp: MINE, fill: 2 }), body({ stamp: MINE, fill: 3 }), body({ stamp: MINE, size: STAND_IN, fill: 4 })];
  const best = tokenFor(both, formats);
  assert.deepEqual([best.real, bytes(best.token)[0]], [true, 3]);
});

test("requests without a token, and things that are no such request", () => {
  assert.equal(readBody(body({ stamp: MINE, size: 0 })), null);
  assert.equal(readBody("not base64 !"), null);
  assert.equal(readBody(Buffer.from("hello there").toString("base64")), null);
});
