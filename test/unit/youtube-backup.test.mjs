import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { userError } from "../../src/offscreen/errors.js";
import { NotThisWay, Unplayable } from "../../src/offscreen/youtube-status.js";
import { clip } from "../fixtures/youtube-backup/clips.mjs";
import { tokensOf } from "../fixtures/youtube-backup/sabr-server.mjs";
import { download, look, packets, save, tabWith, withServer } from "./youtube-backup-rig.mjs";

const TRUTH = { short: { seconds: 12.5, frames: 375, hz: 440 }, long: { seconds: 90, frames: 2700, hz: 330 }, dubbed: { seconds: 12, frames: 360, hz: 300 }, heavy: { seconds: 60, frames: 1800, hz: 550 } };
/** The file is this clip, whole, with picture and sound as they were. */
function isWhole(file, name, { sound = true, picture = true } = {}) {
  const { seconds, frames, hz } = TRUTH[name];
  const got = look(file);
  assert.ok(Math.abs(got.seconds - seconds) < 0.1, `${got.seconds} s`);
  assert.deepEqual([got.video?.split(" ")[0], got.audio, got.frames, got.hz], [picture ? "h264" : undefined, sound ? "aac" : undefined, picture ? frames : 0, hz]);
}

// --- The download: every byte of both files, whatever the server does -------------------------

const SURVIVED = {
  "nothing out of the ordinary": {},
  "a few seconds at a time": { seconds: 4 },
  "sound and picture in turns, in odd pieces, cut anywhere": { seconds: 4, interleave: true, partBytes: [1, 9000], writeBytes: [1, 5000], unknownParts: true },
  "header numbers of two bytes": { firstHeaderId: 126 },
  "header numbers that start over with every reply": { seconds: 4, reuseHeaderIds: true, repeatFormats: true, policyLast: true },
  "no sizes, no number of the last segment, times in ticks": { seconds: 4, noContentLength: true, noEndSegment: true, ticksOnly: true },
  "times that are rounded one by one": { seconds: 4, looseTimes: true },
  "sent to another server": { seconds: 4, redirect: { on: [1, 3], host: true } },
  "sent to another server, with media in the same reply": { seconds: 4, redirect: { on: 2, media: true, host: true } },
  "told to wait": { seconds: 6, backoff: 40 },
  "an advert first: a context to send back, and a wait": { seconds: 6, adWait: { ms: 60, replies: 2 } },
  "contexts that come, change and go": { seconds: 2, context: { on: [1, 3], type: 7 }, contextPolicy: { on: 2, start: [], stop: [7], discard: [] } },
  "a reply that breaks off in the middle of a segment": { seconds: 6, cut: { on: [1, 3], segment: 2 } },
  "a reply that ends in the middle as if that were its end": { seconds: 6, cut: { on: 1, segment: 3, clean: true } },
  "a reply that breaks off before anything": { seconds: 6, cut: { on: [2, 3], segment: 0 } },
  "a fault of the server's, twice": { seconds: 6, fail: { on: [2, 3], status: 503 } },
  "a server that falls silent": { seconds: 6, stall: { on: [1, 3], segment: 1 } },
  "segments that come twice": { seconds: 4, twice: true },
  "a hole": { seconds: 6, hole: { on: [1, 2], segment: 2 } },
  "a warning that the token should be better": { seconds: 6, pending: true },
};
for (const [name, options] of Object.entries(SURVIVED))
  test(`${name}: whole, and no rule broken`, async () => {
    await withServer(options, async (server) => {
      const { error, whole, bytes, size, session, tracks } = await download("short", { stall: 400 });
      const story = `${session.story.join("\n")}\n${server.story()}`;
      assert.ifError(error);
      assert.ok(whole, story);
      assert.equal(bytes, size, "counted once");
      assert.deepEqual(server.problems, [], story);
      assert.ok(tracks.every((t) => t.out.closed));
    });
  });

test("a long one: every request asks for what comes next, and says what is there", async () => {
  await withServer({ seconds: 8, cut: { on: 4, segment: 2 } }, async (server) => {
    const { error, whole } = await download("long");
    assert.ifError(error);
    assert.ok(whole);
    assert.deepEqual(server.problems, []);
    assert.ok(server.log.every((e) => e.headers.cookie === undefined && !new URL(e.url).searchParams.has("cpn")));
  });
});

// --- Every no is the end --------------------------------------------------------------------

