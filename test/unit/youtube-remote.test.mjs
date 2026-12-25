import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";
import { Gate, RemoteFile, sizeOf } from "../../src/offscreen/youtube-remote.js";

const DATA = new Uint8Array(1_000_003).map((_, i) => (i * 31 + (i >> 8)) & 255);
let server;
let base;
let hits;
let busy;
let most;
let misbehave;

before(async () => {
  server = http.createServer(async (req, res) => {
    const [from, to] = req.headers.range.match(/(\d+)-(\d+)/).slice(1).map(Number);
    hits.push([from, to]);
    most = Math.max(most, ++busy);
    res.on("close", () => busy--);
    await new Promise((r) => setTimeout(r, 5));
    const part = Buffer.from(DATA.subarray(from, to + 1));
    const answer = misbehave?.({ from, to, part, res, nth: hits.filter(([f]) => f === from).length });
    if (answer) return;
    res.writeHead(206, { "content-range": `bytes ${from}-${to}/${DATA.length}`, "content-length": part.length }).end(part);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}/`;
});
after(() => (server.closeAllConnections(), server.close()));

function file(options = {}, how = null) {
  hits = [];
  busy = most = 0;
  misbehave = how;
  let bytes = 0;
  const f = new RemoteFile(base, DATA.length, { piece: 100_000, retryAfter: 1, onBytes: (n) => (bytes += n), ...options });
  return Object.assign(f, { bytes: () => bytes });
}
const same = (got, start, end) => assert.ok(Buffer.from(got).equals(Buffer.from(DATA.subarray(start, end))), `bytes ${start}-${end}`);

test("reads any part, and asks for each piece once", async () => {
  const f = file();
  for (const [a, b] of [[DATA.length - 4, DATA.length], [0, 10], [99_990, 300_010], [0, DATA.length]]) same(await f.read(a, b), a, b);
  assert.equal(hits.length, 11);
  assert.equal(f.bytes(), DATA.length);
});

test("several requests at once, but never more than allowed", async () => {
  const f = file({ gate: new Gate(3) });
  same(await f.read(0, DATA.length), 0, DATA.length);
  assert.equal(most, 3);
});

test("a big file is not held whole", async () => {
  const f = file({ piece: 20_000 });
  for (let at = 0; at < DATA.length; at += 50_000) same(await f.read(at, Math.min(at + 50_000, DATA.length)), at, Math.min(at + 50_000, DATA.length));
  assert.equal(hits.length, Math.ceil(DATA.length / 20_000), "and still nothing is fetched twice");
});

test("a broken connection, a server error: tried again, and counted right", async () => {
  const f = file({}, ({ from, part, res, nth }) => {
    if (from === 200_000 && nth === 1) return res.writeHead(206, { "content-length": part.length }), res.write(part.subarray(0, 50_000)), setTimeout(() => res.destroy(), 20), true;
    if (from === 300_000 && nth <= 2) return res.writeHead(503).end(), true;
  });
  same(await f.read(0, DATA.length), 0, DATA.length);
  assert.equal(f.bytes(), DATA.length);
});

test("a server that stops sending is asked again", async () => {
  const f = file({ stall: 60 }, ({ from, part, res, nth }) => from === 0 && nth === 1 && (res.writeHead(206, { "content-length": part.length }), res.write(part.subarray(0, 10)), true));
  same(await f.read(0, 100), 0, 100);
});

test("a refusal is final: one request, no second try", async () => {
  const f = file({}, ({ res }) => (res.writeHead(403).end(), true));
  await assert.rejects(f.read(0, 10), { key: "yt_errRefused" });
  assert.equal(hits.filter(([from]) => from === 0).length, 1);
});

test("a server that ignores the range and sends the wrong bytes is not believed", async () => {
  const f = file({}, ({ from, res }) => from > 0 && (res.writeHead(200, { "content-length": DATA.length }).end(Buffer.from(DATA)), true));
  await assert.rejects(f.read(150_000, 150_010), /HTTP 200/);
});

test("stopping stops at once", async () => {
  const stop = new AbortController();
  const f = file({ signal: stop.signal }, () => true);
  const reading = f.read(0, 10);
  setTimeout(() => stop.abort(new Error("stopped")), 20);
  await assert.rejects(reading, /stopped/);
});

test("a size YouTube left out", async () => {
  file();
  assert.equal(await sizeOf(base), DATA.length);
  file({}, ({ res }) => (res.writeHead(403).end(), true));
  await assert.rejects(sizeOf(base), { key: "yt_errRefused" });
});
