// The engine without a browser: every stream of the bench, servers that behave
// badly, the other kinds of job, live streams, and files that are made to keep
// a reader busy. ffmpeg says what is in the results. Takes a few minutes; what
// only a browser can show is in engine.mjs.
//
//   node test/e2e/engine-streams.mjs [part of a name…]

import fs from "node:fs";
import path from "node:path";
import { beeps, boxes, flashes, pictures, pitch, probe } from "../bench/look.mjs";
import { MEDIA, serve } from "../bench/server.mjs";
import { answers, ask, files, revoke } from "../unit/engine-rig.mjs";

const { jobs } = await import("../../src/offscreen/jobs.js");
const site = await serve(0, { streams: true });
const own = path.join(MEDIA, "hostile");
makeHostile(own);

const S = (file) => `${site.url}/media/streams/${file}`;
const at = (area, file) => `${site.url}/${area}/streams/${file}`;
const stream = (url, more) => ({ type: "stream", url, ...more });
const media = (candidates, more) => ({ type: "media", candidates, exact: true, ...more });
const file = (url) => ({ type: "file", url, ext: ".mp4" });
const hostile = (name) => (name.endsWith(".m3u8") ? stream(`${site.url}/media/hostile/${name}`) : media([`${site.url}/media/hostile/${name}`]));
const live = (name, id) => stream(`${site.url}/live/${Date.now()}${id}/streams/${name}/master.m3u8`);
const liveDash = (id) => stream(`${site.url}/live/${Date.now()}${id}/streams/live-dash/index.mpd`);
const audioOnly = { quality: { audioOnly: true } };

const upTo = (n, from = 0) => Array.from({ length: n - from }, (_, i) => i + from);
// What the file has to be, unless a case says something else: the whole clip,
// every picture untouched, a flash and a beep at each full second.
const CLIP = { seconds: 12, picture: "h264", count: 360, same: true, sound: "aac", flashes: upTo(12), beeps: upTo(12), ext: ".mp4", boxes: "ftyp,moov,mdat", silent: false, lesser: undefined };
const late = { beeps: upTo(12, 1) }; // its sound sets in after 0.46 s
const other = { same: false }; // pictures that are not the clip's own
const advert = { ...other, beeps: [0, 1, 2, 3, 4, 9, 10, 11] }; // a steady tone in the middle
const lower = { ...other, lesser: 180 };
const soundOnly = { picture: undefined, count: 0, same: false, flashes: [], ext: ".m4a" };
const asItIs = { boxes: "ftyp,free,mdat,moov" };
const webm = { picture: "vp9", same: false, sound: "opus", ext: ".webm", boxes: null };

