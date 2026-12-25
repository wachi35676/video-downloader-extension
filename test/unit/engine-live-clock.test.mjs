import assert from "node:assert/strict";
import http from "node:http";
import test, { after, before } from "node:test";
import { parseHls } from "../../src/offscreen/hls.js";
import { dateLine, onOneClock, redate } from "../../src/offscreen/live-clock.js";
import { Net } from "../../src/offscreen/net.js";
import { FPS, FRAME, pictures, segment, sounds } from "./engine-media.mjs";

const files = new Map(); // path -> bytes or text
let server;
let site;
before(async () => {
  server = http.createServer((req, res) => (files.has(req.url) ? res.end(files.get(req.url)) : res.writeHead(404).end()));
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  site = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

// A playlist from [[number, start on the media's clock, a cut before it]].
async function playlist(kind, first, segments) {
  const lines = ["#EXTM3U", "#EXT-X-TARGETDURATION:2", `#EXT-X-MEDIA-SEQUENCE:${first}`];
  for (const [n, start, cut] of segments) {
    if (cut) lines.push("#EXT-X-DISCONTINUITY");
    lines.push(`#EXT-X-PROGRAM-DATE-TIME:2026-12-25T10:00:00Z`, "#EXTINF:2,", `${kind}${n}.mp4`);
    files.set(`/${kind}${n}.mp4`, await segment(kind === "p" ? { video: pictures(start, 5) } : { audio: sounds(start, 5) }));
  }
  files.set(`/${kind}.m3u8`, lines.join("\n"));
  return { url: `${site}/${kind}.m3u8`, text: lines.join("\n"), segments: parseHls(lines.join("\n"), `${site}/${kind}.m3u8`).all };
}

// { file name -> seconds on our clock }, for those that got a date.
function dated(text) {
  const out = {};
  let date = null;
  for (const line of text.split("\n")) {
    if (line.startsWith("#EXT-X-PROGRAM-DATE-TIME:")) date = Date.parse(line.slice(25)) / 1000 - Date.parse(dateLine(0).slice(25)) / 1000;
    else if (line && !line.startsWith("#")) {
      if (date != null) out[line] = Math.round(date * 1000) / 1000;
      date = null;
    }
  }
  return out;
}
const job = () => new Net({ page: site, pause: 5 });

test("dates of ours in place of the server's", () => {
  const text = redate("#EXTM3U\r\n#EXT-X-MEDIA-SEQUENCE:7\r\n#EXT-X-PROGRAM-DATE-TIME:2026-12-25T10:00:00Z\r\n#EXTINF:2,\r\na\r\n\r\n#EXTINF:2,\r\nb\r\n", new Map([[8, 1.5]]));
  assert.equal(text, `#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:7\n#EXTINF:2,\na\n${dateLine(1.5)}\n#EXTINF:2,\nb\n`);
});

test("picture and sound get the places their own times give them", async () => {
  const lists = { picture: await playlist("p", 10, [[10, 500], [11, 502]]), sound: await playlist("s", 31, [[31, 498.48], [32, 500.48]]) };
  const onClock = onOneClock(job(), lists);
  const now = (kind) => {
    const text = files.get(`/${kind[0]}.m3u8`);
    return onClock(kind, { text, segments: parseHls(text, site).all });
  };
  assert.deepEqual(dated(await now("picture")), { "p10.mp4": 500 });
  assert.deepEqual(dated(await now("sound")), { "s31.mp4": 498.48 });

  // What follows on needs no date.
  await playlist("p", 11, [[11, 502], [12, 504]]);
  assert.deepEqual(dated(await now("picture")), {});
  // Segments were missed: the hole stays, for both alike.
  await playlist("p", 15, [[15, 510]]);
  await playlist("s", 35, [[35, 506.48]]);
  assert.deepEqual(dated(await now("picture")), { "p15.mp4": 510 });
  assert.deepEqual(dated(await now("sound")), { "s35.mp4": 506.48 });
  // A cut: a new clock, which goes right behind, the same for both.
  await playlist("p", 16, [[16, 3, true], [17, 5]]);
  await playlist("s", 36, [[36, 508.48], [37, 510.48], [38, 3.2, true]]);
  assert.deepEqual(dated(await now("picture")), { "p16.mp4": 512 });
  assert.deepEqual(dated(await now("sound")), { "s38.mp4": 512.2 });
});

test("lists that share no clock, or cannot be read, stay as they are", async () => {
  const lists = { picture: await playlist("p", 0, [[0, 9000]]), sound: await playlist("s", 0, [[0, 0]]) };
  assert.equal(await onOneClock(job(), lists)("picture", lists.picture), lists.picture.text);
  files.delete("/s0.mp4");
  assert.equal(await onOneClock(job(), lists)("sound", lists.sound), lists.sound.text);
});
