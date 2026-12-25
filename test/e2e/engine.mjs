// The engine in the installed Edge: the real offscreen document, spoken to the
// way the worker does, and what it makes saved and played.
//
//   node test/e2e/engine.mjs [part of a name…]                 the cases below
//   node test/e2e/engine.mjs one <type> <address> [address…]   one job and its numbers
//     REFERRER=… for its header rule, QUALITY='{"audioOnly":true}', DIST=<folder> for
//     another build of the extension

import fs from "node:fs";
import path from "node:path";
import { beeps, boxes, flashes, pictures, pitch, probe } from "../bench/look.mjs";
import { MEDIA, serve } from "../bench/server.mjs";
import { start } from "../kit.mjs";

/** Opens the offscreen document of `t` (see kit.mjs): { ask(message, options) }. */
export async function engineOf(t) {
  await t.worker.evaluate(async () => {
    globalThis.heard = [];
    chrome.runtime.onMessage.addListener((m) => void (String(m.key).startsWith("e2e-") && heard.push({ ...m, at: Date.now() })));
    if (!(await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length) {
      await chrome.offscreen.createDocument({ url: "offscreen.html", reasons: ["BLOBS"], justification: "test" });
    }
  });
  // The worker takes back every download that it did not ask for itself, so a
  // page of the extension saves the files.
  const shelf = await t.ctx.newPage();
  await shelf.goto(new URL("/manifest.json", t.worker.url()).href);
  let count = 0;
  const tell = (message) => t.worker.evaluate((m) => chrome.runtime.sendMessage({ target: "offscreen", ...m }).catch(() => null), message);

  /**
   * Does one job and saves its file. Resolves to
   * { done | failed, ms, file, messages }. `during(message, engine)` hears the
   * job's messages about ten times a second; `referrer` is for its header rule.
   */
  async function ask(message, { referrer = null, during, limit = 120_000, keep = false } = {}) {
    const n = ++count;
    const key = `e2e-${n}`;
    const tag = `#vdl-${n}`;
    if (referrer) {
      await t.worker.evaluate(
        ([id, tag, referrer]) =>
          chrome.declarativeNetRequest.updateSessionRules({
            addRules: [{ id, priority: 9, action: { type: "modifyHeaders", requestHeaders: [{ header: "Referer", operation: "set", value: referrer }, { header: "Origin", operation: "set", value: new URL(referrer).origin }] }, condition: { urlFilter: `${tag}|`, resourceTypes: ["xmlhttprequest"] } }],
          }),
        [900_000 + n, tag, referrer]
      );
    }
    const from = Date.now();
    await tell({ key, tag, init: { credentials: "include", cache: "no-store" }, page: "http://localhost/", ...message });
    let messages = [];
    let end = null;
    for (let seen = 0; !end && Date.now() - from < limit; await t.wait(100)) {
      messages = await t.worker.evaluate((key) => heard.filter((m) => m.key === key), key);
      for (; seen < messages.length; seen++) await during?.(messages[seen], engine);
      end = messages.find((m) => m.type === "stream-done" || m.type === "stream-failed");
    }
    const result = { key, messages, ms: (end?.at ?? Date.now()) - from };
    if (!end) result.timeout = true;
    else if (end.type === "stream-failed") result.failed = end;
    else {
      result.done = end;
      const [{ url, ext, size }] = end.files;
      const file = path.join(t.downloads, `${key}${ext}`);
      fs.rmSync(file, { force: true });
      await shelf.evaluate(([href, download]) => Object.assign(document.createElement("a"), { href, download }).click(), [url, path.basename(file)]);
      for (const until = Date.now() + 60_000; !result.file && Date.now() < until; await t.wait(50)) {
        if (fs.existsSync(file) && fs.statSync(file).size === size) result.file = file;
      }
      if (!result.file) throw new Error(`${path.basename(file)} was not saved: ${t.files().filter((f) => f.startsWith(key))}`);
      result.savedMs = Date.now() - from;
    }
    if (!keep) await tell({ type: "revoke", key });
    return result;
  }
  const engine = { ask, tell };
  return engine;
}

const near = (a, b, by) => Math.abs(a - b) <= by;

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const [first, ...rest] = process.argv.slice(2);
  await (first === "one" ? one(...rest) : all(process.argv.slice(2)));
}

