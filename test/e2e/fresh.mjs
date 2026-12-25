// A new build in the extension's folder (extension/fresh.js), in the installed
// Edge, with an extension that was added the way a person does it: once, with
// "Load unpacked", and kept over restarts. The awkward moments are in
// test/unit/fresh.test.mjs.
//
//   node test/e2e/fresh.mjs
//
// One story in five parts; each goes on where the one before ended.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { serve } from "../bench/server.mjs";
import { launch, until, wait } from "../edge.mjs";
import { probe, ROOT } from "../kit.mjs";

const home = path.join(ROOT, ".test", "fresh");
const folder = path.join(home, "extension");
// As it is now: files may be edited while this waits for a browser.
const source = path.join(home, "source");
fs.rmSync(source, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
fs.cpSync(path.join(ROOT, "extension"), source, { recursive: true });
const read = (name) => fs.readFileSync(path.join(source, name), "utf8");
const write = (name, text) => fs.writeFileSync(path.join(folder, name), text);

/** Puts build `n` into the folder, as somebody does who copies files over the old ones. */
function put(n, version) {
  fs.cpSync(source, folder, { recursive: true, filter: (from) => !from.endsWith("build.js") });
  write("manifest.json", JSON.stringify({ ...JSON.parse(read("manifest.json")), ...(version && { version }), version_name: `build ${n}` }));
  // Nobody wants to wait minutes for each look.
  const often = read("fresh.js").replace("EVERY = 3 * 60_000", "EVERY = 6000").replace("SOON = 15_000", "SOON = 2000").replace("COPYING = 5000", "COPYING = 1000");
  assert.match(often, /EVERY = 6000;[\s\S]+SOON = 2000;[\s\S]+COPYING = 1000;/);
  write("fresh.js", often);
  // Which build is running, and how often was the extension loaded? (storage.session
  // is empty after that.) And no notification on the screen of whoever uses this PC.
  write(
    "mark.js",
    `globalThis.build = ${n};
chrome.notifications.create = async (id) => id;
(async () => {
  const { counted } = await chrome.storage.session.get("counted");
  if (counted) return;
  await chrome.storage.session.set({ counted: true });
  const { loads = 0 } = await chrome.storage.local.get("loads");
  await chrome.storage.local.set({ loads: loads + 1 });
})();\n`
  );
  write("background.js", `import "./mark.js";\n${read("background.js")}`);
  write("dist/button.js", `${read("dist/button.js")};document.documentElement.dataset.build = "${n}";`);
  write("dist/build.js", `export const BUILD = "test ${n}";\n`);
}

const site = await serve();
const PLAIN = `${site.url}/pages/plain.html`;
let b; // the browser (../edge.mjs)
let id; // the extension's

/** The build that the worker is running, or null. */
const inWorker = async () => {
  const worker = await b.worker(id);
  return worker ? b.run(worker.targetId, "globalThis.build ?? null").catch(() => null) : null;
};
/** Runs `code` in a page of the extension, which wakes its worker. */
async function inside(code) {
  const { targetId } = await b.send("Target.createTarget", { url: `chrome-extension://${id}/icons/icon128.png`, background: true });
  try {
    return await until("a page of the extension", () => b.run(targetId, `chrome.runtime?.id && chrome.runtime.sendMessage({ type: "wake up" }).catch(() => {}).then(async () => [await (${code})])`).catch(() => null)).then(([value]) => value);
  } finally {
    await b.send("Target.closeTarget", { targetId });
  }
}
const loads = () => inside(`chrome.storage.local.get("loads").then((x) => x.loads)`);
const inPage = (page) => page.run("Number(document.documentElement.dataset.build) || null");
const say = (text) => console.log(`     ${text}`);

/** One click on the video's button, and exactly one good file. */
async function save(page, seconds = 8) {
  const before = b.files();
  await page.reach();
  await page.press();
  return saved(page, before, seconds);
}
async function saved(page, before, seconds = 8) {
  const state = await until("the button to say how it ended", async () => /^(done|failed)$/.exec((await page.button())?.state ?? "")?.[0], 90_000);
  assert.equal(state, "done");
  await wait(500);
  const files = b.files().filter((name) => !before.includes(name));
  assert.equal(files.length, 1, `one file, not ${JSON.stringify(files)}`);
  const facts = probe(path.join(b.downloads, files[0]));
  assert.ok(facts.video && facts.audio && Math.abs(facts.seconds - seconds) < 0.3, JSON.stringify(facts));
  await page.leave();
  return `${facts.name}, ${facts.seconds} s, ${facts.video} ${facts.audio}`;
}

const parts = {
  async "added while a page is open: the page gets its button, and need not be loaded again"() {
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    fs.mkdirSync(folder, { recursive: true });
    put(1);
    b = await launch(home, { first: true });
    const page = await b.open(PLAIN);
    await wait(1000);
    assert.equal(await inPage(page), null);
    id = await b.loadUnpacked(folder);
    await until("the button's script in the page", async () => (await inPage(page)) === 1);
    say(await save(page));
    assert.equal(await inWorker(), 1);
    await b.settle(id);
  },

  async "Edge is started again, and there is a new version in the folder"() {
    const before = await loads();
    await b.close();
    put(2, "99.1");
    b = await launch(home);
    const from = Date.now();
    const page = await b.open(PLAIN); // at once, so that it meets the old worker
    await until("the worker", () => b.worker(id));
    const seen = new Set();
    await until("the new worker", async () => {
      const build = await inWorker();
      if (build) seen.add(build);
      return build === 2;
    });
    say(`builds seen in the worker: ${[...seen].join(", ")}; the new one after ${Date.now() - from} ms`);
    const about = await b.manage(`Promise.all([chrome.developerPrivate.getExtensionInfo("${id}"), 0]).then(([i]) => [i.location, i.state, i.version])`);
    assert.deepEqual([about[0], about[1]], ["UNPACKED", "ENABLED"], "still added the same way");
    assert.match(about[2], /99\.1|build 2/);
    assert.equal(await inPage(page), 2);
    say(await save(page));
    await wait(10_000);
    assert.equal((await loads()) - before, 2, "with Edge, and once more: not in circles");
  },

  async "a new build while a video is being saved: first the video"() {
    const page = await b.open(PLAIN);
    const other = await b.open(PLAIN);
    await page.run(`document.querySelector("video").src = "/pace/60/a.mp4"`);
    await b.send("Target.activateTarget", { targetId: page.targetId });
    const before = b.files();
    const loadsBefore = await loads();
    await page.reach();
    await page.press();
    await until("the download", async () => (await page.button())?.state === "downloading");
    put(3, "99.1");
    await wait(9000); // it has looked into the folder by now
    assert.deepEqual([(await page.button())?.state, await inWorker()], ["downloading", 2]);
    say(await saved(page, before));
    await until("the new worker", async () => (await inWorker()) === 3);
    await until("the new button", async () => (await inPage(page)) === 3 && (await inPage(other)) === 3);
    say(await save(page));
    assert.equal((await loads()) - loadsBefore, 1);
    await other.close();
  },

  async "a click just when the extension is being loaded again"() {
    const page = await b.open(PLAIN);
    await b.send("Target.setDiscoverTargets", { discover: true });
    let good = 0;
    let gone = 0; // the old button had left already, and whoever clicks sees that
    const moments = [0, 0, 30, 60, 100, 200, 400];
    for (const ms of moments) {
      const before = b.files();
      await page.reach();
      await inside("1");
      const worker = await until("the worker", () => b.worker(id));
      const ended = new Promise((resolve) => {
        const off = b.on((m) => m.method === "Target.targetDestroyed" && m.params.targetId === worker.targetId && (off(), resolve()));
      });
      b.run(worker.targetId, "chrome.runtime.reload()").catch(() => {});
      await Promise.race([ended, wait(5000)]);
      await wait(ms);
      const up = await page.button();
      if (up) {
        await page.press();
        await saved(page, before);
        good++;
      } else gone++;
      await page.leave();
      await until("the button's script in the page", async () => (await inWorker()) === 3 && (await inPage(page)) === 3);
      await wait(500);
    }
    assert.ok(good > 1, `${good} clicks came in time`);
    say(`${good} of ${good} clicks saved, one file each; ${gone} times the button had gone before the click`);
  },

  async "switched off and on again under an open page"() {
    const page = await b.open(PLAIN);
    await page.reach();
    const turn = (on) => b.manage(`chrome.management.setEnabled("${id}", ${on})`);
    await turn(false);
    await page.leave();
    await page.moveTo(300, 200);
    await wait(1500);
    assert.deepEqual([await page.button(), await page.run(`document.querySelector("[data-video-button]")`)], [null, null], "no dead button stays");
    await page.leave();
    await turn(true);
    await page.run(`document.documentElement.dataset.build = ""`);
    await until("the button's script in the page", async () => (await inPage(page)) === 3);
    say(await save(page));
  },
};

let bad = 0;
try {
  for (const [name, part] of Object.entries(parts)) {
    const from = Date.now();
    try {
      await part();
      console.log(`ok   ${name} (${((Date.now() - from) / 1000).toFixed(1)} s)`);
    } catch (e) {
      bad++;
      console.log(`FAIL ${name} (${((Date.now() - from) / 1000).toFixed(1)} s)\n     ${e.message.split("\n").slice(0, 12).join("\n     ")}`);
      if (!b) break;
    }
  }
} finally {
  await b?.close().catch(console.error);
  await site.close();
}
console.log(`\n${Object.keys(parts).length - bad} of ${Object.keys(parts).length} parts`);
process.exitCode = bad ? 1 : 0;
