import assert from "node:assert/strict";
import test from "node:test";
import { isHls, lockedWith, parseHls, sequenceIv } from "../../src/offscreen/hls.js";

const parse = (lines, url = "https://cdn.test/a/list.m3u8?token=1", variables) => parseHls(["#EXTM3U", ...lines].join("\n"), url, variables);
const VOD = "#EXT-X-ENDLIST";

test("what is a playlist", () => {
  assert.ok(isHls("#EXTM3U\n"));
  assert.ok(isHls("\uFEFF\r\n #EXTM3U"));
  assert.ok(!isHls("<html>#EXTM3U"));
});

test("segments: addresses, times, sequence numbers", () => {
  const { segments, live } = parse(["#EXT-X-MEDIA-SEQUENCE:5", "#EXTINF:2.5,title, with comma", "s1.ts?x=1", "", "#EXTINF:3", "/root/s2.ts", VOD]);
  assert.equal(live, false);
  assert.deepEqual(
    segments.map((s) => [s.url, s.start, s.duration, s.sequence, s.offset, s.length]),
    [
      ["https://cdn.test/a/s1.ts?x=1", 0, 2.5, 5, 0, null],
      ["https://cdn.test/root/s2.ts", 2.5, 3, 6, 0, null],
    ]
  );
});

test("live unless it says that it is over", () => {
  assert.equal(parse(["#EXTINF:2,", "a.ts"]).live, true);
  assert.equal(parse(["#EXT-X-PLAYLIST-TYPE:EVENT", "#EXTINF:2,", "a.ts"]).live, true);
  assert.equal(parse(["#EXT-X-PLAYLIST-TYPE:VOD", "#EXTINF:2,", "a.ts"]).live, false);
});

test("byte ranges go on where the last one of the same file ended", () => {
  const { segments } = parse(["#EXT-X-MAP:URI=\"all.mp4\",BYTERANGE=\"100@0\"", "#EXTINF:2,", "#EXT-X-BYTERANGE:50@100", "all.mp4", "#EXTINF:2,", "#EXT-X-BYTERANGE:60", "all.mp4", "#EXTINF:2,", "#EXT-X-BYTERANGE:70", "other.mp4", VOD]);
  assert.deepEqual(segments.map((s) => [s.offset, s.length]), [[100, 50], [150, 60], [0, 70]]);
  assert.deepEqual([segments[0].map.offset, segments[0].map.length], [0, 100]);
});

test("discontinuities start a new part", () => {
  const { segments } = parse(["#EXT-X-DISCONTINUITY-SEQUENCE:3", "#EXTINF:2,", "a.ts", "#EXT-X-DISCONTINUITY", "#EXTINF:2,", "b.ts", "#EXTINF:2,", "c.ts", VOD]);
  assert.deepEqual(segments.map((s) => s.part), [3, 4, 4]);
});

test("keys: the sequence number is the IV when none is given, and NONE ends it", () => {
  const { segments } = parse(["#EXT-X-MEDIA-SEQUENCE:258", '#EXT-X-KEY:METHOD=AES-128,URI="k"', "#EXTINF:2,", "a.ts", '#EXT-X-KEY:METHOD=AES-128,URI="k2",IV=0x0F', "#EXTINF:2,", "b.ts", "#EXT-X-KEY:METHOD=NONE", "#EXTINF:2,", "c.ts", VOD]);
  assert.deepEqual(segments[0].key.iv, sequenceIv(258));
  assert.deepEqual([...segments[0].key.iv].slice(-2), [1, 2]);
  assert.equal(segments[1].key.iv[15], 15);
  assert.equal(segments[2].key, null);
  assert.equal(lockedWith(segments), null);
});

test("locks that are not opened here", () => {
  const locked = (key) => lockedWith(parse([key, "#EXTINF:2,", "a.ts", VOD]).segments)?.method;
  assert.equal(locked('#EXT-X-KEY:METHOD=SAMPLE-AES,URI="k"'), "SAMPLE-AES");
  assert.equal(locked('#EXT-X-KEY:METHOD=AES-128,URI="skd://k",KEYFORMAT="com.apple.streamingkeydelivery"'), "AES-128");
  // The same key for several systems: one of them is open.
  assert.equal(locked('#EXT-X-KEY:METHOD=AES-128,URI="skd://k",KEYFORMAT="com.apple.streamingkeydelivery"\n#EXT-X-KEY:METHOD=AES-128,URI="k"'), undefined);
});

