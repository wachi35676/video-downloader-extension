// The button with the real worker, in the installed Edge, on the bench: one
// click is one file, whatever gets lost on the way. (button.mjs has a stand-in
// for the worker, and looks at everything else.)
//
//   npm run build && node test/e2e/button-worker.mjs

import fs from "node:fs";
import path from "node:path";
import { serve } from "../bench/server.mjs";
import { probe, start } from "../kit.mjs";

const site = await serve();
const t = await start("button-worker", { fresh: true });
const { page, wait } = t;

let failed = 0;
function check(what, ok, ...detail) {
  if (!ok) failed++;
  console.log(ok ? "  ok  " : "  FAIL", what, ...(ok ? [] : detail.map((d) => JSON.stringify(d))));
}
async function until(is, ms = 30_000) {
  for (const end = Date.now() + ms; ; await wait(60)) {
    const value = await is();
    if (value || Date.now() > end) return value;
  }
}

const files = () => t.files().sort();
async function open(name) {
  await page.mouse.move(3, 3);
  await page.goto(`${site.url}/pages/${name}.html`);
  await wait(1200);
  for (const file of files()) fs.rmSync(path.join(t.downloads, file), { force: true });
}
/** Points at a video and waits for its button. */
async function over(what) {
  await page.locator(what).first().scrollIntoViewIfNeeded();
  const b = await page.locator(what).first().boundingBox();
  const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
  await page.mouse.move(x - 20, y - 10);
  await page.mouse.move(x, y, { steps: 4 });
  return until(async () => {
    const on = await t.button();
    return on && on.x > b.x && on.y >= b.y && on.y < b.y + b.height && on;
  }, 8000);
}
async function press(b) {
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 4 });
  await page.mouse.down();
  await page.mouse.up();
}
const state = (wanted, ms) => until(async () => (await t.button())?.state === wanted, ms);

try {
  const id = new URL(t.worker.url()).host;
  // A page of the extension's own, which outlives the worker.
  const helper = await t.ctx.newPage();
  await helper.goto(`chrome-extension://${id}/icons/icon128.png`);
  await page.bringToFront();
  const cdp = await t.ctx.newCDPSession(page);
  /** Runs text in the button's own world. */
  const inside = (text) =>
    helper.evaluate(`(async () => {
      const tab = (await chrome.tabs.query({})).find((one) => one.url.startsWith("${site.url}"));
      const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => { ${text} } });
      return r?.result;
    })()`);
  const stopWorker = async () => {
    const { targetInfos } = await cdp.send("Target.getTargets");
    const worker = targetInfos.find((one) => one.type === "service_worker" && one.url.startsWith(`chrome-extension://${id}`));
    if (worker) await cdp.send("Target.closeTarget", { targetId: worker.targetId });
    return !!worker;
  };

  await open("plain");
  await press(await over("video"));
  check("a click, a file", (await state("done")) && files().length === 1, files(), await t.button());
  if (files()[0]) console.log("       ", JSON.stringify(probe(path.join(t.downloads, files()[0]))));

  await open("plain");
  await inside(`
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    let n = 0;
    chrome.runtime.sendMessage = async (m) => {
      const answer = await send(m);
      (globalThis.log ??= []).push([m.type, m.id]);
      return m.type === "save" && !n++ ? undefined : answer;
    };`);
  await press(await over("video"));
  check("the worker's answer gets lost: still one file", (await state("done")) && (await wait(4000), files().length === 1), files(), await t.button(), await inside("return globalThis.log"));

  await open("plain");
  await inside(`
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = (m) => (m.type === "save" && (send(m), send(m)), send(m));`);
  await press(await over("video"));
  check("the same message three times at once: still one file", (await state("done")) && (await wait(4000), files().length === 1), files(), await t.button());

  for (const ms of [0, 60, 250]) {
    await open("plain");
    await page.evaluate(() => (document.querySelector("video").src = "/slow/b.mp4"));
    await wait(1500);
    await press(await over("video"));
    await wait(ms);
    const stopped = await stopWorker();
    const done = await state("done", 90_000);
    check(`the browser stops the worker ${ms} ms after the click: one file all the same`, stopped && done && files().length === 1, { stopped }, files(), await t.button());
  }

  await open("two");
  await page.evaluate(() => document.querySelectorAll("video").forEach((v) => (v.src = "/slow/b.mp4")));
  await wait(1500);
  await press(await over("#one"));
  await state("downloading", 15_000);
  await press(await over("#two"));
  check("the same file in two players, both clicked: both get their answer", (await state("done", 90_000)) && (await over("#one")) && (await state("done", 90_000)), await t.button());
  console.log("        files:", files().length);

  // A new build in the folder: the worker loads the extension again by itself (extension/fresh.js).
  await open("two");
  await over("#one");
  const old = t.ctx.serviceWorkers().at(-1);
  await wait(11_000); // the browser refuses a second loading right after the first
  await over("#one");
  await old.evaluate(() => chrome.runtime.reload()).catch(() => {});
  check("the extension is loaded again: its old button goes", await until(async () => !(await page.locator("[data-video-button]").count()), 5000));
  await until(() => t.ctx.serviceWorkers().some((one) => one !== old), 20_000);
  await wait(4000);
  await page.mouse.move(3, 3);
  const b = await over("#one");
  check("… and the page that was open gets the new one", b && (await page.locator("[data-video-button]").count()) === 1, b);
  await press(b ?? { x: 0, y: 0, width: 1, height: 1 });
  check("… which works", (await state("done")) && files().length === 1, files(), await t.button());
} catch (e) {
  check("got to its end", false, e.stack.split("\n").slice(0, 4));
} finally {
  await t.close();
  await site.close();
}
console.log(failed ? `${failed} failed` : "all good");
process.exit(failed ? 1 : 0);
