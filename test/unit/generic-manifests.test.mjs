// Reading manifests without a DOM parser (extension/manifests.js).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { namedSound, parseManifest, sameStream } from "../../extension/manifests.js";

const at = "https://cdn.example/films/abc/master.m3u8?token=1";
const piece = (from, to) => ({ from, to });

describe("HLS", () => {
  test("a master: its playlists, sizes and no length of its own", () => {
    const m = parseManifest(
      at,
      `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="English, stereo",URI="audio/en.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2",AUDIO="a"
360.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2",AUDIO="a"

/films/abc/720.m3u8?x=1
#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=1,URI="iframes.m3u8"
`
    );
    assert.equal(m.type, "HLS");
    assert.equal(m.master, true);
    assert.deepEqual(m.levels, [720, 360]);
    assert.equal(m.duration, null);
    assert.deepEqual(m.children, [
      { url: "https://cdn.example/films/abc/audio/en.m3u8", video: false },
      { url: "https://cdn.example/films/abc/360.m3u8", video: true },
      { url: "https://cdn.example/films/abc/720.m3u8?x=1", video: true },
    ]);
  });

  test("a finished playlist: length and which piece holds which seconds", () => {
    const m = parseManifest(
      "https://cdn.example/a/720.m3u8",
      `#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.004,\nseg0.ts?t=9\n#EXTINF:4.004,title\nseg1.ts?t=9\n#EXTINF:1.5,\nhttps://other.example/seg2.ts\n#EXT-X-ENDLIST\n`
    );
    assert.equal(m.live, false);
    assert.ok(Math.abs(m.duration - 9.508) < 1e-9);
    assert.equal(m.slop, 0);
    assert.deepEqual(m.pieces.map((p) => p.url), ["https://cdn.example/a/seg0.ts", "https://cdn.example/a/seg1.ts", "https://other.example/seg2.ts"]);
    assert.ok(Math.abs(m.pieces[2].from - 8.008) < 1e-9);
  });

  test("rounded lengths are off by up to half a second each", () => {
    const m = parseManifest(at, "#EXTM3U\n#EXTINF:10,\na.ts\n#EXTINF:10,\nb.ts\n#EXTINF:4,\nc.ts\n#EXT-X-ENDLIST");
    assert.equal(m.duration, 24);
    assert.equal(m.slop, 1.5);
    // "10.000" is meant as it is written, however round it is.
    assert.equal(parseManifest(at, "#EXTM3U\n#EXTINF:10.000,\na.ts\n#EXTINF:10.000,\nb.ts\n#EXT-X-ENDLIST").slop, 0);
    // One piece that is a second long by chance does not make the others rounded.
    assert.equal(parseManifest(at, "#EXTM3U\n#EXTINF:9.6,\na.ts\n#EXTINF:1,\nb.ts\n#EXT-X-ENDLIST").slop, 0);
  });

  test("what tells one playlist from another: its longest piece, and the whole address of its first", () => {
    const { step, opening, pieces } = parseManifest(at, "#EXTM3U\n#EXTINF:4.0,\np.ts?video=7&n=0\n#EXTINF:6.5,\np.ts?video=7&n=1\n");
    assert.deepEqual([step, opening], [6.5, "https://cdn.example/films/abc/p.ts?video=7&n=0"]);
    assert.equal(pieces[0].url, "https://cdn.example/films/abc/p.ts");
  });

  test("byte ranges: the address does not tell which part", () => {
    const m = parseManifest(at, "#EXTM3U\n#EXTINF:2.0,\n#EXT-X-BYTERANGE:100@0\nall.ts\n#EXTINF:2.0,\n#EXT-X-BYTERANGE:100@100\nall.ts\n#EXT-X-ENDLIST");
    assert.equal(m.duration, 4);
    assert.deepEqual(m.pieces, []);
  });

  test("live, and finished without an end mark", () => {
    const body = "#EXTINF:2.0,\na.ts\n";
    assert.equal(parseManifest(at, `#EXTM3U\n${body}`).live, true);
    assert.equal(parseManifest(at, `#EXTM3U\n#EXT-X-PLAYLIST-TYPE:EVENT\n${body}`).live, true);
    assert.equal(parseManifest(at, `#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n${body}`).live, false);
    assert.equal(parseManifest(at, `#EXTM3U\n${body}#EXT-X-ENDLIST`).live, false);
  });

  test("a key anybody can fetch is not protection, a DRM system is", () => {
    const body = "#EXTINF:2.0,\na.ts\n#EXT-X-ENDLIST";
    const read = (key) => (({ drm, aes }) => ({ drm, aes }))(parseManifest(at, `#EXTM3U\n${key}\n${body}`));
    assert.deepEqual(read('#EXT-X-KEY:METHOD=AES-128,URI="k.key"'), { drm: false, aes: true });
    assert.deepEqual(read('#EXT-X-KEY:METHOD=AES-128,URI="k.key",KEYFORMAT="identity"'), { drm: false, aes: true });
    assert.deepEqual(read("#EXT-X-KEY:METHOD=NONE"), { drm: false, aes: false });
    assert.deepEqual(read('#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://x",KEYFORMAT="com.apple.streamingkeydelivery"'), { drm: true, aes: false });
    assert.deepEqual(read('#EXT-X-KEY:METHOD=SAMPLE-AES-CTR,URI="data:text/plain;base64,AA",KEYFORMAT="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"'), { drm: true, aes: false });
  });

  test("Windows line ends and a missing text", () => {
    assert.equal(parseManifest(at, "#EXTM3U\r\n#EXTINF:3.5,\r\na.ts\r\n#EXT-X-ENDLIST\r\n").pieces[0].url, "https://cdn.example/films/abc/a.ts");
    const none = parseManifest(at, null);
    assert.equal(none.unknown, true);
    assert.equal(none.type, "HLS");
    assert.equal(parseManifest("https://x.example/a.mpd?x", null).type, "DASH");
  });
});