/** `work(engine, t)` in a browser of its own, which is closed again. */
async function browser(work) {
  const extension = process.env.DIST;
  const t = await start("engine", extension ? { extension } : {});
  try {
    return await work(await engineOf(t), t);
  } finally {
    await t.close();
  }
}

async function one(type, ...urls) {
  const quality = process.env.QUALITY ? JSON.parse(process.env.QUALITY) : undefined;
  const r = await browser((engine) => engine.ask({ type, url: urls[0], candidates: urls, exact: urls.length === 2, quality }, { referrer: process.env.REFERRER, limit: 600_000 }));
  console.log(r.failed ? `failed: ${r.failed.reason} ${JSON.stringify(r.failed.error)}` : r.timeout ? "TIMEOUT" : `done after ${r.ms} ms, saved after ${r.savedMs} ms: ${r.file}`);
  if (r.file) console.log(JSON.stringify({ ...(await probe(r.file)), boxes: boxes(r.file).join(",") }, null, 1));
  const steps = r.messages.filter((m) => m.type === "stream-progress").map((m) => `${((m.at - r.messages[0].at) / 1000).toFixed(1)}s ${Math.round(m.progress * 100)}% ${Math.round(m.bytes / 1024)}kB`);
  console.log(steps.join("  "));
}

/** How a file on the bench plays in a page: { width, height, seconds, pictures, sound }, or { error }. */
async function plays({ page }, url) {
  if (new URL(page.url()).origin !== new URL(url).origin) await page.goto(new URL("/", url).href);
  return page.evaluate(async (url) => {
    const video = Object.assign(document.createElement("video"), { src: url, muted: true });
    document.body.replaceChildren(video);
    const until = Date.now() + 60_000;
    const wait = async (ready) => {
      while (!ready() && !video.error && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
      if (video.error) throw new Error(`${video.error.code} ${video.error.message}`);
      if (!ready()) throw new Error("it does not play");
    };
    try {
      await video.play();
      await wait(() => video.currentTime > 1);
      video.currentTime = video.duration - 1; // and it can jump
      await wait(() => video.ended);
      const { videoWidth: width, videoHeight: height, duration: seconds } = video;
      return { width, height, seconds, pictures: video.getVideoPlaybackQuality().totalVideoFrames, sound: video.webkitAudioDecodedByteCount };
    } catch (e) {
      return { error: String(e?.message ?? e) };
    } finally {
      video.remove();
    }
  }, url);
}

// First every job in the browser, then, without it, a look at the files.
async function all(wanted) {
  const site = await serve(0, { streams: true });
  const clip = await pictures(path.join(MEDIA, "streams", "clip.mp4"));
  const S = `${site.url}/media/streams`;

  /** What is wrong with a file that should hold the whole clip, in step, with its index in front. */
  async function whole(r, { sound = true } = {}) {
    const problems = [];
    if (!r.file) return [r.timeout ? "no answer" : `failed: ${JSON.stringify(r.failed)}`];
    const p = await probe(r.file);
    if (p.picture?.codec_name !== "h264") problems.push(`picture ${p.picture?.codec_name}`);
    if (sound && p.sound?.codec_name !== "aac") problems.push(`sound ${p.sound?.codec_name}`);
    if (!near(p.seconds, 12, 0.05)) problems.push(`${p.seconds} s`);
    if (boxes(r.file).join() !== "ftyp,moov,mdat") problems.push(boxes(r.file).join());
    const mine = await pictures(r.file);
    if (mine.length !== clip.length || mine.some((x, i) => x !== clip[i])) problems.push(`${mine.length} pictures, not the clip's`);
    if (sound) {
      const [f, b] = [await flashes(r.file), await beeps(r.file)];
      if (!b.length || b.some((x) => !f.some((y) => near(x, y, 0.025)))) problems.push(`out of step: ${f.slice(0, 4)} | ${b.slice(0, 4)}`);
    }
    return problems;
  }
  const refused = (reason, key) => (r) => {
    if (!r.failed) return [r.timeout ? "no answer" : "it saved a file"];
    return r.failed.reason === reason && r.failed.error.key === key ? [] : [`${r.failed.reason} ${r.failed.error.key}`];
  };
  // A recording that was stopped: in step wherever it began.
  async function recorded(r) {
    if (!r.file) return [JSON.stringify(r.failed ?? "no answer")];
    const p = await probe(r.file);
    const [f, b] = [await flashes(r.file), await beeps(r.file)];
    const step = f.filter((x) => b.some((y) => near(x, y, 0.03))).length;
    return r.messages.some((m) => m.type === "stream-live") && p.seconds > 4 && step >= 3 ? [] : [`${p.seconds} s, flashes ${f}, beeps ${b}`];
  }
  const stopAfter = (seconds) => ({ during: (m, engine) => m.type === "stream-progress" && m.live && m.seconds > seconds && engine.tell({ type: "stop", key: m.key }) });
  const guarded = `${site.url}/guarded/streams`;
  const referrer = `${site.url}/pages/x.html`;
  const stream = (url, more) => ({ type: "stream", url, ...more });
  const pair = (picture, sound) => ({ type: "media", candidates: [`${S}/${picture}`, `${S}/${sound}`], exact: true });

  // name: [message, options for ask(), what is wrong with the result]
  const list = {
    "stream: TS": [stream(`${S}/ts/master.m3u8`), {}, whole],
    "stream: fMP4, sound apart": [stream(`${S}/apart/master.m3u8`), {}, whole],
    "stream: AES-128": [stream(`${S}/aes/index.m3u8`), {}, whole],
    "stream: DASH": [stream(`${S}/dash/index.mpd`), {}, whole],
    "stream: DASH, one file each": [stream(`${S}/dash-own/sidx.mpd`), {}, whole],
    "stream: slow server": [stream(`${site.url}/delay/300/streams/apart/master.m3u8`), {}, whole],
    "stream: with a Referer": [stream(`${guarded}/apart/master.m3u8`), { referrer }, whole],
    "stream: without one": [stream(`${guarded}/apart/master.m3u8`), {}, refused("refused", "errRefused")],
    "stream: DRM": [stream(`${S}/locked/widevine.m3u8`), {}, refused("protected", "errDrm")],
    "stream: a web page instead": [stream(`${site.url}/page-instead/x.m3u8`), {}, refused("other", "errNotVideo")],
    "stream: sound only": [
      stream(`${S}/ts/master.m3u8`, { quality: { audioOnly: true } }),
      {},
      async (r) => {
        const p = r.file && (await probe(r.file));
        return p && !p.picture && p.sound && r.file.endsWith(".m4a") ? [] : [`${r.file} ${JSON.stringify(r.failed ?? p)}`];
      },
    ],
    "stream: the default language": [
      stream(`${S}/choice/languages.m3u8`),
      {},
      async (r) => {
        const hz = r.file && (await pitch(r.file));
        return near(hz, 1000, 15) ? [] : [`${hz} Hz`];
      },
    ],
    "media: a pair": [pair("pair/picture.mp4", "pair/sound.mp4"), {}, whole],
    "media: a pair without sound": [pair("pair/picture.mp4", "mute.mp4"), {}, refused("silent", "errNoSound")],
    "media: silent is right": [{ type: "media", candidates: [`${S}/mute.mp4`], exact: true, silent: true }, {}, (r) => whole(r, { sound: false })],
    "file: as it is": [
      { type: "file", url: `${guarded}/big.mp4`, ext: ".mp4" },
      { referrer },
      (r) => (r.file && fs.readFileSync(r.file).equals(fs.readFileSync(path.join(MEDIA, "streams", "big.mp4"))) ? [] : [JSON.stringify(r.failed ?? "not the same bytes")]),
    ],
    "file: refused": [{ type: "file", url: `${guarded}/big.mp4`, ext: ".mp4" }, {}, refused("refused", "errRefused")],
    "stop cancels": [
      stream(`${site.url}/delay/400/streams/apart/master.m3u8`),
      { during: (m, engine) => m.type === "stream-progress" && m.bytes && engine.tell({ type: "stop", key: m.key }) },
      refused("stopped", "errAborted"),
    ],
    "live: until stopped": [stream(`${site.url}/live/${Date.now()}/streams/live-ts/master.m3u8`), stopAfter(9), recorded],
    "live: sound apart": [stream(`${site.url}/live/${Date.now()}b/streams/live-apart/master.m3u8`), stopAfter(9), recorded],
    "WebM stays WebM": [
      stream(`${S}/clip.webm`),
      {},
      async (r) => {
        const p = r.file && (await probe(r.file));
        return p?.picture?.codec_name === "vp9" && p.sound?.codec_name === "opus" && r.file.endsWith(".webm") ? [] : [`${r.file} ${JSON.stringify(r.failed ?? p)}`];
      },
    ],
    "a video that lies on its side": [stream(`${S}/turned/master.m3u8`), {}, async (r) => (r.file && (await probe(r.file)).picture ? [] : [JSON.stringify(r.failed ?? "nothing")])],
  };
  const names = Object.keys(list).filter((name) => !wanted.length || wanted.some((w) => name.includes(w)));

  const out = path.join(MEDIA, "engine-out"); // the bench shows them to the browser
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  const { results, kept, played, together, alone, left } = await browser(async (engine, t) => {
    const results = new Map();
    const played = new Map();
    for (const name of names) {
      const [message, options] = list[name];
      const r = await engine.ask(message, options);
      results.set(name, r);
      if (!r.file) continue;
      const copy = `${results.size}${path.extname(r.file)}`;
      fs.copyFileSync(r.file, path.join(out, copy));
      played.set(name, await plays(t, `${site.url}/media/engine-out/${copy}`));
    }
    // Several at once from one server, and one of them given up on the way.
    const slow = `${site.url}/delay/300/streams`;
    const alone = (await engine.ask(stream(`${slow}/apart/master.m3u8`))).ms;
    const jobs = ["ts", "apart", "fmp4", "apart-ts"].map((name) => engine.ask(stream(`${slow}/${name}/master.m3u8`)));
    const dropped = engine.ask(stream(`${slow}/packed/master.m3u8`), { during: (m) => m.bytes > 0 && engine.tell({ type: "stop", key: m.key }) });
    const together = [await Promise.all(jobs), await dropped];
    // The last message of a job stays until it is revoked.
    const r = await engine.ask(stream(`${S}/ts/master.m3u8`), { keep: true });
    const own = async () => (await engine.tell({ type: "jobs" })).filter((m) => m.key === r.key).map((m) => m.type);
    const before = await own();
    await engine.tell({ type: "revoke", key: r.key });
    await t.wait(500);
    const left = await t.worker.evaluate(async () => Array.fromAsync((await navigator.storage.getDirectory()).keys()));
    return { results, played, together, alone, left, kept: [...before, ...(await own())] };
  });
  await site.close();

  let bad = 0;
  const say = (name, problems, note) => {
    if (problems.length) bad++;
    console.log(problems.length ? "FAIL" : "ok  ", name.padEnd(30), problems.join("; ") || note);
  };
  for (const [name, r] of results) {
    const p = played.get(name);
    say(name, [...(await list[name][2](r)), ...(p?.error ? [`the browser: ${p.error}`] : [])], `${r.ms} ms${p ? `, plays: ${p.width}x${p.height}, ${p.seconds.toFixed(2)} s, ${p.pictures} pictures, ${p.sound} bytes of sound` : ""}`);
  }
  const [jobs, dropped] = together;
  const wrong = [];
  for (const r of jobs) wrong.push(...(await whole(r)));
  if (dropped.failed?.reason !== "stopped") wrong.push("the one that was stopped was not");
  say("four at once, a fifth stopped", wrong, `${Math.max(...jobs.map((r) => r.ms))} ms, one alone ${alone} ms`);
  say("nothing left in the file store", left.length ? [left.join()] : [], "");
  fs.rmSync(out, { recursive: true, force: true });
  say("jobs: the last message", kept.join() === "stream-done" ? [] : [kept.join() || "none"], "");
  process.exitCode = bad ? 1 : 0;
}
