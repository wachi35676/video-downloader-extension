// A new build in the extension's folder (extension/fresh.js), in a browser made
// of paper. test/e2e/fresh.mjs does the same with the installed Edge and an
// extension that was added with "Load unpacked".

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Browser, video } from "./browser.mjs";

const A = "https://cdn.example/a.mp4";
const X = "https://x.com/somebody/status/1";
const click = { source: { id: "site:1", title: "A clip", duration: 10, options: [{ kind: "file", url: A }] } };
const MINUTES = 60_000;

/** Edge has run for a while, all is quiet, and the worker has been stopped. */
async function running(servers = { [A]: video() }) {
  const edge = new Browser(servers);
  const button = edge.button();
  edge.start();
  await edge.run(1000);
  edge.kill();
  await edge.run(5 * MINUTES);
  return { edge, button };
}
const wake = (edge) => edge.worker ?? edge.start();
const good = (edge) => assert.deepEqual(edge.problems, []);

test("nothing new: one look into the folder, and none for the next minutes", async () => {
  const edge = new Browser();
  for (let i = 0; i < 10; i++) {
    edge.start();
    await edge.run(10_000);
    edge.kill();
  }
  assert.deepEqual([edge.folderReads, edge.reloads], [1, 0]);
  edge.start();
  await edge.run(10 * MINUTES); // one that is never stopped
  assert.ok(edge.folderReads >= 3 && edge.folderReads <= 5, String(edge.folderReads));
  assert.equal(edge.reloads, 0);
  good(edge);
});

test("another build after a restart of the browser: loaded again at once, and only once", async () => {
  const { edge } = await running();
  edge.folder = "build 2";
  edge.restart();
  await edge.run(1000);
  assert.deepEqual([edge.code, edge.reloads], ["build 2", 1]);
  for (let i = 0; i < 3; i++) {
    edge.restart();
    await edge.run(10 * MINUTES);
  }
  assert.equal(edge.reloads, 1);
  good(edge);
});

test("when that brings the old code all the same, it is not tried again for this build", async () => {
  const { edge } = await running();
  edge.sticks = true;
  edge.folder = "build 2";
  for (let i = 0; i < 3; i++) {
    edge.restart();
    await edge.run(10 * MINUTES);
  }
  assert.deepEqual([edge.code, edge.reloads], ["build 1", 1]);
  edge.folder = "build 3";
  edge.sticks = false;
  edge.restart();
  await edge.run(1000);
  assert.deepEqual([edge.code, edge.reloads], ["build 3", 2]);
  good(edge);
});

test("another build while Edge runs: the pages that are open get a new button", async () => {
  const { edge, button } = await running();
  const inside = edge.button({ frameId: 4, url: "https://player.example/1" });
  const other = edge.button({ tabId: 8, url: X });
  edge.folder = "build 2";
  wake(edge);
  await edge.run(10_000);
  assert.deepEqual([edge.code, edge.reloads], ["build 2", 1]);
  assert.deepEqual([button.dead, inside.dead, other.dead], [false, false, false]);
  // The scripts in the page's own world never needed the extension: they are still there.
  assert.deepEqual(edge.injected.toSorted(), ["7/0 ISOLATED dist/button.js", "7/4 ISOLATED dist/button.js", "8/0 ISOLATED dist/button.js"]);
  button.click(click);
  await edge.run(MINUTES);
  assert.deepEqual([button.state, edge.files], ["done", ["A clip.mp4"]]);
  good(edge);
});

test("somebody is still copying files: it waits until they are done", async () => {
  const { edge } = await running();
  edge.folder = "build 2";
  wake(edge);
  await edge.run(2000);
  edge.folder = null;
  await edge.run(6000);
  assert.equal(edge.reloads, 0);
  edge.folder = "build 3";
  await edge.run(5 * MINUTES);
  assert.deepEqual([edge.code, edge.reloads], ["build 3", 1]);
  good(edge);
});

test("not while a save runs, and right after it", async () => {
  const { edge, button } = await running({ [A]: video(60e6, { speed: 1e6 }) });
  edge.folder = "build 2";
  button.click(click);
  await edge.run(50_000);
  assert.deepEqual([button.state, edge.reloads], ["downloading", 0]);
  await edge.run(MINUTES);
  assert.deepEqual([button.state, edge.files], ["done", ["A clip.mp4"]]);
  assert.deepEqual([edge.code, edge.reloads], ["build 2", 1]);
  good(edge);
});