test("adverts: said outright, or cut in and out; a mark alone is none", () => {
  const list = (...lines) => parse([...lines, VOD]);
  const names = ({ segments }) => segments.map((s) => s.url.at(-4)).join("");
  const cut = "#EXT-X-DISCONTINUITY";
  const seg = (name) => ["#EXTINF:2,", `${name}.ts`];
  const stitched = list(...seg("a"), cut, "#EXT-X-CUE-OUT:4", ...seg("x"), "#EXT-X-CUE-OUT-CONT:2/4", ...seg("y"), cut, "#EXT-X-CUE-IN", ...seg("b"));
  assert.equal(names(stitched), "ab");
  assert.deepEqual([...stitched.skipped], [1]);
  assert.equal(stitched.segments[1].start, 2, "times without the advert");
  assert.equal(names(list(...seg("a"), "#EXT-X-CUE-OUT:4", ...seg("x"), "#EXT-X-CUE-IN", ...seg("b"))), "axb");
  assert.equal(names(list("#EXT-X-CUE-OUT:4", ...seg("x"), cut, "#EXT-X-CUE-IN", ...seg("b"))), "b");
  assert.equal(names(list(...seg("a"), "#UPLYNK-SEGMENT:abc,00,ad", ...seg("x"), "#UPLYNK-SEGMENT:abc,00,segment", ...seg("b"))), "ab");
});

test("a gap is no segment, and what comes after keeps its place", () => {
  const { segments } = parse(["#EXTINF:2,", "a.ts", "#EXT-X-GAP", "#EXTINF:2,", "b.ts", "#EXTINF:2,", "c.ts", VOD]);
  assert.deepEqual(segments.map((s) => [s.url.at(-4), s.sequence]), [["a", 0], ["c", 2]]);
});

test("master: versions and sound, subtitles left out", () => {
  const master = parse([
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="English, US",LANGUAGE="en",DEFAULT=YES,URI="en.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="In the picture"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="English",URI="sub.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=2000,AVERAGE-BANDWIDTH=1500,RESOLUTION=1280x720,FRAME-RATE=29.97,CODECS="avc1.64001f,mp4a.40.2",AUDIO="a",SUBTITLES="s"',
    "720.m3u8",
    '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=100,URI="i.m3u8"',
    "#EXT-X-STREAM-INF:BANDWIDTH=3000,VIDEO-RANGE=PQ",
    "hdr.m3u8",
  ]);
  assert.equal(master.segments, undefined);
  assert.deepEqual(master.variants.map((v) => [v.url, v.bandwidth, v.width, v.height, v.hdr, v.sound]), [
    ["https://cdn.test/a/720.m3u8", 1500, 1280, 720, false, "a"],
    ["https://cdn.test/a/hdr.m3u8", 3000, null, null, true, null],
  ]);
  assert.deepEqual([...master.sounds.keys()], ["a"]);
  assert.deepEqual(master.sounds.get("a").map((s) => [s.name, s.url, s.standard]), [
    ["English, US", "https://cdn.test/a/en.m3u8", true],
    ["In the picture", null, false],
  ]);
});

test("variables: defined, taken from the address, handed down", () => {
  const master = parse(['#EXT-X-DEFINE:NAME="host",VALUE="https://b.test"', '#EXT-X-DEFINE:QUERYPARAM="token"', "#EXT-X-STREAM-INF:BANDWIDTH=1", "{$host}/v.m3u8?t={$token}"]);
  assert.equal(master.variants[0].url, "https://b.test/v.m3u8?t=1");
  const list = parse(['#EXT-X-DEFINE:IMPORT="host"', "#EXTINF:2,", "{$host}/s.ts", VOD], "https://b.test/v.m3u8", master.variables);
  assert.equal(list.segments[0].url, "https://b.test/s.ts");
});