// name: [message, how the file differs from CLIP or how the job fails, options for ask()]
const list = {
  "HLS: TS": [stream(S("ts/master.m3u8")), {}],
  "HLS: fMP4": [stream(S("fmp4/master.m3u8")), {}],
  "HLS: sound apart": [stream(S("apart/master.m3u8")), late],
  "HLS: sound apart, TS": [stream(S("apart-ts/master.m3u8")), late],
  "HLS: sound as bare AAC": [stream(S("packed/master.m3u8")), late],
  "HLS: byte ranges": [stream(S("ranges/master.m3u8")), {}],
  "HLS: the clock starts over": [stream(S("wrap/master.m3u8")), {}],
  "HLS: the clock starts late": [stream(S("far/master.m3u8")), late],
  "HLS: on its side": [stream(S("turned/master.m3u8")), { ...other, turned: 90 }],
  "HLS: uneven pictures": [stream(S("uneven/master.m3u8")), { ...other, count: 280 }],
  "HLS: uneven pictures, TS": [stream(S("uneven-ts/master.m3u8")), { ...other, count: 280 }],
  "HLS: MP3": [stream(S("mp3/master.m3u8")), { sound: "mp3" }],
  "HLS: sound alone": [stream(S("radio/master.m3u8")), soundOnly],
  "HLS: one picture per segment": [stream(S("slides/master.m3u8")), { ...other, count: 6, flashes: null }],
  "HLS: one picture at the end": [stream(S("tail/master.m3u8")), { ...other, seconds: 12.03, count: 361, flashes: upTo(13), beeps: upTo(13) }],
  "HLS: BT.709": [stream(S("bt709/master.m3u8")), { ...other, colours: "bt709" }],
  "HLS: HDR": [stream(S("hdr/master.m3u8")), { ...other, picture: "hevc", flashes: null, colours: "smpte2084" }],
  "HLS: AES-128": [stream(S("aes/index.m3u8")), {}],
  "HLS: AES-128, fMP4": [stream(S("aes/fmp4.m3u8")), {}],
  "HLS: other clocks in between": [stream(S("cuts/ts.m3u8")), advert],
  "HLS: the same in fMP4": [stream(S("cuts/fmp4.m3u8")), advert],
  "HLS: the same, not marked": [stream(S("cuts/unmarked.m3u8")), advert],
  "HLS: an advert left out": [stream(S("cuts/advert.m3u8")), {}],
  "HLS: a mark that is no advert": [stream(S("cuts/cue-only.m3u8")), {}],
  "HLS: cuts, sound apart": [stream(S("cuts/apart.m3u8")), late],
  "HLS: segments that overlap": [stream(S("overlap/index.m3u8")), other],
  "HLS: a hole in the sound": [stream(S("holes/gap.m3u8")), { beeps: [1, 2, 3, 4, 7, 8, 9, 10, 11] }],
  "HLS: sound that ends early": [stream(S("holes/short.m3u8")), { beeps: upTo(7, 1) }],
  "HLS: sound that is none": [stream(S("holes/none.m3u8")), "silent errNoSound"],
  "HLS: the default language": [stream(S("choice/languages.m3u8")), { beeps: null, hz: 1000 }],
  "HLS: H.264 before HEVC": [stream(S("choice/codecs.m3u8")), {}],
  "HLS: one version is broken": [stream(S("dead/one.m3u8")), lower],
  "HLS: one version is gone": [stream(S("dead/list.m3u8")), lower],
  "HLS: every version is broken": [stream(S("dead/both.m3u8")), "gone errPartMissing"],
  "HLS: nothing in it": [stream(S("dead/empty.m3u8")), "other errNoData"],
  "HLS: no end, but complete": [stream(at("endless", "ts/master.m3u8")), {}],
  "HLS: the key is gone": [stream(S("aes/no-key.m3u8")), "gone errGone"],
  "HLS: the wrong key": [stream(S("aes/wrong-key.m3u8")), "protected errEncrypted"],
  "HLS: SAMPLE-AES": [stream(S("locked/sample-aes.m3u8")), "protected errEncrypted"],
  "HLS: FairPlay": [stream(S("locked/fairplay.m3u8")), "protected errDrm"],
  "HLS: Widevine": [stream(S("locked/widevine.m3u8")), "protected errDrm"],
  "HLS: DRM nobody mentions": [stream(S("locked/cenc.m3u8")), "protected errDrm"],
  "DASH: a timeline": [stream(S("dash/index.mpd")), late],
  "DASH: numbers": [stream(S("dash-number/index.mpd")), late],
  "DASH: a list": [stream(S("dash-list/index.mpd")), late],
  "DASH: one file, a list": [stream(S("dash-one-file/index.mpd")), late],
  "DASH: one file, an index": [stream(S("dash-own/sidx.mpd")), late],
  "DASH: whole files": [stream(S("dash-own/files.mpd")), late],
  "DASH: an advert first": [stream(S("dash-own/periods.mpd")), { ...other, seconds: 16, count: 480, flashes: upTo(16), beeps: upTo(16, 5) }],
  "DASH: the clock starts late": [stream(S("dash-own/shifted.mpd")), late],
  "DASH: the main language": [stream(S("dash-own/choice.mpd")), { beeps: null, hz: 1000 }],
  "DASH: DRM": [stream(S("dash-own/locked.mpd")), "protected errDrm"],

  "server: slow": [stream(at("delay/300", "apart/master.m3u8")), late],
  "server: every first try fails": [stream(at("flaky", "apart/master.m3u8")), late],
  "server: one at a time": [stream(at("busy/1", "ts/master.m3u8")), {}],
  "server: 100 kB at a time": [stream(at("capped", "apart/master.m3u8")), late],
  "server: no ranges": [stream(at("whole", "dash-own/sidx.mpd")), late],
  "server: refuses": [stream(at("status/403", "apart/master.m3u8")), "refused errRefused"],
  "server: has it no more": [stream(at("status/404", "apart/master.m3u8")), "gone errPartMissing"],
  "server: is broken": [stream(at("status/500", "apart/master.m3u8")), "network errServer"],
  "server: stops half-way": [stream(at("stall", "ts/master.m3u8")), "network errStalled"],
  "server: never answers": [stream(at("silent", "ts/master.m3u8")), "network errStalled"],
  "server: not there": [stream("http://127.0.0.1:9/x.m3u8"), "network errNetwork"],
  "server: a web page instead": [stream(`${site.url}/page-instead/x.m3u8`), "other errNotVideo"],

  "pair": [media([S("pair/picture.mp4"), S("pair/sound.mp4")]), late],
  "pair: the wrong way round": [media([S("pair/sound.mp4"), S("pair/picture.mp4")]), late],
  "pair: no ranges": [media([at("whole", "pair/picture.mp4"), at("whole", "pair/sound.mp4")]), late],
  "pair: the sound is refused": [media([S("pair/picture.mp4"), at("status/403", "pair/sound.mp4")]), "refused errRefused"],
  "pair: the sound is none": [media([S("pair/picture.mp4"), S("mute.mp4")]), "silent errNoSound"],
  "loaded: one of two clips": [media([0, 1].flatMap((n) => [S(`feed/${n}-picture.mp4`), S(`feed/${1 - n}-sound.mp4`)]), { exact: false, duration: 11.6 }), { ...other, seconds: 11.6, count: 348, beeps: null, hz: 400 }],
  "loaded: only the other's sound": [media([S("feed/0-picture.mp4"), S("feed/1-picture.mp4"), S("feed/0-sound.mp4")], { exact: false, duration: 11.6 }), "silent errNoSound"],
  "silent, and nobody expects it": [media([S("mute.mp4")]), "silent errNoSound"],
  "silent, and that is right": [media([S("mute.mp4")], { silent: true }), { sound: undefined, beeps: [], silent: true }],
  "WebM stays WebM": [media([S("clip.webm")]), webm],
  "a manifest the page has": [stream("https://made.up.invalid/list.m3u8", { texts: { "https://made.up.invalid/list.m3u8": `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n${S("ts/p0.m3u8")}\n` } }), {}],
  "a file": [file(S("clip.mp4")), asItIs],
  "a file, 100 kB at a time": [file(at("capped", "clip.mp4")), asItIs],
  "a file, refused": [file(at("status/403", "clip.mp4")), "refused errRefused"],
  "a file that is a web page": [file(`${site.url}/page-instead/x.mp4`), "other errNotVideo"],
  "a file that is WebM": [file(S("clip.webm")), webm],
  "sound of HLS": [stream(S("ts/master.m3u8"), audioOnly), soundOnly],
  "sound of DASH": [stream(S("dash/index.mpd"), audioOnly), { ...soundOnly, seconds: 11.56, beeps: null }],
  "sound of WebM": [stream(S("clip.webm"), audioOnly), { ...soundOnly, sound: "opus", ext: ".ogg", boxes: null }],
  "revoked half-way": [stream(at("delay/300", "apart/master.m3u8")), "nothing", { during: (m, key) => m.bytes && revoke(key) }],
  "stopped half-way": [stream(at("delay/300", "apart/master.m3u8")), "stopped errAborted", { during: (m, key) => m.bytes && jobs.get(key)?.stop() }],

  "live: from now on": [live("live-ts", "a"), { recorded: 9 }, stopAfter(9)],
  "live: sound apart": [live("live-apart", "b"), { recorded: 9 }, stopAfter(9)],
  "live: 5 s back": [{ ...live("live-ts", "c"), liveFrom: 5 }, { recorded: 11 }, stopAfter(6)],
  "live: all there is": [{ ...live("live-apart", "d"), liveFrom: "start" }, { recorded: 13 }, stopAfter(6)],
  "live: stopped at once": [live("live-ts", "e"), { recorded: 1.5 }, stopAfter(0)],
  "live: ends by itself": [live("live-apart", "f-end-8"), { recorded: 8 }],
  "live: a segment is lost": [live("live-ts", "o-lost-5"), { recorded: 16, lost: [300, 360] }, stopAfter(16)],
  "live: a segment is lost, apart": [live("live-apart", "p-lost-5"), { recorded: 16, lost: [300, 360] }, stopAfter(16)],
  "live: no server for a while": [live("live-apart", "q-outage-4-12"), { recorded: 24, lost: "maybe" }, stopAfter(24)],
  "live: the playlist is gone": [live("live-ts", "r-gone-6"), { recorded: 6 }],
  "live: refused from the start": [live("live-ts", "s-refused"), "refused errRefused"],
  "live DASH": [liveDash("g"), { recorded: 9 }, stopAfter(9)],
  "live DASH: other addresses at times": [liveDash("h-odd-3"), { recorded: 15 }, stopAfter(15)],
  "live DASH: other addresses always": [liveDash("i-signed"), { recorded: 9 }, stopAfter(9)],
  "live DASH: no times": [liveDash("j-zero"), { recorded: 9 }, stopAfter(9)],
  "live DASH: numbers": [liveDash("k-number"), { recorded: 9 }, stopAfter(9)],
  "live DASH: an advert": [liveDash("l-cut-14"), { recorded: 18, advertAt: 14 }, stopAfter(18)],
  "live DASH: ends by itself": [liveDash("m-end-8"), { recorded: 8 }],
  "live DASH: a segment is lost": [liveDash("t-lost-6"), { recorded: 16, lost: [300, 360] }, stopAfter(16)],
  "live DASH: no server for a while": [liveDash("u-outage-4-12"), { recorded: 24, lost: "maybe" }, stopAfter(24)],
  "live DASH: the manifest is gone": [liveDash("v-gone-6"), { recorded: 6 }],
  "live DASH: sound": [{ ...liveDash("n"), ...audioOnly }, { recorded: 5, sound: true }, stopAfter(5)],

  "trap: AAC frames of no length": [hostile("zero.m3u8"), "other errNotVideo"],
  "trap: FLAC without frames": [hostile("head.flac"), "other errNoTracks"],
  "trap: four billion samples": [hostile("count.m3u8"), "other errDamaged"],
  "trap: zeros": [hostile("zeros.mp4"), "other errNotVideo"],
  "trap: a range of 4 GB": [hostile("range.m3u8"), "other errDamaged"],
};