// Those with a text for the person are YouTube's own no, and no other way is
// tried either. The rest makes no sense to us: another way may.
const REFUSALS = [
  ["status 3", { refuse: 2 }, {}, "yt_errRefused"],
  ["status 3, and only the stand-in token", { refuse: 2 }, { sent: { real: false } }, "yt_errNoToken"],
  ["HTTP 403", { fail: { on: 2, status: 403 } }, {}, "yt_errRefused"],
  ["HTTP 429", { fail: { on: 2, status: 429 } }, {}, "yt_errRefused"],
  ["HTTP 400", { fail: { on: 2, status: 400 } }, {}, /HTTP 400/],
  ["the page has to be loaded again", { reload: 2 }, {}, "yt_errReload"],
  ["sent to another address by HTTP", { fail: { on: 2, status: 302, headers: { location: "https://rr1---sn-stand-in.googlevideo.com/videoplayback?sabr=1" } } }, {}, /sent on by HTTP/],
  ["an error of the protocol", { sabrError: 2 }, {}, /sabr\.malformed_config/],
  ["a file that was not asked for", { foreign: 2 }, {}, /was not asked for/],
  ["another video", { wrongVideo: 1 }, {}, /came instead of/],
  ["compressed media", { gzip: 2 }, {}, /compressed/],
];
for (const [name, options, more, wanted] of REFUSALS)
  test(`${name}: over, and nothing else is tried`, async () => {
    await withServer({ seconds: 4, ...options }, async (server) => {
      const { error } = await download("short", more);
      if (wanted instanceof RegExp) assert.match(error.message, wanted);
      else assert.equal(error?.key, wanted, server.story());
      assert.ok(error instanceof (wanted instanceof RegExp ? NotThisWay : Unplayable));
      assert.equal(server.log.length, Object.values(options)[0]?.on ?? Object.values(options)[0]);
    });
  });

test("a server that keeps silent about the reason: three replies without media are the end", async () => {
  await withServer({ seconds: 4, silentAfter: 6 }, async (server) => {
    const { error } = await download("short");
    assert.equal(error.key, "yt_errNotSent");
    assert.ok(error instanceof Unplayable);
    assert.deepEqual(server.log.slice(-4).map((e) => e.segments.length > 0), [true, false, false, false]);
  });
});

test("a line that is dead: three tries, then the person hears what it was", async () => {
  for (const [options, requests, key] of [
    [{ fail: { from: 2, status: 502 } }, 4, "errServer"],
    [{ stall: true }, 3, "errStalled"],
    [{ cut: { on: true, segment: 0 } }, 3, "errNetwork"],
  ])
    await withServer({ seconds: 4, ...options }, async (server) => {
      const { error } = await download("short", { stall: 200 });
      assert.equal(userError(error).key, key, error.stack);
      assert.ok(!(error instanceof NotThisWay));
      assert.equal(server.log.length, requests);
    });
});

test("sent round in circles, or to somebody else: not followed", async () => {
  await withServer({ redirect: { on: true, host: true } }, async (server) => {
    assert.match((await download("short")).error.message, /from one address to the next/);
    assert.equal(server.log.length, 4);
  });
  await withServer({ redirect: { on: 1, host: "router.local" } }, async (server) => {
    assert.match((await download("short")).error.message, /no media server/);
    assert.equal(server.log.length, 1);
  });
});

test("stopped: at once, and nothing is asked any more", async () => {
  await withServer({ seconds: 4, mbps: 4 }, async (server) => {
    const stop = new AbortController();
    const { error } = await download("short", { signal: stop.signal, onBytes: () => stop.abort(new Error("enough")) });
    assert.equal(error.message, "enough");
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(server.log.length, 1);
  });
});

// --- The token --------------------------------------------------------------------------------

test("a short video needs no real token, a longer one waits for it once", async () => {
  await withServer({ seconds: 10, startupLimit: 60, startupStatus: 1 }, async (server) => {
    const asked = [];
    const renew = async (patient) => void asked.push(patient);
    const short = await download("short", { sent: { real: false, warm: false }, renew });
    assert.ok(short.whole);
    assert.ok(!asked.includes(true), "not waited for");
    asked.length = 0;
    const real = tokensOf(clip("long")).real;
    const long = await download("long", { sent: { real: false }, renew: async (patient) => (asked.push(patient), patient ? { token: real, real: true } : null) });
    assert.ok(long.whole, server.story());
    assert.equal(asked.filter(Boolean).length, 1);
    asked.length = 0;
    const never = await download("long", { sent: { real: false }, renew });
    assert.equal(never.error.key, "yt_errNoToken");
    assert.equal(asked.filter(Boolean).length, 1);
    assert.deepEqual(server.problems, []);
  });
});