describe("DASH", () => {
  const mpd = (attributes, inside) => `<?xml version="1.0" encoding="utf-8"?>\n<!-- made by <x> -->\n<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" ${attributes}>${inside}</MPD>`;
  const url = "https://cdn.example/v/stream.mpd?sig=a";

  test("length, sizes and numbered pieces", () => {
    const m = parseManifest(
      url,
      mpd(
        'type="static" mediaPresentationDuration="PT1H2M3.5S"',
        `<Period><AdaptationSet mimeType="video/mp4"><SegmentTemplate media="$RepresentationID$/s-$Number%05d$.m4s" startNumber="1" timescale="1000" duration="4000"/>
          <Representation id="hi" width="1920" height="1080" bandwidth="5000000"/><Representation id="lo" width="640" height="360" bandwidth="500000"/></AdaptationSet>
         <AdaptationSet mimeType="audio/mp4"><Representation id="a" bandwidth="128000"/></AdaptationSet></Period>`
      )
    );
    assert.equal(m.type, "DASH");
    assert.equal(m.duration, 3723.5);
    assert.equal(m.live, false);
    assert.deepEqual(m.levels, [1080, 360]);
    const [hi, lo] = m.pieces;
    const found = "https://cdn.example/v/hi/s-00003.m4s".match(hi.match);
    assert.deepEqual(hi.at(found.groups), piece(8, 12));
    assert.equal("https://cdn.example/v/hi/s-00003.m4s".match(lo.match), null);
  });

  test("pieces named by time, with repeats", () => {
    const m = parseManifest(
      url,
      mpd(
        'mediaPresentationDuration="PT20S"',
        `<BaseURL>https://media.example/x/</BaseURL><Period><AdaptationSet contentType="video"><SegmentTemplate timescale="100" media="v_$Time$.m4s"><SegmentTimeline><S t="0" d="400" r="2"/><S d="800"/></SegmentTimeline></SegmentTemplate>
          <Representation id="1" width="640" height="360"/></AdaptationSet></Period>`
      )
    );
    const [rep] = m.pieces;
    const at = (address) => (({ from, to }) => ({ from, to }))(rep.at(address.match(rep.match).groups));
    assert.deepEqual(at("https://media.example/x/v_800.m4s"), piece(8, 12));
    assert.deepEqual(at("https://media.example/x/v_1200.m4s"), piece(12, 20));
  });

  test("several periods add up; a finished broadcast is not live", () => {
    const period = (a) => `<Period ${a}><AdaptationSet mimeType="video/mp4"><Representation id="1" width="640" height="360"/></AdaptationSet></Period>`;
    assert.equal(parseManifest(url, mpd("", period('duration="PT10S"') + period('duration="PT1M"'))).duration, 70);
    assert.equal(parseManifest(url, mpd('type="dynamic" availabilityStartTime="2026-01-01T00:00:00Z"', period(""))).live, true);
    assert.equal(parseManifest(url, mpd('type="dynamic" mediaPresentationDuration="PT30S"', period(""))).live, false);
    // What a live one lists is not how long it is.
    assert.equal(parseManifest(url, mpd('type="dynamic"', period('duration="PT10S"'))).duration, null);
  });

  test("sound without a picture", () => {
    const set = (type) => `<AdaptationSet mimeType="${type}/mp4"><Representation id="1"/></AdaptationSet>`;
    const sound = (...types) => parseManifest(url, mpd('mediaPresentationDuration="PT9S"', `<Period>${types.map(set).join("")}</Period>`)).sound;
    assert.deepEqual([sound("audio"), sound("video", "audio"), sound("video")], [true, false, false]);
  });

  test("protected only when every video track is", () => {
    const set = (inside) => `<AdaptationSet mimeType="video/mp4">${inside}<Representation id="1" width="640" height="360"/></AdaptationSet>`;
    const lock = '<ContentProtection schemeIdUri="urn:mpeg:dash:mp4protection:2011" value="cenc"/>';
    assert.equal(parseManifest(url, mpd('mediaPresentationDuration="PT9S"', `<Period>${set(lock)}</Period>`)).drm, true);
    assert.equal(parseManifest(url, mpd('mediaPresentationDuration="PT9S"', `<Period>${set(lock)}${set("")}</Period>`)).drm, false);
    assert.equal(parseManifest(url, mpd('mediaPresentationDuration="PT9S"', `<Period>${set("")}</Period>`)).drm, false);
  });

  test("namespaces, entities and CDATA", () => {
    const m = parseManifest(
      url,
      `<ns:MPD xmlns:ns="urn:mpeg:dash:schema:mpd:2011" mediaPresentationDuration='PT8S'><ns:Period><ns:BaseURL><![CDATA[https://m.example/a/]]></ns:BaseURL><ns:AdaptationSet contentType="video"><ns:SegmentTemplate media="s$Number$.m4s?a=1&amp;b=2" duration="2"/><ns:Representation id="v" height="360" width="640"/></ns:AdaptationSet></ns:Period></ns:MPD>`
    );
    assert.equal(m.duration, 8);
    assert.ok(m.pieces[0].match.test("https://m.example/a/s1.m4s"));
  });
});