test("not under the popup, or a button that is up", async () => {
  for (const [use, end] of [[(edge) => (edge.popupOpen = true), (edge) => (edge.popupOpen = false)], [(_, button) => (button.near = true), (_, button) => (button.near = false)]]) {
    const { edge, button } = await running();
    edge.folder = "build 2";
    use(edge, button);
    wake(edge);
    await edge.run(2 * MINUTES);
    assert.equal(edge.reloads, 0);
    end(edge, button);
    await edge.run(MINUTES);
    assert.deepEqual([edge.code, edge.reloads], ["build 2", 1]);
    good(edge);
  }
});

test("a click at any moment before that is not lost", async () => {
  let later = 0;
  // The first look comes 5 s after the start, for the sake of whoever is copying.
  for (let ms = 4990; ms <= 5060; ms++) {
    const { edge, button } = await running();
    edge.folder = "build 2";
    wake(edge);
    await edge.run(ms);
    if (button.dead) break; // from here on the button says so itself
    button.click(click);
    await edge.run(2 * MINUTES);
    assert.deepEqual([button.state, edge.files], ["done", ["A clip.mp4"]], `after ${ms} ms`);
    assert.deepEqual([edge.code, edge.reloads], ["build 2", 1], `after ${ms} ms`);
    good(edge);
    later++;
  }
  assert.ok(later > 5 && later < 71, `${later} moments`);
});

test("the worker is stopped at any call of it: no circle, and every page has a button that works", async () => {
  let n = 1;
  for (let done = false; !done; n++) {
    for (const when of ["before", "after"]) {
      const { edge, button } = await running();
      const from = edge.calls;
      edge.folder = "build 2";
      edge.stopAt = (call) => {
        if (call - from !== n) return;
        edge.stopAt = null;
        return when;
      };
      wake(edge);
      await edge.run(MINUTES);
      done = !!edge.stopAt; // it makes no more calls than that
      edge.stopAt = null;
      for (let i = 0; i < 3; i++) {
        wake(edge);
        await edge.run(5 * MINUTES);
        edge.kill();
      }
      const at = `stopped ${when} call ${n}`;
      assert.ok(edge.reloads <= 1, `${at}: loaded again ${edge.reloads} times`);
      assert.equal(button.dead, false, at);
      button.click(click);
      await edge.run(MINUTES);
      assert.deepEqual([button.state, edge.files.length], ["done", 1], at);
      good(edge);
    }
  }
  assert.ok(n > 12, `${n} calls`);
});

test("added to a browser with open pages: they need not be loaded again", async () => {
  const edge = new Browser({ [A]: video() });
  const open = (tabId, url, more) => edge.button({ tabId, url, dead: true, ...more });
  const news = open(1, "https://news.example/");
  const x = open(2, X);
  open(2, "https://ads.example/", { frameId: 9 });
  open(3, "https://notx.com/x.com/");
  open(3, "https://www.youtube.com/embed/1", { frameId: 5 });
  // One that came after the extension has everything already.
  edge.button({ tabId: 4, url: "https://x.com/home" });
  edge.start();
  await edge.run(1000);
  assert.deepEqual(edge.injected.toSorted(), [
    "1/0 ISOLATED dist/button.js",
    "2/0 ISOLATED dist/button.js",
    "2/0 MAIN dist/sites/x.js",
    "2/9 ISOLATED dist/button.js",
    "3/0 ISOLATED dist/button.js",
    "3/5 ISOLATED dist/button.js",
    "3/5 MAIN dist/sites/youtube.js",
  ]);
  for (const button of [news, x]) {
    button.click(click);
    await edge.run(MINUTES);
    assert.equal(button.state, "done");
  }
  assert.equal(edge.reloads, 0);
  good(edge);
});

test("only the first start of the worker looks after the pages", async () => {
  const { edge } = await running();
  edge.button({ tabId: 9, dead: true }); // such a page cannot come up later
  wake(edge);
  await edge.run(MINUTES);
  assert.deepEqual(edge.injected, []);
  good(edge);
});

test("the manifest names sites the way fresh.js reads them", () => {
  const manifest = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "../../extension/manifest.json"), "utf8"));
  const patterns = manifest.content_scripts.filter(({ world }) => world === "MAIN").flatMap(({ matches }) => matches);
  assert.ok(patterns.length > 5);
  for (const pattern of patterns) assert.match(pattern, /^\*:\/\/\*\.[a-z0-9-]+(\.[a-z0-9-]+)+\/\*$/);
});
