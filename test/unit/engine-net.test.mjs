import assert from "node:assert/strict";
import http from "node:http";
import test, { after, before } from "node:test";
import { UserError, failure } from "../../src/offscreen/errors.js";
import { HttpError, Net, StalledError } from "../../src/offscreen/net.js";

const FILE = Uint8Array.from({ length: 200_000 }, (_, i) => (i * 7) & 255);
const page = "http://localhost/";
const net = (options) => new Net({ page, stall: 300, pause: 5, ...options });

let server;
let site;
let asked = []; // { path, range, at }
let answer; // (req, res, count of this path) of the test that runs

before(async () => {
  server = http.createServer((req, res) => {
    asked.push({ path: req.url, range: req.headers.range ?? null });
    answer(req, res, asked.filter((a) => a.path === req.url).length);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  site = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

function serving(what) {
  asked = [];
  answer = what;
}

function part(req, res, { until = Infinity } = {}) {
  const [, from, to] = req.headers.range?.match(/bytes=(\d+)-(\d*)/) ?? [];
  const start = Number(from ?? 0);
  const end = Math.min(to ? Number(to) : FILE.length - 1, start + until - 1);
  res.writeHead(from == null ? 200 : 206, { "content-length": end - start + 1, ...(from != null && { "content-range": `bytes ${start}-${end}/${FILE.length}` }) });
  return FILE.subarray(start, end + 1);
}

test("a connection that breaks is taken up where it stopped", async () => {
  serving((req, res, n) => {
    const bytes = part(req, res);
    if (n > 2) return res.end(bytes);
    res.write(bytes.subarray(0, 50_000), () => setTimeout(() => res.destroy(), 20));
  });
  const job = net();
  const { bytes } = await job.bytes(`${site}/a`, { from: 0, to: FILE.length - 1 });
  assert.deepEqual(bytes, FILE);
  assert.equal(job.received, FILE.length, "each byte counts once");
  assert.equal(asked.length, 3);
  assert.match(asked[2].range, /^bytes=[1-9]\d*-199999$/);
});

test("a server that knows no ranges sends it all again", async () => {
  serving((req, res, n) => {
    res.writeHead(200, { "content-length": FILE.length });
    if (n > 1) return res.end(FILE);
    res.write(FILE.subarray(0, 50_000), () => setTimeout(() => res.destroy(), 20));
  });
  assert.deepEqual((await net().bytes(`${site}/a`)).bytes, FILE);
  serving((req, res) => res.end(FILE));
  assert.deepEqual((await net().bytes(`${site}/a`, { from: 1000, to: 1999 })).bytes, FILE.subarray(1000, 2000));
});

test("a server that gives less than was asked for is asked for the rest", async () => {
  serving((req, res) => res.end(part(req, res, { until: 60_000 })));
  assert.deepEqual((await net().bytes(`${site}/a`, { from: 0, to: FILE.length - 1 })).bytes, FILE);
  assert.equal(asked.length, 4);
});

test("how often is asked again", async () => {
  const tries = async (status, options) => {
    serving((req, res) => res.writeHead(status).end());
    await assert.rejects(net(options).bytes(`${site}/a`), (e) => e instanceof HttpError && e.status === status);
    return asked.length;
  };
  assert.equal(await tries(403), 2);
  assert.equal(await tries(404), 2);
  assert.equal(await tries(403, { refusals: 1 }), 1);
  assert.equal(await tries(500), 5);
});

test("a server that falls silent gets one more chance", async () => {
  serving((req, res) => void res.writeHead(200, { "content-length": 10 }).write("x"));
  const from = Date.now();
  await assert.rejects(net().bytes(`${site}/a`), StalledError);
  assert.ok(Date.now() - from < 5000);
  assert.ok(asked.length <= 3, `${asked.length} requests`);
});

test("six at once for a server, whatever the number of jobs, and fewer when it is too many", async () => {
  let now = 0;
  let most = 0;
  let limit = Infinity;
  serving((req, res) => {
    now++;
    most = Math.max(most, now);
    const tooMany = now > limit;
    setTimeout(() => {
      now--;
      if (tooMany) res.writeHead(429).end();
      else res.end("ok");
    }, 15);
  });
  const jobs = [net(), net(), net()];
  await Promise.all(jobs.flatMap((job, j) => Array.from({ length: 10 }, (_, i) => job.bytes(`${site}/${j}-${i}`))));
  assert.equal(most, 6);
  limit = 2;
  await Promise.all(Array.from({ length: 12 }, (_, i) => jobs[0].bytes(`${site}/b${i}`, { tries: 20 })));
});

test("abort ends what runs and what waits, with the reason given", async () => {
  serving(() => {});
  const job = net({ stall: 60_000 });
  const all = Promise.allSettled(Array.from({ length: 9 }, (_, i) => job.branch().bytes(`${site}/${i}`)));
  await new Promise((done) => setTimeout(done, 50));
  job.abort(new UserError("errAborted"));
  for (const { reason } of await all) assert.equal(reason.key, "errAborted");
  await assert.rejects(job.text(`${site}/later`), { key: "errAborted" });
});

test("a page of the internet cannot have the local network asked", async () => {
  serving((req, res) => (req.url === "/away" ? res.writeHead(302, { location: "http://127.0.0.2:9/x" }).end() : res.end("secret")));
  const job = net({ page: "https://example.com/watch" });
  await assert.rejects(job.text(`${site}/a`), /not its own to ask/);
  await assert.rejects(net({ page: undefined }).text(`${site}/a`), /not its own to ask/);
  await assert.rejects(net().text("file:///C:/a"), /not its own to ask/);
  assert.equal(asked.length, 0);
  assert.equal(failure(await job.text(`${site}/a`).catch((e) => e)).reason, "other");
});

test("what a signed manifest names is asked for with its query, where it has to be", async () => {
  serving((req, res) => (/^\/open|sig=1$/.test(req.url) ? res.end("ok") : res.writeHead(403).end()));
  const job = net();
  job.manifest(`${site}/video/a/list.m3u8?sig=1`);
  job.manifest(`${site}/video/b/list.m3u8?sig=2`);
  assert.equal((await job.branch().bytes(`${site}/video/a/0.ts`)).bytes.length, 2);
  assert.deepEqual(asked.map((a) => a.path), ["/video/a/0.ts", "/video/a/0.ts?sig=1"]);
  await job.branch().bytes(`${site}/video/a/1.ts`);
  assert.equal(asked[2].path, "/video/a/1.ts?sig=1", "from then on at once");
  // Not where it is no use, not over a query of its own, and never elsewhere.
  serving((req, res) => res.writeHead(403).end());
  await assert.rejects(job.bytes(`${site}/video/b/0.ts`), { status: 403 });
  await assert.rejects(job.bytes(`${site}/video/a/0.ts?own=1`, { from: 0, to: 9 }), { status: 403 });
  assert.ok(!asked.some((a) => a.path.includes("own=1?") || a.path.includes("own=1&")));
  asked = [];
  await assert.rejects(job.bytes(`${site.replace("127.0.0.1", "localhost")}/video/a/0.ts`));
  assert.ok(!asked.some((a) => a.path.includes("sig")));
});

test("a server that refuses whatever does not end inside the file", async () => {
  const strict = (req, res) => {
    const [, from, to] = req.headers.range?.match(/bytes=(\d+)-(\d+)$/) ?? [];
    if (to == null || Number(to) >= FILE.length) return res.writeHead(403).end();
    res.end(part(req, res));
  };
  serving(strict);
  let size;
  const { bytes } = await net().bytes(`${site}/a`);
  assert.deepEqual(bytes, FILE);
  assert.deepEqual(asked.map((a) => a.range), [null, "bytes=0-1023", "bytes=1024-199999"]);
  serving(strict);
  const got = [];
  await net().read(`${site}/a`, { to: 2 ** 21 - 1, orWhole: true, opened: (a) => (size = a.size), write: (chunk) => void got.push(...chunk) });
  assert.equal(size, FILE.length);
  assert.deepEqual(Uint8Array.from(got), FILE);
  // One that never says how long the file is must not be asked a little at a time for ever.
  serving((req, res) => (/-\d+$/.test(req.headers.range ?? "") ? res.writeHead(206, { "content-range": "bytes 0-1023/*" }).end(FILE.subarray(0, 1024)) : res.writeHead(403).end()));
  await assert.rejects(net().bytes(`${site}/a`), { status: 403 });
  assert.ok(asked.length < 8);
});

test("manifests that the page has given are not fetched, except to see what is new", async () => {
  serving((req, res) => res.writeHead(200, { "last-modified": "Fri, 25 Dec 2026 10:00:00 GMT" }).end("new"));
  const job = net({ texts: { [`${site}/a`]: "old" } });
  assert.equal((await job.text(`${site}/a`)).text, "old");
  assert.equal(asked.length, 0);
  const { text, modified } = await job.text(`${site}/a`, { fresh: true });
  assert.deepEqual([text, modified], ["new", Date.UTC(2026, 11, 25, 10)]);
});

test("a file without end is no segment", async () => {
  serving((req, res) => res.end(FILE));
  await assert.rejects(net().bytes(`${site}/a`, { limit: 100_000 }), /too much/);
  assert.equal(asked.length, 1);
});
