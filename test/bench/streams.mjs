// Streams for the engine (src/offscreen), and servers that behave badly.
//
// Nearly all of them carry the same clip, cut up in different ways: 12 s, with
// a white picture and a beep at every full second. So it is easy to see whether
// something is missing and whether picture and sound are in step.
//
//   /media/streams/<name>/…     see make() for what each one is
//
// The areas below take a file of /media after the first part of the path:
//
//   /delay/<ms>/<file>          answers every request that much later
//   /stall/<file>               sends a little, then nothing more
//   /silent/<file>              never answers segments
//   /flaky/<file>               503 to the first request of every address
//   /busy/<n>/<file>            429 to more than n requests at a time
//   /status/<code>/<file>       that status instead of segments (manifests are fine)
//   /whole/<file>               does not know ranges
//   /capped/<file>              sends at most 100 kB of what is asked for
//   /live/<id>/<file>           playlists as if the stream had started with the
//                               first request for this id; /live/<id>-end-<s>/
//                               ends after s seconds, -die- stops growing then.
//                               For DASH see liveManifest(). Also, for both:
//                               -lost-<n> segment number n is not there,
//                               -outage-<a>-<b> no server from second a to b,
//                               -gone-<s> no playlist any more after s seconds,
//                               -refused 403 for every segment
//   /endless/<file>             playlists that are complete and do not say so
//   /long/<minutes>/<file>      an fMP4 stream of that length, made of one

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const MARKER = "streams-4"; // another number makes everyone's clips anew
const isPlaylist = (file) => /\.(m3u8|mpd)$/.test(file);

export function makeStreams(media) {
  const dir = path.join(media, "streams");
  if (fs.existsSync(path.join(dir, MARKER))) return;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  make(dir);
  fs.writeFileSync(path.join(dir, MARKER), "");
}