describe("the files ffmpeg makes for the bench", () => {
  const media = path.resolve(import.meta.dirname, "../../.test/media");
  const has = fs.existsSync(path.join(media, "done"));
  test("HLS", { skip: !has }, () => {
    const master = parseManifest("http://x/hls/master.m3u8", fs.readFileSync(path.join(media, "hls/master.m3u8"), "utf8"));
    assert.deepEqual([master.master, master.levels], [true, [480, 240]]);
    const v0 = parseManifest(master.children[0].url, fs.readFileSync(path.join(media, "hls/v0.m3u8"), "utf8"));
    assert.ok(Math.abs(v0.duration - 12) < 0.2, String(v0.duration));
  });
  test("DASH", { skip: !has }, () => {
    const m = parseManifest("http://x/dash/index.mpd", fs.readFileSync(path.join(media, "dash/index.mpd"), "utf8"));
    assert.deepEqual([m.live, m.drm, m.levels], [false, false, [720, 360]]);
    assert.ok(Math.abs(m.duration - 8) < 0.2, String(m.duration));
    assert.equal(m.pieces.length, 2);
  });
});

describe("the same stream under another address", () => {
  const same = (a, b) => sameStream(`https://x.example/${a}`, `https://x.example/${b}`);
  test("new tokens", () => {
    assert.ok(same("a/m.m3u8?token=1&expires=2", "a/m.m3u8?token=3&expires=4"));
    assert.ok(same("a/m.m3u8", "a/m.m3u8?_t=17"));
    assert.ok(same("a/m.m3u8?_HLS_msn=4&_HLS_part=1", "a/m.m3u8?_HLS_msn=5&_HLS_part=0"));
    assert.ok(same("a/m.m3u8?X-Amz-Date=1&X-Amz-Signature=2", "a/m.m3u8?X-Amz-Date=3&X-Amz-Signature=4"));
  });
  test("other videos behind one path", () => {
    assert.ok(!same("play.m3u8?id=1", "play.m3u8?id=2"));
    assert.ok(!same("play.m3u8?v=abc&token=1", "play.m3u8?v=def&token=1"));
    assert.ok(!same("a/m.m3u8", "b/m.m3u8"));
  });
  test("short names that are a token here and the film there", () => {
    assert.ok(!same("play.m3u8?s=1&e=3", "play.m3u8?s=1&e=4")); // season and episode
    assert.ok(!same("play.m3u8?hash=ab12", "play.m3u8?hash=cd34"));
    assert.ok(!same("play.m3u8?hash=0123456789abcdef0123", "play.m3u8?hash=fedcba98765432103210")); // no time next to it
    assert.ok(same("m.m3u8?e=1766650000", "m.m3u8?e=1766653600"));
    assert.ok(same("m.m3u8?st=Zk3Jx81QmLp0aTbc&e=1766650000", "m.m3u8?st=r9Vw2KdNn4Yh7Uqe&e=1766653600"));
    assert.ok(!same("m.m3u8?h=7&e=1766650000", "m.m3u8?h=8&e=1766653600"));
  });
});