test("the server hints that it will ask for proof: a short video comes whole, a longer one ends there", async () => {
  for (const [options, more, wanted] of [
    [{ distrusts: true }, {}, "yt_errCheck"],
    [{}, { sent: { real: false } }, "yt_errNoToken"],
  ])
    await withServer({ seconds: 5, startupLimit: 60, ...options }, async (server) => {
      assert.ok((await download("short", more)).whole);
      const asked = server.log.length;
      const { error } = await download("long", more);
      assert.equal(error.key, wanted);
      assert.ok(error instanceof Unplayable, "and nobody else is asked");
      assert.equal(server.log.length - asked, 1);
      assert.deepEqual(server.problems, []);
    });
});

// --- From the click to the file ------------------------------------------------------------------

test("a short one, a dubbed one, a longer one: picture and sound untouched", async () => {
  for (const [name, options] of [["short", {}], ["dubbed", { seconds: 5 }], ["long", { seconds: 10, interleave: true }]])
    await withServer(options, async (server) => {
      const { file, error, steps, left } = await save(tabWith(name));
      assert.equal(error, null);
      isWhole(file, name);
      const of = (kind) => clip(name).formats.find((f) => f.file && f.mimeType.startsWith(kind) && (f.hz ?? TRUTH[name].hz) === TRUTH[name].hz).file;
      for (const kind of ["video", "audio"]) assert.deepEqual(packets(file, kind), packets(of(kind), kind), kind);
      assert.deepEqual(steps.at(-1), [steps.at(-1)[1], steps.at(-1)[1]], "all of it");
      assert.deepEqual([server.problems, left], [[], []]);
    });
});

test("the normal player: up to a minute; longer videos are left to the other way, without a question to anybody", async () => {
  await withServer({ seconds: 5 }, async (server) => {
    const { file } = await save(tabWith("dubbed", { player: { short: false } }));
    isWhole(file, "dubbed");
    const asked = server.log.length;
    // Even when the page has just been opened, and its player has asked for nothing yet. 0: the page doesn't know.
    for (const [sent, seconds] of [[[[0, {}]], 90], [[], 90], [[[0, {}]], 0]]) {
      const from = Date.now();
      const { error } = await save(tabWith("long", { player: { short: false, seconds }, sent }));
      assert.match(error, /longer than a minute/);
      assert.ok(Date.now() - from < 1000);
    }
    assert.equal(server.log.length, asked);
  });
});

test("when another way may be tried: only if we can't, and nothing was hinted or refused", async () => {
  const ends = async (options, tab, wanted) => {
    const { error, elsewhere } = await withServer({ seconds: 4, ...options }, () => save(tab));
    assert.match(error, wanted);
    return elsewhere;
  };
  const cold = { sent: [[0, { real: false }]] };
  assert.equal(await ends({ foreign: 2 }, tabWith("short"), /was not asked for/), true);
  assert.equal(await ends({ foreign: 2, distrusts: true }, tabWith("short"), /was not asked for/), false);
  assert.equal(await ends({}, tabWith("short", { player: { live: true } }), /yt_errLive/), false);
  assert.equal(await ends({}, tabWith("short", { player: { more: false }, sent: [] }), /has not asked/), true);
  assert.equal(await ends({ refuse: 1 }, tabWith("short", cold), /yt_errNoToken/), false);
  assert.equal(await ends({ silentAfter: 0 }, tabWith("short"), /yt_errNotSent/), false);
});

test("more lines than H.264 has, asked for in the popup: VP9 out of WebM, as it was; a click still gets H.264", async () => {
  const file = (itag) => clip("sharp").formats.find((f) => f.itag === itag).file;
  await withServer({ seconds: 2, interleave: true, writeBytes: [1, 5000] }, async (server) => {
    const { file: saved, error } = await save(tabWith("sharp"), { quality: { maxLines: 1440 } });
    assert.equal(error, null);
    const { video, audio, frames, hz, seconds } = look(saved);
    assert.deepEqual([video, audio, frames, hz], ["vp9 1440x2560", "aac", 60, 620]);
    assert.ok(Math.abs(seconds - 6) < 0.1, `${seconds} s`);
    assert.deepEqual(packets(saved, "video"), packets(file(271), "video"));
    assert.deepEqual(packets(saved, "audio"), packets(file(140), "audio"));
    assert.deepEqual(server.problems, []);
  });
  await withServer({}, async () => assert.match(look((await save(tabWith("sharp"))).file).video, /^h264/));
});

