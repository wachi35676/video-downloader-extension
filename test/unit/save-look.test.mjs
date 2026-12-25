// look.js against real files (made with ffmpeg on the first run), read through
// a small stand-in for a server: ranges or none, right or wrong types.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { before, test } from "node:test";
import { extensionOf, look, LookError, reasonFor, sniff } from "../../extension/look.js";
import { makeMedia, MEDIA } from "../bench/server.mjs";

const DIR = path.join(MEDIA, "..", "media-look");
const clip = (name) => path.join(DIR, name);

before(() => {
  makeMedia();
  if (fs.existsSync(clip("done"))) return;
  fs.mkdirSync(DIR, { recursive: true });
  const ff = (...args) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { cwd: DIR });
  const a = path.join(MEDIA, "a.mp4");
  ff("-i", a, "-c", "copy", "moov-last.mp4");
  ff("-i", a, "-c", "copy", "-an", "-movflags", "+faststart", "silent.mp4");
  ff("-i", a, "-c", "copy", "-vn", "sound.m4a");
  ff("-i", a, "-c", "copy", "clip.mov");
  ff("-i", a, "-c", "copy", "clip.mkv");
  ff("-i", a, "-c", "copy", "clip.ts");
  ff("-i", a, "-c", "copy", "-movflags", "+dash+global_sidx", "sidx.mp4");
  ff("-i", a, "-t", "3", "-s", "320x180", "-c:v", "libvpx", "-b:v", "200k", "-c:a", "libopus", "clip.webm");
  ff("-i", a, "-t", "3", "-s", "320x180", "-c:v", "libvpx", "-b:v", "200k", "-an", "silent.webm");
  // A table of contents larger than the first look.
  ff("-f", "lavfi", "-i", "testsrc2=size=160x90:rate=60:duration=400", "-f", "lavfi", "-i", "sine=duration=400", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-movflags", "+faststart", "long.mp4");
  fs.writeFileSync(clip("done"), "");
});

function server(file, { ranges = true, type = "video/mp4", size = true, status } = {}) {
  const data = typeof file === "string" ? fs.readFileSync(file) : file;
  const asked = [];
  const get = async (headers) => {
    asked.push(headers.Range ?? "all");
    if (status) return new Response("no", { status });
    const [, from, to] = /bytes=(\d+)-(\d+)/.exec(headers.Range ?? "") ?? [];
    if (!ranges || from === undefined) return new Response(data, { headers: { "content-type": type, ...(size && { "content-length": String(data.length) }) } });
    if (Number(from) >= data.length) return new Response("", { status: 416, headers: { "content-range": `bytes */${data.length}` } });
    const part = data.subarray(Number(from), Number(to) + 1);
    return new Response(part, { status: 206, headers: { "content-type": type, "content-range": `bytes ${from}-${Number(from) + part.length - 1}/${size ? data.length : "*"}` } });
  };
  return { asked, get, look: (url = "https://cdn.example/v") => look(get, url), size: data.length };
}

const near = (value, wanted) => assert.ok(Math.abs(value - wanted) < 0.15, `${value}, expected ${wanted}`);

test("an ordinary MP4: length, sound, size, with one request", async () => {
  const s = server(path.join(MEDIA, "a.mp4"));
  const found = await s.look();
  near(found.duration, 8);
  assert.deepEqual({ ...found, duration: 0 }, { kind: "file", ext: ".mp4", size: s.size, duration: 0, sound: true, protected: false });
  assert.equal(s.asked.length, 1);
});

test("the table of contents at the end", async () => {
  const s = server(clip("moov-last.mp4"));
  const found = await s.look();
  near(found.duration, 8);
  assert.equal(found.sound, true);
  assert.ok(s.asked.length <= 3, s.asked.join(", "));
});

test("the same from a server without ranges: a video, the rest unknown", async () => {
  const s = server(clip("moov-last.mp4"), { ranges: false });
  assert.deepEqual(await s.look(), { kind: "file", ext: ".mp4", size: s.size, duration: null, sound: null, protected: false });
  assert.equal(s.asked.length, 1);
});

test("an end that comes too slowly, or not at all: a video, the rest unknown", async () => {
  const s = server(clip("moov-last.mp4"));
  const slow = async (headers, extra) => {
    if (extra) throw new DOMException("too slow", "TimeoutError");
    return s.get(headers);
  };
  assert.deepEqual(await look(slow, "https://cdn.example/v"), { kind: "file", ext: ".mp4", size: s.size, duration: null, sound: null, protected: false });
});

test("a table of contents longer than the first look", async () => {
  const found = await server(clip("long.mp4")).look();
  near(found.duration, 400);
  assert.equal(found.sound, true);
});

test("without sound", async () => {
  const found = await server(clip("silent.mp4")).look();
  assert.equal(found.sound, false);
  near(found.duration, 8);
  assert.equal((await server(clip("silent.webm"), { type: "video/webm" }).look()).sound, false);
});

test("fragmented files", async () => {
  assert.equal((await server(path.join(MEDIA, "frag.mp4")).look()).sound, true);
  near((await server(clip("sidx.mp4")).look()).duration, 8);
});