function make(dir) {
  const at = (...parts) => path.join(dir, ...parts);
  const ff = (...args) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args.flat().map(String)], { cwd: dir, maxBuffer: 2 ** 28 });
  const folder = (name) => (fs.mkdirSync(at(name), { recursive: true }), name);
  const read = (...parts) => fs.readFileSync(at(...parts), "utf8");
  const write = (name, text) => fs.writeFileSync(at(name), Array.isArray(text) ? text.join("\n") + "\n" : text);
  const firstTime = (file, kind) =>
    Number(execFileSync("ffprobe", ["-v", "error", "-select_streams", `${kind}:0`, "-show_entries", "packet=pts_time", "-of", "csv=p=0", file], { cwd: dir, encoding: "utf8" }).match(/[\d.]+/)[0]);

  // --- The clips

  const picture = ({ size = "640x360", seconds = 12, base = "testsrc2=" }) => ["-f", "lavfi", "-i", `${base}size=${size}:rate=30:duration=${seconds},drawbox=c=white:t=fill:enable='eq(mod(n,30),0)'`];
  const beep = ({ tone = 1000, seconds = 12 }) => ["-f", "lavfi", "-i", `aevalsrc='if(lt(mod(t,1),0.05),0.8*sin(2*PI*${tone}*t),0)':s=48000:c=stereo:d=${seconds}`];
  const h264 = ["-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-g", "30", "-keyint_min", "30", "-sc_threshold", "0", "-bf", "2", "-threads", "2"];
  const aac = ["-c:a", "aac", "-b:a", "96k"];

  ff(picture({}), beep({}), h264, "-crf", 26, aac, "clip.mp4");
  // The same, but the sound sets in 0.478 s after the picture.
  ff("-i", "clip.mp4", "-itsoffset", "0", "-ss", "0.478", "-i", "clip.mp4", "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-af", "asetpts=PTS+0.478/TB", aac, "late.mp4");
  ff("-i", "clip.mp4", "-vf", "scale=320:180", "-c:a", "copy", h264, "-crf", 30, "small.mp4");
  // An advert: another encoder's idea of H.264, a steady tone.
  ff(picture({ seconds: 4, base: "color=c=red:" }), "-f", "lavfi", "-i", "sine=400:r=48000:d=4", h264, "-profile:v", "baseline", "-bf", 0, "-crf", 30, aac, "-ac", 2, "advert.mp4");
  ff("-i", "clip.mp4", "-c", "copy", "-an", "mute.mp4");

  // --- HLS

  /** Cuts `input` into 2 s segments; `streams`: ffmpeg's -var_stream_map. */
  const hls = (name, input, { type = "mpegts", maps = ["0:v", "0:a"], streams = "v:0,a:0", codec = ["-c", "copy"], more = [] } = {}) => {
    folder(name);
    const ext = type === "fmp4" ? "m4s" : "ts";
    ff("-i", input, maps.flatMap((m) => ["-map", m]), codec, "-f", "hls", "-hls_time", 2, "-hls_playlist_type", "vod", "-hls_segment_type", type, "-hls_fmp4_init_filename", streams.includes(" ") ? "init_%v.mp4" : "init.mp4", "-master_pl_name", "master.m3u8", "-var_stream_map", streams, more, "-hls_segment_filename", `${name}/${more.includes("single_file") ? "all" : "s%v_%03d"}.${ext}`, `${name}/p%v.m3u8`);
  };
  const APART = "v:0,agroup:sound a:0,agroup:sound,default:yes";
  hls("ts", "clip.mp4");
  hls("fmp4", "clip.mp4", { type: "fmp4" });
  hls("apart-ts", "late.mp4", { streams: APART });
  hls("apart", "late.mp4", { type: "fmp4", streams: APART });
  hls("small-ts", "small.mp4");
  hls("advert-ts", "advert.mp4");
  hls("advert-fmp4", "advert.mp4", { type: "fmp4" });
  hls("ranges", "clip.mp4", { type: "fmp4", more: ["-hls_flags", "single_file"] });
  hls("wrap", "clip.mp4", { more: ["-output_ts_offset", 95440] }); // MPEG-TS clocks start over at 95443.7 s
  hls("far", "late.mp4", { type: "fmp4", streams: APART, more: ["-output_ts_offset", 500_000] }); // cut from a long live stream
  ff("-display_rotation", 90, "-i", "clip.mp4", "-c", "copy", "turned.mp4");
  hls("turned", "turned.mp4", { type: "fmp4" });
  // Every third second runs at 10 pictures a second.
  ff("-i", "clip.mp4", "-vf", "select='if(eq(mod(floor(t),3),1),not(mod(n,3)),1)'", "-fps_mode", "vfr", h264, "-force_key_frames", "expr:gte(t,n_forced)", "-crf", 26, "-c:a", "copy", "uneven.mp4");
  hls("uneven", "uneven.mp4", { type: "fmp4" });
  hls("uneven-ts", "uneven.mp4");
  hls("radio", "clip.mp4", { maps: ["0:a"], streams: "a:0" });
  // One picture per segment, or in the last one: MPEG-TS does not say how long it stays.
  ff("-f", "lavfi", "-i", "testsrc2=size=640x360:rate=1/2:duration=12", beep({}), h264, "-g", 1, aac, "slides.mp4");
  hls("slides", "slides.mp4");
  ff(picture({ seconds: 12.03 }), beep({ seconds: 12.03 }), h264, "-crf", 26, aac, "tail.mp4");
  hls("tail", "tail.mp4");
  ff("-i", "clip.mp4", "-map", "0:v", "-map", "0:a", "-c:v", "copy", "-c:a", "libmp3lame", "mp3.mp4");
  hls("mp3", "mp3.mp4");
  // Colours that must not get lost: HD, and HDR with HEVC.
  ff("-i", "clip.mp4", "-vf", "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv", h264, "-crf", 26, "-c:a", "copy", "bt709.mp4");
  hls("bt709", "bt709.mp4");
  ff("-i", "clip.mp4", "-vf", "scale=1280:720,format=yuv420p10le", "-c:v", "libx265", "-preset", "ultrafast", "-x265-params", "log-level=none:keyint=30:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc", "-tag:v", "hvc1", "-c:a", "copy", "hdr.mp4");
  hls("hdr", "hdr.mp4", { type: "fmp4" });

  const segmentsOf = (name, list = "p0.m3u8") => read(name, list).split("\n").filter((l) => l && !l.startsWith("#"));
  const master = (...lines) => ["#EXTM3U", "#EXT-X-VERSION:7", ...lines];
  const media = (...lines) => ["#EXTM3U", "#EXT-X-VERSION:7", "#EXT-X-TARGETDURATION:3", "#EXT-X-PLAYLIST-TYPE:VOD", ...lines, "#EXT-X-ENDLIST"];
  const entries = (name, from = 0, to = Infinity, list) => segmentsOf(name, list).slice(from, to).flatMap((s) => ["#EXTINF:2.0,", `../${name}/${s}`]);

  // Sound as bare AAC frames; when they start is in an ID3 tag.
  folder("packed");
  ff("-i", "late.mp4", "-map", "0:a", "-c", "copy", "-f", "adts", "packed/all.aac");
  {
    const all = fs.readFileSync(at("packed/all.aac"));
    const frames = [];
    for (let i = 0; i < all.length; ) {
      const length = ((all[i + 3] & 3) << 11) | (all[i + 4] << 3) | (all[i + 5] >> 5);
      frames.push(all.subarray(i, i + length));
      i += length;
    }
    const start = firstTime("apart-ts/s1_000.ts", "a");
    const owner = "com.apple.streaming.transportStreamTimestamp\0";
    const perSegment = 94;
    const lines = [];
    for (let n = 0; n * perSegment < frames.length; n++) {
      const clock = Buffer.alloc(8);
      clock.writeBigUInt64BE(BigInt(Math.round((start + (n * perSegment * 1024) / 48000) * 90000)));
      const body = Buffer.concat([Buffer.from(owner, "latin1"), clock]);
      const tag = Buffer.concat([Buffer.from("ID3\x04\0\0\0\0\0", "latin1"), Buffer.from([10 + body.length]), Buffer.from("PRIV\0\0\0", "latin1"), Buffer.from([body.length, 0, 0]), body]);
      const own = frames.slice(n * perSegment, (n + 1) * perSegment);
      fs.writeFileSync(at(`packed/a${n}.aac`), Buffer.concat([tag, ...own]));
      lines.push(`#EXTINF:${((own.length * 1024) / 48000).toFixed(5)},`, `a${n}.aac`);
    }
    write("packed/sound.m3u8", media(...lines));
    write("packed/master.m3u8", master(`#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="a",DEFAULT=YES,URI="sound.m3u8"`, `#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=640x360,CODECS="avc1.64001e,mp4a.40.2",AUDIO="a"`, "../apart-ts/p0.m3u8"));
  }

  // AES-128 with changing keys, with and without an IV, once without padding.
  const encrypt = (data, key, iv, padding = true) => {
    const cipher = crypto.createCipheriv("aes-128-cbc", key, iv).setAutoPadding(padding);
    return Buffer.concat([cipher.update(data), cipher.final()]);
  };
  const sequenceIv = (n) => (Buffer.from(n.toString(16).padStart(32, "0"), "hex"));
  folder("aes");
  {
    const keys = [0, 1].map((n) => crypto.createHash("md5").update(`key ${n}`).digest());
    keys.forEach((key, n) => fs.writeFileSync(at(`aes/${n}.key`), key));
    const iv = Buffer.from("000102030405060708090a0b0c0d0e0f", "hex");
    const lines = [];
    segmentsOf("ts").forEach((s, n) => {
      let data = fs.readFileSync(at("ts", s));
      const own = n % 2 === 1; // an IV of its own
      const bare = n === 2;
      if (bare) data = data.subarray(0, data.length - (data.length % 16));
      fs.writeFileSync(at(`aes/${n}.ts`), encrypt(data, keys[n % 2], own ? iv : sequenceIv(n + 7), !bare));
      lines.push(`#EXT-X-KEY:METHOD=AES-128,URI="${n % 2}.key"${own ? `,IV=0x${iv.toString("hex")}` : ""}`, "#EXTINF:2.0,", `${n}.ts`);
    });
    write("aes/index.m3u8", media("#EXT-X-MEDIA-SEQUENCE:7", ...lines));
    fs.writeFileSync(at("aes/init.mp4"), encrypt(fs.readFileSync(at("fmp4/init.mp4")), keys[0], iv));
    const key = `#EXT-X-KEY:METHOD=AES-128,URI="0.key",IV=0x${iv.toString("hex")}`;
    segmentsOf("fmp4").forEach((s, n) => fs.writeFileSync(at(`aes/${n}.m4s`), encrypt(fs.readFileSync(at("fmp4", s)), keys[0], iv)));
    write("aes/fmp4.m3u8", media(key, `#EXT-X-MAP:URI="init.mp4"`, ...segmentsOf("fmp4").flatMap((_, n) => ["#EXTINF:2.0,", `${n}.m4s`])));
    write("aes/no-key.m3u8", media(`#EXT-X-KEY:METHOD=AES-128,URI="missing.key"`, "#EXTINF:2.0,", "0.ts"));
    write("aes/wrong-key.m3u8", media(`#EXT-X-KEY:METHOD=AES-128,URI="1.key"`, "#EXTINF:2.0,", "0.ts", "#EXTINF:2.0,", "0.ts"));
  }

  // What must be refused.
  folder("locked");
  const locked = (name, key) => write(`locked/${name}.m3u8`, media(key, ...entries("ts")));
  locked("sample-aes", `#EXT-X-KEY:METHOD=SAMPLE-AES,URI="../aes/0.key",IV=0x00000000000000000000000000000001`);
  locked("fairplay", `#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://key",KEYFORMAT="com.apple.streamingkeydelivery",KEYFORMATVERSIONS="1"`);
  locked("widevine", `#EXT-X-KEY:METHOD=SAMPLE-AES-CTR,URI="data:text/plain;base64,AAAA",KEYFORMAT="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"`);
  // Nothing in the playlist says so, but the samples are encrypted.
  ff("-i", "clip.mp4", "-c", "copy", "-movflags", "frag_keyframe+empty_moov+default_base_moof", "-encryption_scheme", "cenc-aes-ctr", "-encryption_key", "76a6c65c5ea762046bd749a2e632ccbb", "-encryption_kid", "a7e61c373e219033c21091fa607bf3b8", "locked/cenc.mp4");
  write("locked/cenc.m3u8", media("#EXTINF:12.0,", "cenc.mp4"));

  // Cut together from pieces whose clocks have nothing to do with each other.
  folder("cuts");
  const CUT = "#EXT-X-DISCONTINUITY";
  const map = (name, file = "init.mp4") => `#EXT-X-MAP:URI="../${name}/${file}"`;
  write("cuts/ts.m3u8", media(...entries("ts", 0, 2), CUT, ...entries("advert-ts"), CUT, ...entries("ts", 4)));
  write("cuts/fmp4.m3u8", media(map("fmp4"), ...entries("fmp4", 0, 2), CUT, map("advert-fmp4"), ...entries("advert-fmp4"), CUT, map("fmp4"), ...entries("fmp4", 4)));
  write("cuts/unmarked.m3u8", media(...entries("ts", 0, 2), ...entries("advert-ts"), ...entries("ts", 4)));
  // An advert that says it is one is left out; a mark without a cut is not an advert.
  write("cuts/advert.m3u8", media(...entries("ts", 0, 2), CUT, "#EXT-X-CUE-OUT:4", ...entries("advert-ts"), CUT, "#EXT-X-CUE-IN", ...entries("ts", 2)));
  write("cuts/cue-only.m3u8", media(...entries("ts", 0, 2), "#EXT-X-CUE-OUT:4", ...entries("ts", 2, 4), "#EXT-X-CUE-IN", ...entries("ts", 4)));
  const apart = (name, list, cut) => media(...(cut ? cut : entries(name, 0, Infinity, list)));
  write("cuts/picture.m3u8", apart(null, null, [map("apart", "init_0.mp4"), ...entries("apart", 0, 2, "p0.m3u8"), CUT, map("far", "init_0.mp4"), ...entries("far", 2, 6, "p0.m3u8")]));
  write("cuts/sound.m3u8", apart(null, null, [map("apart", "init_1.mp4"), ...entries("apart", 0, 2, "p1.m3u8"), CUT, map("far", "init_1.mp4"), ...entries("far", 2, 6, "p1.m3u8")]));
  write("cuts/apart.m3u8", master(`#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="a",DEFAULT=YES,URI="sound.m3u8"`, `#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=640x360,AUDIO="a"`, "picture.m3u8"));

  // Segments that reach a little into the next one.
  folder("overlap");
  for (let n = 0; n < 6; n++) ff("-ss", 2 * n, "-t", 2.1, "-i", "clip.mp4", h264, "-crf", 26, aac, "-output_ts_offset", 10 + 2 * n, "-muxdelay", 0, "-muxpreload", 0, `overlap/${n}.ts`);
  write("overlap/index.m3u8", media(...[0, 1, 2, 3, 4, 5].flatMap((n) => ["#EXTINF:2.0,", `${n}.ts`])));

  // A hole in the sound, and tracks of different lengths.
  folder("holes");
  const withSound = (name, sound) => {
    write(`holes/${name}-sound.m3u8`, sound);
    write(`holes/${name}.m3u8`, master(`#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="a",DEFAULT=YES,URI="${name}-sound.m3u8"`, `#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=640x360,AUDIO="a"`, "../apart/p0.m3u8"));
  };
  const sound = entries("apart", 0, Infinity, "p1.m3u8");
  withSound("gap", media(map("apart", "init_1.mp4"), ...sound.slice(0, 4), "#EXT-X-GAP", ...sound.slice(4)));
  withSound("short", media(map("apart", "init_1.mp4"), ...sound.slice(0, 6)));
  // The manifest names sound, but its segments are the picture's.
  withSound("none", read("apart", "p0.m3u8").replace(/URI="/, 'URI="../apart/').replace(/^(s0_)/gm, "../apart/$1"));

  // Several versions, languages and subtitles.
  folder("choice");
  const tones = { described: 500, english: 1000, french: 1500 };
  for (const [name, tone] of Object.entries(tones)) {
    ff("-f", "lavfi", "-i", `sine=${tone}:r=48000:d=12`, "-ac", 2, aac, `choice/${name}.mp4`);
    hls(`choice/${name}`, `choice/${name}.mp4`, { type: "fmp4", maps: ["0:a"], streams: "a:0" });
  }
  write("choice/text.m3u8", media("#EXTINF:12,", "text.vtt"));
  write("choice/text.vtt", "WEBVTT\n\n00:01.000 --> 00:02.000\nHello\n");
  write(
    "choice/languages.m3u8",
    master(
      `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Described",LANGUAGE="en",AUTOSELECT=YES,CHARACTERISTICS="public.accessibility.describes-video",URI="described/p0.m3u8"`,
      `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Francais",LANGUAGE="fr",AUTOSELECT=YES,URI="french/p0.m3u8"`,
      `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="English",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,URI="english/p0.m3u8"`,
      `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="English",LANGUAGE="en",DEFAULT=YES,URI="text.m3u8"`,
      `#EXT-X-MEDIA:TYPE=CLOSED-CAPTIONS,GROUP-ID="c",NAME="English",INSTREAM-ID="CC1"`,
      `#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=640x360,CODECS="avc1.64001e,mp4a.40.2",AUDIO="a",SUBTITLES="s",CLOSED-CAPTIONS="c"`,
      "../apart/p0.m3u8"
    )
  );
  write("choice/codecs.m3u8", master(`#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=1280x720,CODECS="hvc1.2.4.L93.B0,mp4a.40.2",VIDEO-RANGE=PQ`, "../hdr/p0.m3u8", `#EXT-X-STREAM-INF:BANDWIDTH=200000,RESOLUTION=320x180,CODECS="avc1.64000d,mp4a.40.2"`, "../small-ts/p0.m3u8", `#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=640x360,CODECS="avc1.64001e,mp4a.40.2"`, "../ts/p0.m3u8"));

  // One segment that is not there: in the best version only, or in both.
  folder("dead");
  const dead = (name) => media(...entries(name, 0, 3), "#EXTINF:2.0,", "missing.ts", ...entries(name, 4));
  write("dead/best.m3u8", dead("ts"));
  write("dead/small.m3u8", dead("small-ts"));
  const two = (a, b) => master(`#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=640x360,CODECS="avc1.64001e,mp4a.40.2"`, a, `#EXT-X-STREAM-INF:BANDWIDTH=200000,RESOLUTION=320x180,CODECS="avc1.64000d,mp4a.40.2"`, b);
  write("dead/one.m3u8", two("best.m3u8", "../small-ts/p0.m3u8"));
  write("dead/both.m3u8", two("best.m3u8", "small.m3u8"));
  write("dead/list.m3u8", two("nothing.m3u8", "../small-ts/p0.m3u8"));
  write("dead/empty.m3u8", media());

  // For /live: a minute, so that a recording has something to follow.
  ff(picture({ seconds: 60 }), beep({ seconds: 60 }), h264, "-crf", 32, aac, "minute.mp4");
  ff("-i", "minute.mp4", "-ss", "0.478", "-i", "minute.mp4", "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-af", "asetpts=PTS+0.478/TB", aac, "minute-late.mp4");
  hls("live-ts", "minute.mp4");
  hls("live-apart", "minute-late.mp4", { type: "fmp4", streams: APART });

  // --- DASH

  const dash = (name, input, ...more) => (folder(name), ff("-i", input, "-map", "0:v", "-map", "0:a", "-c", "copy", "-f", "dash", "-seg_duration", 2, "-adaptation_sets", "id=0,streams=v id=1,streams=a", more, `${name}/index.mpd`));
  dash("dash", "late.mp4");
  dash("dash-number", "late.mp4", "-use_timeline", 0);
  dash("dash-list", "late.mp4", "-use_timeline", 0, "-use_template", 0);
  dash("dash-one-file", "late.mp4", "-single_file", 1);
  dash("live-dash", "minute-late.mp4");

  const mpd = (...periods) => `<?xml version="1.0"?>\n<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" xmlns:cenc="urn:mpeg:cenc:2013" type="static" mediaPresentationDuration="PT12S" minBufferTime="PT2S" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011">\n${periods.join("\n")}\n</MPD>\n`;
  const period = (seconds, ...sets) => `<Period duration="PT${seconds}S">${sets.join("\n")}</Period>`;
  const V = `mimeType="video/mp4" codecs="avc1.64001e" width="640" height="360" bandwidth="500000"`;
  const A = `mimeType="audio/mp4" codecs="mp4a.40.2" audioSamplingRate="48000" bandwidth="96000"`;

  // Whole files: with an index of their own (sidx), and only by their address.
  folder("pair");
  const fragmented = ["-c", "copy", "-movflags", "+dash+global_sidx+delay_moov", "-frag_duration", "2000000"];
  ff("-i", "late.mp4", "-map", "0:v", fragmented, "pair/picture.mp4");
  ff("-i", "late.mp4", "-map", "0:a", fragmented, "pair/sound.mp4");
  const indexRange = (file) => {
    const b = fs.readFileSync(at(file));
    let from = 0;
    while (b.toString("latin1", from + 4, from + 8) !== "sidx") from += b.readUInt32BE(from);
    return { init: `0-${from - 1}`, index: `${from}-${from + b.readUInt32BE(from) - 1}` };
  };
  const base = (file) => {
    const { init, index } = indexRange(file);
    return `<BaseURL>../${file}</BaseURL><SegmentBase indexRange="${index}"><Initialization range="${init}"/></SegmentBase>`;
  };
  folder("dash-own");
  write("dash-own/sidx.mpd", mpd(period(12, `<AdaptationSet><Representation id="v" ${V}>${base("pair/picture.mp4")}</Representation></AdaptationSet>`, `<AdaptationSet><Representation id="a" ${A}>${base("pair/sound.mp4")}</Representation></AdaptationSet>`)));
  write("dash-own/files.mpd", mpd(period(12, `<AdaptationSet><Representation id="v" ${V}><BaseURL>../pair/picture.mp4</BaseURL></Representation></AdaptationSet>`, `<AdaptationSet><Representation id="a" ${A}><BaseURL>../pair/sound.mp4</BaseURL></Representation></AdaptationSet>`)));

  // Segments by number, from a folder made by hls(); `offset`: where the
  // period starts in the media's own time.
  const template = (name, stream, { offset = 0, first = 0 } = {}) =>
    `<SegmentTemplate timescale="1000" duration="2000" startNumber="${first}" presentationTimeOffset="${Math.round(offset * 1000)}" initialization="../${name}/init${stream == null ? "" : `_${stream}`}.mp4" media="../${name}/s${stream ?? 0}_$Number%03d$.m4s"/>`;
  const set = (attributes, inner, extra = "") => `<AdaptationSet ${extra}>${inner}<Representation id="${crypto.createHash("md5").update(attributes + inner).digest("hex").slice(0, 6)}" ${attributes}/></AdaptationSet>`;
  // An advert, then the clip from the middle of a long one.
  write("dash-own/periods.mpd", mpd(period(4, set(`${V.replace("avc1.64001e", "avc1.42c01e,mp4a.40.2")}`, template("advert-fmp4", null))), period(12, set(V, template("far", 0, { offset: 500_000 })), set(A, template("far", 1, { offset: 500_000 })))));
  // Picture and sound count from different times; the manifest says so.
  const shift = firstTime("apart/p0.m3u8", "v") - (firstTime("far/p0.m3u8", "v") - 500_000);
  write("dash-own/shifted.mpd", mpd(period(12, set(V, template("apart", 0)), set(A, template("far", 1, { offset: 500_000 - shift })))));
  write(
    "dash-own/choice.mpd",
    mpd(
      period(
        12,
        set(`mimeType="video/mp4" codecs="hvc1.2.4.L93.B0" width="1280" height="720" bandwidth="9000000"`, template("hdr", null)),
        set(V, template("apart", 0)),
        set(A, `<Accessibility schemeIdUri="urn:tva:metadata:cs:AudioPurposeCS:2007" value="1"/><Role schemeIdUri="urn:mpeg:dash:role:2011" value="description"/>${template("choice/described", null)}`, 'lang="en"'),
        set(A, `<Role schemeIdUri="urn:mpeg:dash:role:2011" value="dub"/>${template("choice/french", null)}`, 'lang="fr"'),
        set(A, `<Role schemeIdUri="urn:mpeg:dash:role:2011" value="main"/>${template("choice/english", null)}`, 'lang="en"')
      )
    )
  );
  const protection = `<ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"/>`;
  write("dash-own/locked.mpd", mpd(period(12, `<AdaptationSet>${template("apart", 0)}<Representation id="v" ${V}>${protection}</Representation></AdaptationSet>`, set(A, template("apart", 1)))));

  // --- Plain files

  ff("-i", "clip.mp4", "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", 8, "-b:v", "400k", "-g", 30, "-c:a", "libopus", "clip.webm");
  // Big enough to come in several pieces; the index at the end.
  ff(picture({ size: "1280x720" }), "-f", "lavfi", "-i", "anoisesrc=d=12:a=0.1:r=48000", h264, "-b:v", "6M", "-minrate", "6M", "-maxrate", "6M", "-bufsize", "12M", "-x264-params", "nal-hrd=cbr", aac, "big.mp4");
  // A feed: neighbours of about the same length.
  folder("feed");
  for (const [n, seconds] of [11.2, 12.6].entries()) {
    ff("-i", "clip.mp4", "-t", seconds - 1, "-map", "0:v", "-vf", "hue=h=90", h264, "-crf", 30, "-movflags", "+faststart", `feed/${n}-picture.mp4`);
    ff("-f", "lavfi", "-i", `sine=${300 + 100 * n}:r=48000:d=${seconds - 1}`, aac, `feed/${n}-sound.mp4`);
  }
}

// --- Servers that behave badly ----------------------------------------------

const requested = new Map(); // address -> how often (flaky)
const running = new Map(); // area and number -> requests (busy)
const born = new Map(); // live id -> time of the first request

/** Areas for server.mjs: (req, res, rest of the path, { media, send, wait }). */
export const areas = {
  delay(req, res, [ms, ...rest], { media, send }) {
    setTimeout(() => send(req, res, path.join(media, ...rest)), Number(ms));
  },
  stall(req, res, rest, { media, send }) {
    const file = path.join(media, ...rest);
    if (isPlaylist(file)) return send(req, res, file);
    const size = fs.statSync(file).size;
    res.writeHead(200, { "content-length": size });
    res.write(fs.readFileSync(file).subarray(0, 1000));
  },
  silent(req, res, rest, { media, send }) {
    const file = path.join(media, ...rest);
    if (isPlaylist(file)) send(req, res, file);
  },
  flaky(req, res, rest, { media, send }) {
    const n = (requested.get(req.url) ?? 0) + 1;
    requested.set(req.url, n);
    if (n % 2) return res.writeHead(503).end();
    send(req, res, path.join(media, ...rest));
  },
  busy(req, res, [limit, ...rest], { media, send }) {
    const n = (running.get(limit) ?? 0) + 1;
    if (n > Number(limit)) return res.writeHead(429, { "retry-after": "1" }).end();
    running.set(limit, n);
    res.on("close", () => running.set(limit, running.get(limit) - 1));
    setTimeout(() => send(req, res, path.join(media, ...rest)), 100);
  },
  status(req, res, [code, ...rest], { media, send }) {
    const file = path.join(media, ...rest);
    if (isPlaylist(file)) return send(req, res, file);
    res.writeHead(Number(code)).end("no");
  },
  whole(req, res, rest, { media, send }) {
    delete req.headers.range;
    send(req, res, path.join(media, ...rest), { ranges: false });
  },
  capped(req, res, rest, { media, send }) {
    const file = path.join(media, ...rest);
    const size = fs.statSync(file).size;
    const [, from = "0", to = ""] = req.headers.range?.match(/bytes=(\d+)-(\d*)/) ?? [];
    req.headers.range = `bytes=${from}-${Math.min(Number(from) + 99_999, to ? Number(to) : size - 1)}`;
    send(req, res, file);
  },
  live(req, res, [id, ...rest], { media, send }) {
    const file = path.join(media, ...rest);
    const listed = (Date.now() - (born.get(id) ?? Date.now())) / 1000 + 8; // four segments are there at the start
    const [, from, to] = id.match(/-outage-(\d+)-(\d+)/)?.map(Number) ?? [];
    if (listed - 8 >= from && listed - 8 < to) return req.socket.destroy();
    if (listed - 8 >= Number(id.match(/-gone-(\d+)/)?.[1]) && isPlaylist(file)) return res.writeHead(404).end();
    if (/-refused/.test(id) && !isPlaylist(file)) return res.writeHead(403).end();
    if (Number(id.match(/-lost-(\d+)/)?.[1]) === Number(file.match(/(\d+)\.(ts|m4s)$/)?.[1])) return res.writeHead(404).end();
    if (/\.mpd$/.test(file)) {
      if (!born.has(id)) born.set(id, Date.now());
      return res.writeHead(200, { "content-type": "application/dash+xml", "cache-control": "no-store" }).end(liveManifest(path.dirname(file), id, listed));
    }
    const [, number] = file.match(/chunk-stream\d-(\d+)\.m4s$/) ?? [];
    if (number && /-number/.test(id) && listed < 2 * Number(number) + 0.7) return res.writeHead(404).end();
    if (!/p\d\.m3u8$/.test(file)) return send(req, res, file);
    if (!born.has(id)) born.set(id, Date.now());
    const [, way, seconds] = id.match(/-(end|die)-(\d+)$/) ?? [];
    let age = listed;
    const over = way && age > 8 + Number(seconds);
    if (over) age = 8 + Number(seconds);
    const lines = fs.readFileSync(file, "utf8").split("\n");
    const head = lines.filter((l) => /^#EXT(M3U|-X-VERSION|-X-TARGETDURATION|-X-MAP|-X-INDEPENDENT)/.test(l));
    const all = [];
    for (let i = 0; i < lines.length; i++) if (lines[i].startsWith("#EXTINF")) all.push(lines.slice(i, i + 2));
    const count = Math.min(all.length, Math.floor(age / 2));
    const first = Math.max(0, count - 5);
    const body = [...head, `#EXT-X-MEDIA-SEQUENCE:${first}`, ...all.slice(first, count).flat(), ...(over && way === "end" ? ["#EXT-X-ENDLIST"] : [])];
    res.writeHead(200, { "content-type": "application/vnd.apple.mpegurl", "cache-control": "no-store" }).end(body.join("\n") + "\n");
  },
  endless(req, res, rest, { media, send }) {
    const file = path.join(media, ...rest);
    if (!isPlaylist(file)) return send(req, res, file);
    res.writeHead(200, { "content-type": "application/vnd.apple.mpegurl" }).end(fs.readFileSync(file, "utf8").replace(/#EXT-X-(ENDLIST|PLAYLIST-TYPE.*)\s*/g, ""));
  },
  long(req, res, [minutes, ...rest], { media, send }) {
    const name = rest.at(-1);
    const dir = path.join(media, ...rest.slice(0, -1));
    const [, stream, number] = name.match(/^s(\d)_(\d+)\.m4s$/) ?? [];
    if (/^p\d\.m3u8$/.test(name)) {
      const lines = fs.readFileSync(path.join(dir, name), "utf8").split("\n");
      const head = lines.slice(0, lines.findIndex((l) => l.startsWith("#EXTINF")));
      const count = (Number(minutes) * 60) / 2;
      for (let n = 0; n < count; n++) head.push("#EXTINF:2.000000,", `s${name[1]}_${String(n).padStart(3, "0")}.m4s`);
      return res.writeHead(200, { "content-type": "application/vnd.apple.mpegurl" }).end(head.join("\n") + "\n#EXT-X-ENDLIST\n");
    }
    if (!number) return send(req, res, path.join(dir, name));
    // Segments 1 to 4 over and over, each time 8 s later.
    const n = Number(number);
    const own = n === 0 ? 0 : 1 + ((n - 1) % 4);
    const data = fs.readFileSync(path.join(dir, `s${stream}_${String(own).padStart(3, "0")}.m4s`));
    const box = data.indexOf("tfdt");
    const scale = stream === "0" ? timescale(path.join(dir, "init_0.mp4")) : timescale(path.join(dir, "init_1.mp4"));
    // Whole sound frames, so that no gap opens: 375 frames are 8 s at 48 kHz.
    if (data[box + 4] === 1) data.writeBigUInt64BE(data.readBigUInt64BE(box + 8) + BigInt((n - own) * 2 * scale), box + 8);
    else data.writeUInt32BE(data.readUInt32BE(box + 8) + (n - own) * 2 * scale, box + 8);
    res.writeHead(200, { "content-type": "video/iso.segment", "content-length": data.length }).end(data);
  },
};

// What dash() has cut up: [{ about, scale, segments: [{ t, d, n }] }], picture and sound.
const cutUp = new Map();
function tracksOf(folder) {
  if (!cutUp.has(folder)) {
    const text = fs.readFileSync(path.join(folder, "index.mpd"), "utf8");
    const tracks = [...text.matchAll(/<Representation ([^>]*)>[\s\S]*?timescale="(\d+)"[\s\S]*?<SegmentTimeline>([\s\S]*?)<\/SegmentTimeline>/g)].map(([, about, scale, runs]) => {
      const segments = [];
      let time = 0;
      for (const [, t = time, d, r = 0] of runs.matchAll(/<S (?:t="(\d+)" )?d="(\d+)"(?: r="(\d+)")?/g)) {
        time = Number(t);
        for (let i = 0; i <= Number(r); i++, time += Number(d)) segments.push({ t: time, d: Number(d), n: segments.length + 1 });
      }
      return { about, scale: Number(scale), segments };
    });
    cutUp.set(folder, tracks);
  }
  return cutUp.get(folder);
}

// The manifest of a stream that has been running for `age` seconds, the last
// ten of them still there. What its id says:
//   -odd-<n>    every n-th answer writes all addresses another way
//   -signed     every answer does
//   -zero       no times: every window starts at zero
//   -number     nothing but a number and a length; each segment comes 0.7 s late
//   -cut-<s>    from there on 8 s of another clip, in a period and with a clock of its own
//   -end-<s>    it ends s seconds after the first request, and lists everything then
const answered = new Map(); // live id -> manifests given
function liveManifest(folder, id, age) {
  const say = (word) => Number(id.match(new RegExp(`-${word}-?(\\d*)`))?.[1] || NaN);
  const has = (word) => id.includes(`-${word}`);
  const n = (answered.get(id) ?? 0) + 1;
  answered.set(id, n);
  const over = age > 8 + say("end");
  if (over) age = 8 + say("end");
  const query = has("signed") || n % say("odd") === 0 ? `?v=${n}` : "";
  const cut = say("cut");
  const parts = [{ dir: "live-dash", start: 0, from: 0, to: cut || 60 }, ...(cut ? [{ dir: "dash", start: cut, from: 0, to: 8 }, { dir: "live-dash", start: cut + 8, from: cut, to: 60 }] : [])];
  const periods = parts.map(({ dir, start, from, to }, i) => {
    const sets = tracksOf(path.join(folder, "..", dir)).map(({ about, scale, segments }) => {
      const end = (s) => start - from + (s.t + s.d) / scale;
      const own = segments.filter((s) => s.t >= (from - 0.1) * scale && s.t < (to - 0.1) * scale);
      const there = own.filter((s) => end(s) <= age + 0.001 && (over || end(s) > age - 10));
      if (!there.length) return "";
      const names = `initialization="../${dir}/init-stream$RepresentationID$.m4s${query}" media="../${dir}/chunk-stream$RepresentationID$-$Number%05d$.m4s${query}"`;
      const runs = there.map((s) => `<S ${has("zero") ? "" : `t="${s.t}" `}d="${s.d}"/>`).join("");
      const template = has("number")
        ? `<SegmentTemplate duration="2" startNumber="1" ${names}/>`
        : `<SegmentTemplate timescale="${scale}" presentationTimeOffset="${from * scale}" startNumber="${there[0].n}" ${names}><SegmentTimeline>${runs}</SegmentTimeline></SegmentTemplate>`;
      return `<AdaptationSet><Representation ${about}>${template}</Representation></AdaptationSet>`;
    });
    return sets.join("") && `<Period id="${i}" start="PT${start}S">${sets.join("")}</Period>`;
  });
  const type = over
    ? `type="static" mediaPresentationDuration="PT${age}S"`
    : `type="dynamic" minimumUpdatePeriod="PT2S" timeShiftBufferDepth="PT10S" availabilityStartTime="${new Date(born.get(id) - 8000).toISOString()}"`;
  return `<?xml version="1.0"?>\n<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" profiles="urn:mpeg:dash:profile:isoff-live:2011" ${type}>${periods.join("")}</MPD>`;
}

const timescales = new Map();
function timescale(init) {
  if (!timescales.has(init)) {
    const b = fs.readFileSync(init);
    const box = b.indexOf("mdhd");
    timescales.set(init, b[box + 4] === 1 ? b.readUInt32BE(box + 24) : b.readUInt32BE(box + 16));
  }
  return timescales.get(init);
}