const wanted = process.argv.slice(2);
const clip = await pictures(path.join(MEDIA, "streams", "clip.mp4"));
const minute = await pictures(path.join(MEDIA, "streams", "minute.mp4"));
let bad = 0;
// The engine writes what goes wrong to the console; here it is expected.
console.warn = console.error = () => {};
for (const [name, [message, right, options]] of Object.entries(list)) {
  if (wanted.length && !wanted.some((w) => name.includes(w))) continue;
  const r = await ask(message, options);
  const problems = typeof right === "string" ? failsLike(r, right) : await isLike(r, { ...CLIP, ...right });
  const left = files().length + answers().length;
  if (left) problems.push(`${left} files or answers left over`);
  if (problems.length) bad++;
  console.log(problems.length ? "FAIL" : "ok  ", name.padEnd(36), problems.join("; ") || `${r.ms} ms${r.recorded ? `, ${r.recorded}` : ""}`);
}
await site.close();
process.exit(bad ? 1 : 0);

function failsLike(r, right) {
  const is = r.failed ? `${r.failed.reason} ${r.failed.error.key}` : r.done ? "a file" : "nothing";
  return is === right ? [] : [`${is}, not ${right}`];
}

async function isLike(r, right) {
  if (!r.done) return [r.failed ? `${r.failed.reason} ${JSON.stringify(r.failed.error)}` : "nothing"];
  const problems = [];
  const same = (what, is, should) => is === should || problems.push(`${what}: ${is}, not ${should}`);
  const p = await probe(r.file);
  const near = (a, b, by) => Math.abs(a - b) <= by;
  const [seen, heard] = [right.flashes && p.picture ? await flashes(r.file) : [], right.beeps && p.sound ? await beeps(r.file) : []];

  if (right.recorded) {
    if (!r.messages.some((m) => m.type === "stream-live")) problems.push("never went live");
    // It begins with a key frame and ends with a whole segment, of 2 s here.
    r.recorded = `${p.seconds.toFixed(1)} s for ${right.recorded}`;
    if (!(p.seconds > right.recorded - 2 && p.seconds < right.recorded + 5)) problems.push(r.recorded);
    // Of what has both, all has to be in step.
    const both = heard.filter((t) => t > 0.5 && t < p.seconds - 2.5);
    if (right.sound) return problems;
    if (both.some((t) => !seen.some((s) => near(s, t, 0.045))) || both.length < Math.floor(p.seconds) - 5) problems.push(`flashes ${seen}, beeps ${heard}`);
    // Each picture once, and none left out but those that were lost.
    const advert = right.advertAt * 30;
    let all = advert ? [...minute.slice(0, advert), ...clip.slice(0, 240), ...minute.slice(advert)] : minute;
    if (Array.isArray(right.lost)) all = all.filter((_, i) => i < right.lost[0] || i >= right.lost[1]);
    const mine = (await pictures(r.file)).map((x) => all.indexOf(x));
    const wrong = mine.findIndex((n, i) => n < 0 || (right.lost === "maybe" ? n <= mine[i - 1] : n !== mine[0] + i));
    if (wrong >= 0) problems.push(`picture ${wrong} of ${mine.length} is number ${mine[wrong]}, after ${mine[wrong - 1]}`);
    if (Array.isArray(right.lost) && !(mine[0] < right.lost[0] && mine.at(-1) > right.lost[0])) problems.push("not the part with the hole");
    return problems;
  }

  if (!near(p.seconds, right.seconds, 0.05)) problems.push(`${p.seconds} s`);
  same("picture", p.picture?.codec_name, right.picture);
  same("sound", p.sound?.codec_name, right.sound);
  same("name", path.extname(r.file), right.ext);
  same("silent", !!r.done.silent, right.silent);
  same("lesser", r.done.lesser, right.lesser);
  if (right.boxes) same("boxes", boxes(r.file).join(), right.boxes);
  if (right.turned) same("turned", Math.abs(p.picture.side_data_list?.find((d) => d.rotation != null)?.rotation ?? 0), right.turned);
  if (right.colours) same("colours", p.picture.color_transfer, right.colours);
  if (right.hz && !near(await pitch(r.file), right.hz, 15)) problems.push(`${await pitch(r.file)} Hz`);
  const mine = p.picture ? await pictures(r.file) : [];
  same("pictures", mine.length, right.count);
  if (right.same && mine.some((x, i) => x !== clip[i])) problems.push("not the clip's pictures");
  const inStep = (is, should) => !should || (is.length === should.length && is.every((t, i) => near(t, should[i], 0.045)));
  if (!inStep(seen, right.flashes)) problems.push(`flashes ${seen}`);
  if (!inStep(heard, right.beeps)) problems.push(`beeps ${heard}`);
  return problems;
}