test("the extension comes from the bytes, whatever the server says", async () => {
  const cases = [
    [clip("clip.webm"), "video/mp4", ".webm"],
    [clip("clip.mkv"), "video/mp4", ".mkv"],
    [clip("clip.mov"), "video/mp4", ".mov"],
    [clip("clip.ts"), "video/mp4", ".ts"],
    [clip("sound.m4a"), "video/mp4", ".m4a"],
    [path.join(MEDIA, "a.mp4"), "text/html", ".mp4"],
    [path.join(MEDIA, "a.mp4"), "application/x-msdownload", ".mp4"],
  ];
  for (const [file, type, ext] of cases) assert.equal((await server(file, { type }).look("https://cdn.example/v.exe")).ext, ext, path.basename(file));
});

test("WebM and Matroska tell their length", async () => {
  near((await server(clip("clip.webm")).look()).duration, 3);
  near((await server(clip("clip.mkv")).look()).duration, 8);
  assert.equal((await server(clip("clip.webm")).look()).sound, true);
});

test("a manifest is not a file", async () => {
  assert.deepEqual(await server(path.join(MEDIA, "hls", "master.m3u8")).look(), { kind: "stream" });
  assert.deepEqual(await server(path.join(MEDIA, "dash", "index.mpd")).look(), { kind: "stream" });
});

const fails = (s, reason, status = null) =>
  assert.rejects(s.look(), (e) => {
    assert.ok(e instanceof LookError, String(e));
    assert.deepEqual([e.reason, e.status], [reason, status]);
    return true;
  });

test("things that are not a video", async () => {
  const say = (text, type = "video/mp4") => fails(server(Buffer.from(text), { type }), "notVideo", 206);
  await say("<!DOCTYPE html><title>Sign in</title>");
  await say("\n\n  <html>");
  await say("\ufeff<html>");
  await say('{"error":"login_required"}');
  await say("[1,2]");
  await say("WEBVTT\n\n00:00");
  await say("<?xml version='1.0'?><Error><Code>AccessDenied</Code></Error>");
  await say("Access denied", "text/plain");
  await say("%PDF-1.7 and so on", "application/octet-stream");
  await say("PK\x03\x04 and so on", "application/octet-stream");
  await say("MZ\x90\0 and so on", "application/x-msdownload");
  await say("\xff\xd8\xff\xe0", "image/jpeg");
  await fails(server(Buffer.concat([Buffer.from([0, 0, 0, 28]), Buffer.from("ftypavif\0\0\0\0avif")])), "notVideo", 206);
});

test("bytes nobody knows pass only when the server calls them video", async () => {
  const odd = Buffer.from("some codec from 1998 ........................................");
  assert.equal((await server(odd, { type: "video/x-odd" }).look()).ext, ".mp4");
  await fails(server(odd, { type: "application/octet-stream" }), "notVideo", 206);
});

test("empty answers", async () => {
  await fails(server(Buffer.alloc(0)), "empty");
  await fails(server(Buffer.alloc(0), { ranges: false }), "empty");
});

test("error statuses", async () => {
  for (const [status, reason] of [[401, "refused"], [403, "refused"], [404, "gone"], [410, "gone"], [429, "network"], [500, "network"], [503, "network"]]) {
    await fails(server(Buffer.from("x"), { status }), reason, status);
    assert.equal(reasonFor(status), reason);
  }
});

test("a server that answers 416 to any range is asked again without", async () => {
  const data = fs.readFileSync(path.join(MEDIA, "a.mp4"));
  const get = async (h) => (h.Range ? new Response("", { status: 416 }) : new Response(data, { headers: { "content-type": "video/mp4" } }));
  assert.equal((await look(get, "https://x.example/")).ext, ".mp4");
});

test("damaged and hostile files end quickly and never throw", async () => {
  const good = fs.readFileSync(path.join(MEDIA, "a.mp4")).subarray(0, 40_000);
  let seed = 3;
  const random = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let i = 0; i < 400; i++) {
    const bad = Buffer.from(good);
    for (let j = 0; j < 1 + random(40); j++) bad[8 + random(random(2) ? 2000 : bad.length - 8)] = random(256);
    const s = server(bad);
    const found = await s.look();
    assert.equal(found.kind, "file");
    assert.ok(found.duration === null || (found.duration > 0 && Number.isFinite(found.duration)), String(found.duration));
    assert.ok(s.asked.length < 8);
  }
  for (const source of ["clip.webm", "clip.mkv"]) {
    const webm = fs.readFileSync(clip(source)).subarray(0, 20_000);
    for (let i = 0; i < 400; i++) {
      const bad = Buffer.from(webm);
      for (let j = 0; j < 1 + random(20); j++) bad[4 + random(600)] = random(256);
      const found = await server(bad).look();
      assert.ok(found.duration === null || found.duration > 0, String(found.duration));
    }
  }
});

test("extensions only from the list", () => {
  assert.equal(extensionOf("", "https://x.example/setup.exe"), ".mp4");
  assert.equal(extensionOf("application/x-msdownload", "https://x.example/a.WebM?x=1.exe"), ".webm");
  assert.equal(extensionOf("video/quicktime", "https://x.example/a"), ".mov");
  assert.equal(extensionOf("", "blob:https://x.example/1"), ".mp4");
  assert.equal(extensionOf("", "not an address"), ".mp4");
});

test("sniffing next to nothing", () => {
  for (const n of [0, 1, 4, 8, 12]) assert.doesNotThrow(() => sniff(new Uint8Array(n), ""));
});
