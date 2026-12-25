// A page may send whatever it likes. Nothing of it may fill the memory or the
// disk, or keep the engine busy for long: every case here ends soon, with a
// message, and with nothing left behind.

import assert from "node:assert/strict";
import http from "node:http";
import test, { after, before } from "node:test";
import { Net } from "../../src/offscreen/net.js";
import { pictures, segment } from "./engine-media.mjs";
import { ask, files } from "./engine-rig.mjs";

const page = "http://localhost/";
let server;
let site;
let requests = 0;
let sent = 0; // bytes
let served = {}; // path -> (req, res)

before(async () => {
  server = http.createServer((req, res) => {
    requests++;
    served[req.url.replace(/[?#].*/, "")]?.(req, res) ?? res.writeHead(404).end();
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  site = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

function serving(what) {
  requests = sent = 0;
  served = what;
}
const giving = (body, type = "video/mp4") => (req, res) => res.writeHead(200, { "content-type": type }).end(body) && true;

/** Sends `chunk` again and again, as fast as it is taken. */
const endless = (chunk, first = chunk) => (req, res) => {
  res.writeHead(200, { "content-type": "video/mp4" });
  const more = (data) => {
    if (res.destroyed) return;
    sent += data.length;
    res.write(data, () => setImmediate(more, chunk));
  };
  more(first);
  return true;
};

const u32 = (...values) => Buffer.concat(values.map((n) => Buffer.from([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255])));
const box = (type, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([u32(body.length + 8), Buffer.from(type), body]);
};

async function refused(message, key) {
  const { failed, done } = await ask(message);
  assert.equal(failed?.error.key ?? (done ? "a file" : "nothing"), key);
  assert.deepEqual(files(), [], "nothing is left on the disk");
}

test("memory is set aside for what comes in, not for what is announced", async () => {
  serving({
    "/a.ts": (req, res) => {
      res.writeHead(206, { "content-range": "bytes 0-59999999/60000000", "content-length": 60e6 });
      return res.write(Buffer.alloc(1000));
    },
  });
  const before = process.memoryUsage().arrayBuffers;
  const net = new Net({ page, stall: 1000, pause: 5 });
  let came;
  const some = new Promise((done) => (came = done));
  const all = net.bytes(`${site}/a.ts`, { from: 0, to: 60e6 - 1, onBytes: came });
  await some;
  const taken = process.memoryUsage().arrayBuffers - before;
  net.abort(new Error("over"));
  await assert.rejects(all, /over/);
  assert.ok(taken < 5e6, `${Math.round(taken / 1e6)} MB for the first 1000 bytes`);
});

test("too much is refused as soon as the server says how much it is, and once", async () => {
  serving({ "/a.ts": (req, res) => res.writeHead(200, { "content-length": 2e9 }) && res.write(Buffer.alloc(1000)) });
  await assert.rejects(new Net({ page, pause: 5 }).bytes(`${site}/a.ts`), /too much/);
  assert.equal(requests, 1);
});

test("what is no video is noticed at its beginning", async () => {
  const text = Buffer.from("<html>".repeat(11_000));
  serving({ "/a.mp4": endless(text) });
  for (const type of ["file", "media", "stream"]) {
    sent = 0;
    await refused({ type, url: `${site}/a.mp4`, candidates: [`${site}/a.mp4`], exact: true, ext: ".mp4" }, "errNotVideo");
    assert.ok(sent < 20e6, `${type}: ${Math.round(sent / 1e6)} MB sent`);
  }
});

test("a long beginning of its own is no reason to refuse a file", async () => {
  const video = Buffer.from(await segment({ video: pictures(0, 50) }));
  const gap = box("free", Buffer.alloc(300_000));
  serving({ "/a.mp4": giving(Buffer.concat([gap, video])) });
  const { done, failed } = await ask({ type: "file", url: `${site}/a.mp4`, ext: ".mp4" });
  assert.ok(done, failed && JSON.stringify(failed.error));
});

test("a small file that names the same bytes again and again", async () => {
  const video = Buffer.from(await segment({ video: pictures(0, 2) }));
  const init = video.subarray(0, video.indexOf("moof") - 4);
  const picture = Buffer.alloc(100_000);
  // 300 pictures, each of them all of the media.
  const moof = (at) => {
    const runs = Array.from({ length: 300 }, () => box("trun", u32(0x000301, 1, at, 1000, picture.length)));
    return box("moof", box("mfhd", u32(0, 1)), box("traf", box("tfhd", u32(0x020000, 1)), box("tfdt", u32(0, 0)), ...runs));
  };
  const piece = Buffer.concat([moof(moof(0).length + 8), box("mdat", picture)]);
  serving({
    "/a.mp4": giving(Buffer.concat([init, piece])),
    "/list.m3u8": giving('#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:4,\npiece.m4s\n#EXT-X-ENDLIST\n', "text/plain"),
    "/init.mp4": giving(init),
    "/piece.m4s": giving(piece),
  });
  await refused({ type: "media", candidates: [`${site}/a.mp4`], exact: true, silent: true }, "errDamaged");
  await refused({ type: "stream", url: `${site}/list.m3u8` }, "errDamaged");
});

test("a DASH manifest that stands for more than any video has", async () => {
  const version = (id = "v") => `<Representation id="${id}" bandwidth="1" codecs="avc1.64001e"/>`;
  const mpd = (inside, { attributes = "", start = 'type="static"' } = {}) =>
    `<MPD ${start} mediaPresentationDuration="PT60S"><Period><AdaptationSet mimeType="video/mp4" ${attributes}>${inside}</AdaptationSet></Period></MPD>`;
  const template = (more, runs, scale = 1) => `<SegmentTemplate initialization="i.mp4" timescale="${scale}" ${more}>${runs ? `<SegmentTimeline>${runs}</SegmentTimeline>` : ""}</SegmentTemplate>`;
  const traps = {
    "a number of 500 million digits": mpd(template('media="$Number%0500000000d$.m4s"', '<S t="0" d="1"/>') + version()),
    "numbers that cannot be counted on": mpd(template('media="$Number$.m4s" startNumber="9007199254740992"', '<S t="0" d="1" r="1"/>') + version()),
    "billions of segments": mpd(template('media="$Number$.m4s"', '<S t="0" d="1" r="4000000000"/>') + version()),
    "tiny segments": mpd(template('media="$Number$.m4s" duration="1"', "", 1e6) + version()),
    "segments of no length": mpd(template('media="$Number$.m4s"', '<S t="0" d="0" r="-1"/>') + version()),
    "long addresses": mpd(template(`media="${"a/".repeat(5000)}$Number$.m4s"`, '<S t="0" d="1" r="90000"/>') + version()),
    "a long name, often": mpd(template(`media="${"$RepresentationID$".repeat(1000)}"`, '<S t="0" d="1"/>') + version("x".repeat(1000))),
    "a thousand attributes for each version": mpd(template('media="$Number$.m4s" duration="10"') + version(), { attributes: Array.from({ length: 1000 }, (_, i) => `a${i}=""`).join(" ") }),
    "words that stand for others": `<!DOCTYPE MPD [<!ENTITY a "aaaa">]>${mpd(version())}`,
    "a live stream since 1970, in tiny pieces": mpd(template('media="$Number$.m4s" duration="1"', "", 1e7) + version(), {
      start: 'type="dynamic" availabilityStartTime="1970-01-01T00:00:00Z" timeShiftBufferDepth="PT0.001S"',
    }),
  };
  for (const [name, text] of Object.entries(traps)) {
    serving({ "/m.mpd": giving(text, "application/dash+xml") });
    const from = performance.now();
    const { failed } = await ask({ type: "stream", url: `${site}/m.mpd` });
    assert.equal(failed?.error.key, "errDamaged", `${name}: ${JSON.stringify(failed?.error)}`);
    assert.ok(performance.now() - from < 5000, name);
  }
});