/** Options that stop a recording that many seconds after it went live. */
function stopAfter(seconds) {
  let since = null;
  let stopped = false;
  return {
    during(m, key) {
      if (m.type === "stream-live") since = Date.now();
      if (since == null || stopped || Date.now() - since < seconds * 1000) return;
      stopped = true;
      jobs.get(key)?.stop();
    },
  };
}

// Small files that stand for a lot of work.
function makeHostile(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const write = (name, ...parts) => fs.writeFileSync(path.join(dir, name), Buffer.concat(parts.map((p) => Buffer.from(p))));
  const u32 = (...values) => Buffer.concat(values.map((n) => Buffer.from([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255])));
  const box = (type, ...parts) => {
    const body = Buffer.concat(parts);
    return Buffer.concat([u32(body.length + 8), Buffer.from(type), body]);
  };
  const list = (name, ...lines) => write(name, ["#EXTM3U", "#EXT-X-TARGETDURATION:4", ...lines, "#EXT-X-ENDLIST"].join("\n"));

  write("zero.aac", [0xff, 0xf1, 0x4c, 0x80, 0x00, 0x1f, 0xfc], Buffer.alloc(1000));
  list("zero.m3u8", "#EXTINF:4,", "zero.aac");
  write("head.flac", "fLaC", [0x80, 0, 0, 34, 16, 0, 16, 0, 0, 0, 0, 0, 0, 0, 0x0b, 0xb8, 0x03, 0x70], Buffer.alloc(20));
  write("zeros.mp4", Buffer.alloc(100_000));
  fs.copyFileSync(path.join(MEDIA, "streams", "apart", "init_0.mp4"), path.join(dir, "init.mp4"));
  const run = box("trun", u32(1, 0xffffffff, 0));
  write("count.m4s", box("moof", box("mfhd", u32(0, 1)), box("traf", box("tfhd", u32(0x020038, 1, 1000, 0, 0)), box("tfdt", u32(0, 0)), run)), box("mdat", Buffer.alloc(100)));
  list("count.m3u8", '#EXT-X-MAP:URI="init.mp4"', "#EXTINF:4,", "count.m4s");
  list("range.m3u8", "#EXTINF:4,", "#EXT-X-BYTERANGE:4000000000@0", "zeros.mp4");
}