test("which playlists are a film's sound, by their names", () => {
  const sound = (path) => namedSound(`https://x.example/${path}`);
  for (const path of ["v/77/audio/en/playlist.m3u8", "v/77/audio_en.m3u8", "v/77/audio.m3u8?t=720p", "v/77/audio0/index.m3u8"]) assert.ok(sound(path), path);
  for (const path of ["v/77/audio-video/720p.m3u8", "audiobook/77/film/index.m3u8", "v/77/video_audio.m3u8", "v/77/index.m3u8?audio=1", "claudio/77.m3u8"]) assert.ok(!sound(path), path);
});

test("picture formats: what is saved by default is the biggest H.264 size", () => {
  const line = (w, h, codecs) => `#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=${w}x${h}${codecs ? `,CODECS="${codecs}"` : ""}\n${h}-${codecs?.slice(0, 4)}.m3u8\n`;
  const of = (...lines) => parseManifest("https://x.example/m.m3u8", `#EXTM3U\n${lines.join("")}`);
  const mixed = of(line(3840, 2160, "av01.0.12M.08,mp4a.40.2"), line(1920, 1080, "avc1.640028,mp4a.40.2"), line(1280, 720, "avc1.64001f,mp4a.40.2"));
  assert.deepEqual([mixed.formats, mixed.levels, mixed.lines], [["av1", "avc"], [2160, 1080, 720], 1080]);
  const silent = of(line(1280, 720));
  assert.deepEqual([silent.formats, silent.lines], [[], 720]);
  const hevc = of(line(1280, 720, "hvc1.1.6.L93.B0"));
  assert.deepEqual([hevc.formats, hevc.lines], [["hevc"], 720]);
  const dash = parseManifest("https://x.example/m.mpd", '<MPD type="static" mediaPresentationDuration="PT10S"><Period><AdaptationSet mimeType="video/webm" codecs="vp09.00.51.08"><Representation id="1" width="3840" height="2160"/></AdaptationSet><AdaptationSet mimeType="video/mp4"><Representation id="2" codecs="avc1.640028" width="1920" height="1080"/></AdaptationSet></Period></MPD>');
  assert.deepEqual([dash.formats, dash.levels, dash.lines], [["vp9", "avc"], [2160, 1080], 1080]);
});

test("a playlist of .ts files is H.264, one of subtitles is no film", () => {
  const list = (ending) => parseManifest("https://x.example/m.m3u8", `#EXTM3U\n#EXTINF:4,\na.${ending}\n#EXTINF:4,\nb.${ending}?x=1\n#EXT-X-ENDLIST\n`);
  assert.deepEqual([list("ts").formats, list("m4s").formats, list("vtt").aside, list("ts").aside], [["avc"], [], true, false]);
  // Nor are the pictures for the seek bar; and sound alone is none that is seen.
  assert.deepEqual([list("jpg").aside, list("aac").aside, list("aac").sound, list("ts").sound], [true, false, true, false]);
  assert.equal(parseManifest("https://x.example/i.m3u8", "#EXTM3U\n#EXT-X-I-FRAMES-ONLY\n#EXTINF:4,\n#EXT-X-BYTERANGE:10@0\na.ts\n#EXT-X-ENDLIST\n").aside, true);
});