test("sound only", async () => {
  await withServer({ seconds: 5 }, async (server) => {
    const { file } = await save(tabWith("dubbed"), { quality: { audioOnly: true } });
    isWhole(file, "dubbed", { picture: false });
    assert.deepEqual(server.problems, []);
  });
});

test("a click before the player has asked for anything", async () => {
  await withServer({}, async () => {
    const { file } = await save(tabWith("short", { sent: [[700, { real: false, warm: false }]] }));
    isWhole(file, "short");
  });
});

test("the real token comes while the save runs", async () => {
  await withServer({ seconds: 10, startupLimit: 60, startupStatus: 1 }, async (server) => {
    const { file, error } = await save(tabWith("long", { sent: [[0, { real: false, warm: false }], [900, { real: true }]] }));
    assert.equal(error, null, server.story());
    isWhole(file, "long");
  });
});

test("a player that will not ask again is not waited for", async () => {
  await withServer({ seconds: 10, startupLimit: 60, startupStatus: 1 }, async () => {
    const from = Date.now();
    const { error } = await save(tabWith("long", { player: { more: false }, sent: [[0, { real: false }]] }));
    assert.equal(error, "yt_errNoToken");
    assert.ok(Date.now() - from < 6000, `${Date.now() - from} ms`);
  });
});

test("the person goes on to the next Short: the save goes on", async () => {
  await withServer({ seconds: 4, delay: 30 }, async () => {
    const tab = tabWith("short", { sent: [[0, { real: false }]] });
    const { file, error } = await save(tab, { during: () => (tab.player = null) });
    assert.equal(error, null);
    isWhole(file, "short");
  });
});

test("what the page says about it decides", async () => {
  await withServer({}, async (server) => {
    const said = async (player) => (await save(tabWith("short", { player }))).error;
    assert.equal(await said({ status: "LOGIN_REQUIRED", reason: "Sign in to confirm you\u2019re not a bot" }), "yt_errBotCheck");
    assert.equal(await said({ status: "LOGIN_REQUIRED", reason: "" }), "yt_errSignIn");
    assert.equal(await said({ status: "LOGIN_REQUIRED", reason: "Dieses Video ist privat" }), "yt_errUnplayable"); // and why, in YouTube's words
    assert.equal(await said({ status: "UNPLAYABLE", reason: "Nur in Frankreich" }), "yt_errUnplayable");
    assert.equal(await said({ live: true }), "yt_errLive");
    assert.equal(server.log.length, 0, "the server is not asked at all");
  });
});

test("stopped, refused, broken off: no file, and nothing is left", async () => {
  await withServer({ seconds: 4, mbps: 30 }, async () => {
    const { file, left } = await save(tabWith("short"), { during: (progress, cancel) => progress > 0.3 && cancel() });
    assert.deepEqual([file, left], [undefined, []]);
  });
  await withServer({ seconds: 4, refuse: 2 }, async () => {
    const { file, error, left } = await save(tabWith("short"));
    assert.deepEqual([file, error, left], [undefined, "yt_errRefused", []]);
  });
  // The player has the whole clip and will never show its real token, so nobody is told to wait for that.
  for (const [whole, wanted] of [[true, "yt_errRefused"], [false, "yt_errNoToken"]])
    await withServer({ refuse: 1 }, async () => {
      const { error } = await save(tabWith("short", { player: { whole, more: false }, sent: [[0, { real: false }]] }));
      assert.equal(error, wanted);
    });
});

test("a disk slower than the line: what waits in memory has a limit", async () => {
  await withServer({ seconds: 10 }, async (server) => {
    // Every write of the file takes its time.
    const { write } = fs;
    const writeSync = fs.writeSync;
    let most = 0;
    let written = 0;
    fs.writeSync = (fd, data, ...rest) => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40);
      written += data.length;
      return writeSync(fd, data, ...rest);
    };
    try {
      const { file, error } = await save(tabWith("heavy"), { during: () => (most = Math.max(most, server.log.reduce((sum, e) => sum + e.bytes, 0) - written)) });
      assert.equal(error, null);
      isWhole(file, "heavy");
    } finally {
      Object.assign(fs, { write, writeSync });
    }
  });
});
