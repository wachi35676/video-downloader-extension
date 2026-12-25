// The button on the video, in the installed Edge, on pages that make it hard
// (test/bench/pages/button-*.html). A stand-in takes the worker's place: it
// notes what the button sends and says what a check wants it to say, so every
// state can be asked for and nothing is downloaded. What comes out of a click
// for real is `npm run bench`.
//
//   node test/e2e/button.mjs                 everything
//   node test/e2e/button.mjs click rtl       some of it
//   node test/e2e/button.mjs pictures        every state on white, black and busy video: .test/button/shots

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import { restPlugin } from "../../scripts/rest.mjs";
import { MEDIA, makeMedia, serve } from "../bench/server.mjs";
import { ROOT, start } from "../kit.mjs";

// --- The extension with a stand-in for its worker ------------------------------------------

const WORKER = `
globalThis.got = []; // what the button sent
globalThis.answer = { ok: true }; // what it is told: any value, "" for nothing at all, "never" for a worker that hangs
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  got.push({ ...message, tabId: sender.tab.id, documentId: sender.documentId });
  if (answer === "never") return true;
  if (answer) sendResponse(typeof answer === "function" ? answer(message) : answer);
});
// As extension/fresh.js does it: loaded again, the extension gives open pages the new button. (Only when a check asked for it, and that late.)
chrome.storage.local.get("refill").then(async ({ refill }) => {
  if (refill == null) return;
  await chrome.storage.local.remove("refill");
  await new Promise((done) => setTimeout(done, refill));
  for (const tab of await chrome.tabs.query({ url: "http://*/*" })) {
    const target = { tabId: tab.id, allFrames: true };
    await chrome.scripting.executeScript({ target, func: () => void (globalThis.comesLater = true) });
    await chrome.scripting.executeScript({ target, files: ["dist/button.js"] });
  }
});
// Says how a save is going; resolves to the button's answer: does the person see it?
globalThis.tell = (state, save = got.findLast((m) => m.type === "save")) =>
  chrome.tabs.sendMessage(save.tabId, { type: "save-state", id: save.id, progress: null, paused: false, live: false, silent: false, reason: null, text: null, ...state }, save.documentId ? { documentId: save.documentId } : { frameId: 0 });
`;

// What src/page/capture says about recording a video.
const RECORD = `
export const whyNot = (video) => (video.currentSrc.includes("guarded") ? "file" : null);
export const lookAt = (video) => (video.dataset.gone ? null : { time: video.currentTime });
export const elementAt = ([index, name]) => document.querySelectorAll(name)[index] ?? null;
`;

// A site with a script of ours: localhost, where a page can say what the script knows about a video, and how fast it is.
const SITE = `
import { site } from "./src/page/site.js";
site({
  name: "bench",
  resolve: async (video) => {
    await new Promise((done) => setTimeout(done, window.slowly ?? 0));
    return window.whichIsIt?.(video) ?? null;
  },
});
`;

async function standIn(to) {
  const from = path.join(ROOT, "extension");
  fs.rmSync(to, { recursive: true, force: true });
  for (const part of ["_locales", "icons"]) fs.cpSync(path.join(from, part), path.join(to, part), { recursive: true });
  const { name, version, default_locale, host_permissions, content_scripts } = JSON.parse(fs.readFileSync(path.join(from, "manifest.json"), "utf8"));
  const manifest = { manifest_version: 3, name, version, default_locale, host_permissions, content_scripts: [...content_scripts.slice(0, 1), { js: ["dist/site.js"], matches: ["*://*.localhost/*"], run_at: "document_start", all_frames: true, world: "MAIN" }], background: { service_worker: "worker.js" }, permissions: ["scripting", "storage"] };
  fs.writeFileSync(path.join(to, "manifest.json"), JSON.stringify(manifest));
  fs.writeFileSync(path.join(to, "worker.js"), WORKER);
  await build({ absWorkingDir: ROOT, stdin: { contents: SITE, resolveDir: ROOT }, outfile: path.join(to, "dist/site.js"), bundle: true, format: "iife", target: "chrome120", logLevel: "error" });
  await build({ absWorkingDir: ROOT, entryPoints: ["src/page/capture/link.js"], outfile: path.join(to, "dist/capture-link.js"), bundle: true, format: "iife", target: "chrome120", logLevel: "error" });
  await build({ absWorkingDir: ROOT, entryPoints: ["src/button/door.js"], outfile: path.join(to, "dist/button.js"), bundle: true, format: "iife", target: "chrome120", logLevel: "error", plugins: [restPlugin({ absWorkingDir: ROOT, target: "chrome120", plugins: [{ name: "record", setup: (b) => b.onLoad({ filter: /[\\/]button[\\/]record\.js$/ }, () => ({ contents: RECORD })) }] })] });
}

makeMedia();
const clip = (name, ...from) => fs.existsSync(path.join(MEDIA, name)) || execFileSync("ffmpeg", ["-v", "error", "-y", ...from, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", name], { cwd: MEDIA });
clip("silent.mp4", "-i", "a.mp4", "-an");
clip("white.mp4", "-f", "lavfi", "-i", "color=c=white:s=1280x720:r=5:d=20");
clip("black.mp4", "-f", "lavfi", "-i", "color=c=black:s=1280x720:r=5:d=20");

// --- Tools ---------------------------------------------------------------------------------------

const site = await serve();
const other = await serve();
const foreign = other.url.replace("127.0.0.1", "localhost"); // another site, which gets a process of its own, and has a script
const extension = path.join(ROOT, ".test/button/extension");
await standIn(extension);
// BUTTON_LANG=ja: with the texts of another language
const { BUTTON_LANG } = process.env;
const t = await start("button", { extension, args: BUTTON_LANG ? [`--lang=${BUTTON_LANG}`] : [] });
const { page, wait } = t;
let { worker } = t;
const cdp = await t.ctx.newCDPSession(page);
await cdp.send("Runtime.enable");
const broken = []; // exceptions out of the button's script
const onException = ({ exceptionDetails: d }) => {
  const text = d.exception?.description ?? d.text;
  if (/chrome-extension/.test(`${d.url} ${text}`)) broken.push(text);
};
cdp.on("Runtime.exceptionThrown", onException);

let failed = 0;
function check(what, ok, ...detail) {
  if (!ok) failed++;
  console.log(ok ? "  ok  " : "  FAIL", what, ...(ok ? [] : detail.map((d) => JSON.stringify(d))));
}
async function until(is, ms = 5000) {
  for (const end = Date.now() + ms; ; await wait(40)) {
    const value = await is();
    if (value || Date.now() > end) return value;
  }
}

const button = (ms) => until(() => t.button(), ms);
/** The button once it is on this one: a moment ago it may have been on another. */
const buttonOn = (at, ms) => until(async () => ((b) => b && inside(b, at) && b)(await t.button()), ms);
const gone = (ms) => until(async () => !(await t.drawn()), ms);
const state = (wanted, ms) => until(async () => (await t.button())?.state === wanted, ms);
const got = (type = "save") => worker.evaluate((type) => got.filter((m) => m.type === type), type);
/** Does something, and resolves to the save that comes of it. */
async function saveFrom(work, ms = 3000) {
  const before = (await got()).length;
  await work();
  return until(async () => (await got())[before], ms);
}
const tell = (state) => worker.evaluate((state) => tell(state), state);
const answers = (answer) => worker.evaluate((a) => void (answer = a), answer);
const near = (a, b, by = 1.5) => Math.abs(a - b) <= by;
const touching = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const inside = (a, b) => a.x >= b.x - 0.5 && a.y >= b.y - 0.5 && a.x + a.width <= b.x + b.width + 0.5 && a.y + a.height <= b.y + b.height + 0.5;

async function open(name) {
  await page.mouse.move(3, 3);
  await page.goto(/^http/.test(name) ? name : `${site.url}/pages/${name}.html`, { waitUntil: "load" });
  await page.waitForFunction(() => [...document.querySelectorAll("video:not([preload=none])")].every((v) => v.readyState > 1), null, { timeout: 8000 }).catch(() => {});
  await worker.evaluate(() => ((got.length = 0), (answer = { ok: true })));
}
const box = (what, frame = page) => (typeof what === "string" ? frame.locator(what).first().boundingBox() : what);

const bring = (what) => page.locator(what).first().scrollIntoViewIfNeeded();

/** Moves onto something the way a hand does; `at`: which part of it. */
async function over(what, at = [0.5, 0.5], frame) {
  const b = await box(what, frame);
  const [x, y] = [b.x + b.width * at[0], b.y + b.height * at[1]];
  await page.mouse.move(x - 24, y - 16);
  await wait(30);
  await page.mouse.move(x, y, { steps: 4 });
  return b;
}
async function away() {
  await page.mouse.move(3, 3);
  await gone();
}
const middle = (b) => [b.x + b.width / 2, b.y + b.height / 2];
async function press(b) {
  await page.mouse.move(...middle(b), { steps: 4 });
  await page.mouse.down();
  await page.mouse.up();
}
/** Where the button was in the next while: every place and state it was painted in. */
const watch = (ms, frame = page) =>
  frame.evaluate(async (ms) => {
    const seen = [];
    for (const end = performance.now() + ms; performance.now() < end; await new Promise(requestAnimationFrame)) {
      const host = document.querySelector("[data-video-button]");
      if (!host?.matches(":popover-open")) continue;
      const { x, y } = host.getBoundingClientRect();
      const place = `${Math.round(x)} ${Math.round(y)}`;
      if (seen.at(-1) !== place) seen.push(place);
    }
    return seen;
  }, ms);

/** What a screen reader gets: the button's name, and what was announced. */
async function heard() {
  const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
  const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: "[data-video-button]" });
  const { nodes } = await cdp.send("Accessibility.queryAXTree", { nodeId });
  const live = nodes.find((n) => n.role?.value === "status");
  const texts = (id) => {
    const n = nodes.find((n) => n.nodeId === id);
    return !n ? "" : n.role?.value === "StaticText" ? n.name.value : (n.childIds ?? []).map(texts).join(" ");
  };
  return { name: nodes.find((n) => n.role?.value === "button")?.name.value, status: live && texts(live.nodeId).trim() };
}

/** Where a part of the button is, inside its closed shadow root ("icon", "label" …), how wide it is, and how wide its words are. */
async function part(name) {
  const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
  const find = (node, is) => {
    const { attributes = [], shadowRoots = [], children = [] } = node;
    if (is(Object.fromEntries(attributes.flatMap((a, i) => (i % 2 ? [] : [[a, attributes[i + 1]]]))))) return node;
    for (const inner of [...shadowRoots, ...children]) {
      const hit = find(inner, is);
      if (hit) return hit;
    }
    return null;
  };
  const host = find(root, (a) => "data-video-button" in a);
  const { nodeId } = find(host, (a) => a.class?.split(" ").includes(name));
  const { object } = await cdp.send("DOM.resolveNode", { nodeId });
  const measure = function () {
    const range = document.createRange();
    range.selectNodeContents(this);
    const { x, y, width } = this.getBoundingClientRect();
    return { x, y, width, words: range.getBoundingClientRect().width };
  };
  return (await cdp.send("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: `${measure}`, returnByValue: true })).result.value;
}

// --- The checks -----------------------------------------------------------------------------------

const groups = {
  async basics() {
    await open("plain");
    const video = await over("video");
    const b = await button();
    check("shows when the pointer is on a video", b && !b.covered && b.state === "idle", b);
    check("in its top right corner", b && near(video.x + video.width - b.x - b.width, 12) && near(b.y - video.y, 12), b, video);
    check("has a name", (await heard()).name === "Download this video", await heard());
    await wait(1500);
    check("is still there after a moment", await t.button());
    check("fades with the pointer at rest", await gone(4000));
    await page.mouse.move(video.x + 200, video.y + 200);
    check("comes back when it moves", await button(1500));
    await page.mouse.move(...middle(b), { steps: 5 });
    await wait(4500);
    check("stays while the pointer is on it", await t.button());
    await page.mouse.move(3, 3);
    check("goes when the pointer leaves", await gone(2000));
    // Crosses it; on a busy PC that may take longer than a hand needs, and then the button is right to come.
    await page.evaluate(() => ((window.times = []), addEventListener("pointermove", () => times.push(performance.now()))));
    let took;
    for (let i = 0; i < 5; i++) {
      await gone();
      await wait(1100); // sooner than that it is right to come back at once
      await page.mouse.move(video.x + 100, video.y - 20);
      await page.evaluate(() => (times.length = 0));
      const flashes = watch(700);
      await wait(60);
      for (let y = 10; y < video.height; y += 60) await page.mouse.move(video.x + 100, video.y + y);
      await page.mouse.move(video.x + 100, video.y + video.height + 20);
      const seen = await flashes;
      took = Math.round(await page.evaluate(() => times.at(-1) - times[0]));
      if (took < 100) return check(`does not flash when the pointer only crosses (in ${took} ms)`, seen.length === 0, seen);
    }
    check("the PC is too busy to cross a video quickly", false, took);
  },

  async which() {
    await open("button-which");
    const cases = { product: true, tiny: false, invisible: false, inside: false, stack: "a.mp4", ad: "b.mp4", camera: false, first: "a.mp4", beside: false, hero: false };
    for (const [id, want] of Object.entries(cases)) {
      await away();
      await page.locator(`#${id}`).scrollIntoViewIfNeeded();
      await over(`#${id}`, id === "hero" ? [0.5, 0.25] : undefined);
      if (!want) {
        await wait(900);
        check(`none for "${id}"`, !(await t.drawn()));
        continue;
      }
      const b = await button();
      if (want === true || !b) check(`shows for "${id}"`, b);
      else {
        const save = await saveFrom(() => press(b));
        check(`"${id}" is the one that is to be seen`, save?.video.src.endsWith(want), save?.video.src);
        await tell({ state: "cancelled" });
      }
    }
  },

  async hidden() {
    await open("painted");
    await page.waitForFunction(() => [...document.querySelectorAll(".player")].every((p) => p.querySelector("video").style.opacity === "0"), null, { timeout: 8000 }).catch(() => {});
    for (const id of ["canvas", "closed", "stream"]) {
      await page.locator(`#${id}`).scrollIntoViewIfNeeded();
      await away();
      const at = await over(`#${id}`);
      const b = await button();
      check(`the video is hidden, its picture is painted ("${id}")`, b && !b.covered && near(at.x + at.width - b.x - b.width, 12) && near(b.y - at.y, 12), b, at);
      const save = await saveFrom(() => press(b ?? at));
      check("… and a click is for the video itself", save?.video.src.endsWith("a.mp4"), save?.video.src);
      await tell({ state: "cancelled" }).catch(() => {});
    }
    for (const [name, ids] of [["button-hidden-around", ["opacity", "visibility", "plain"]], ["button-hidden-preview", ["card", "waiting", "badge"]]]) {
      await open(name);
      for (const id of ids) {
        await page.locator(`#${id} .player, #${id}.box`).first().scrollIntoViewIfNeeded();
        await away();
        await over(`#${id}`);
        await wait(900);
        check(`${name}: none for "${id}"`, !(await t.drawn()));
      }
    }
    await bring("#next");
    const next = await buttonOn(await over("#next"));
    const save = await saveFrom(() => press(next));
    check("with the next clip lying ready: the one that is to be seen", save?.video.src.endsWith("a.mp4"), save?.video.src);
  },

  async covered() {
    await open("button-covered");
    await over("#link");
    let b = await button();
    check("under a link, on a video that takes no part in clicks", b && !b.covered, b);
    await page.evaluate(() => menu.showPopover());
    await wait(400);
    b = await t.button();
    check("above a menu that opens later", b && !b.covered, b);
    check("… and not on it", b && !touching(b, await box("#menu")), b);
    await page.evaluate(() => menu.hidePopover());

    for (const id of ["layer", "poster"]) {
      await bring(`#${id}`);
      b = await buttonOn(await over(`#${id}`));
      check(`through a ${id} over the video`, b && !b.covered, b);
    }

    await bring("#owner");
    b = await buttonOn(await over("#owner", [0.4, 0.6]));
    const dots = await box("#dots");
    check("below the site's own button in that corner", b && !touching(b, dots) && b.y < dots.y + dots.height + 16, b, dots);
    await page.evaluate(() => (events.length = 0));
    await press(dots);
    await page.mouse.move(...middle(await box("#row1")), { steps: 5 });
    await wait(300);
    await page.mouse.down();
    await page.mouse.up();
    await wait(200);
    b = await t.button();
    check("out of the way of the menu that opens there", !b || !touching(b, await box("#rows")), b);
    check("… whose entries can be clicked", (await page.evaluate(() => events)).includes("click row1") && !(await got()).length, await page.evaluate(() => events));

    // A menu that a component opens right under the pointer, over the button.
    await open("button-covered"); // the place it had found for a video of that size is forgotten with the page
    await over("#link");
    b = await button();
    await page.mouse.move(...middle(b), { steps: 3 });
    await wait(400);
    await page.evaluate(() => (openTray(true), (events.length = 0)));
    await page.mouse.down();
    await page.mouse.up();
    await wait(500);
    check("a component's own menu over the button: the click is the menu's", (await page.evaluate(() => events)).includes("click tray") && !(await got()).length, await page.evaluate(() => events), (await got()).length);
    b = await t.button();
    check("… and the button makes room", b && !touching(b, { x: 500, y: 90, width: 180, height: 120 }), b);
    await page.evaluate(() => (openTray(false), (window.chatty = true)));
    await away();
    await over("#link");
    check("a chat beside it that scrolls all the time changes nothing", await button(3000));
    await page.evaluate(() => (window.chatty = false));

    await page.evaluate(() => scrollTo(0, 120));
    await over("#link", [0.5, 0.8]);
    b = await button();
    check("below the page's sticky header", b && b.y >= 64 && !b.covered, b);
    await page.evaluate(() => scrollTo(0, 0));

    for (const how of ["dark", "light"]) {
      await over("#link", [0.2, 0.5]);
      const before = await button();
      await page.evaluate((how) => veil.classList.add("open", how), how);
      check(`goes when the page is dimmed for a dialog (${how})`, before && (await gone(2500)), before);
      await page.evaluate(() => (veil.className = "veil"));
    }
    for (const what of ["modal", "part"]) {
      await page.evaluate((what) => (what === "part" ? part.shadowRoot.querySelector("dialog") : modal).showModal(), what);
      await over("#link", [0.2, 0.4]);
      await wait(900);
      check(`none behind a modal dialog${what === "part" ? " inside a component" : ""}`, !(await t.drawn()));
      await page.evaluate(() => (part.shadowRoot.querySelector("dialog").close(), modal.close()));
    }
    await page.evaluate(() => lightbox.showModal());
    const film = await over("#lightbox video");
    b = await button();
    check("on the video inside a modal dialog", b && !b.covered && inside(b, film), b, film);
    await press(b);
    check("… and a click there works", await state("preparing"));
    check("… and the dialog stays open", await page.evaluate(() => lightbox.open));
  },

  async click() {
    await open("button-covered");
    const events = () => page.evaluate(() => events.splice(0));
    await page.evaluate(() => {
      const field = Object.assign(document.createElement("input"), { id: "field" });
      document.querySelector("header").append(field);
      field.focus();
    });
    await over("#layer", [0.3, 0.5]);
    let b = await button();
    await page.evaluate(() => {
      window.slow = [];
      new PerformanceObserver((list) => list.getEntries().forEach((e) => e.name === "pointerup" && slow.push(Math.round(e.duration)))).observe({ type: "event", durationThreshold: 16 });
    });
    await events();
    await press(b);
    const from = Date.now();
    const quick = await until(async () => (await page.evaluate(() => document.querySelector("[data-video-button]").dataset.state)) === "preparing", 1000);
    const took = Date.now() - from;
    check("shows at once that the click was taken", quick && took < 100, { took });
    await wait(300);
    console.log("       to the next picture:", await page.evaluate(() => slow), "ms");
    check("the page sees nothing of the click", (await events()).length === 0);
    check("the video plays on", await page.evaluate(() => !document.querySelector("#layer video").paused));
    check("the focus stays where it is", await page.evaluate(() => document.activeElement.id === "field"));
    check("one save", (await got()).length === 1);
    check("… of this video", (await got())[0]?.video.src.endsWith("b.mp4"));
    await press(await t.button());
    await wait(200);
    check("a click on a running save does nothing", (await got()).length === 1 && (await events()).length === 0);
    await tell({ state: "cancelled" });

    b = await buttonOn(await over("#link"));
    await page.mouse.move(...middle(b));
    await page.mouse.dblclick(...middle(b));
    await wait(300);
    await tell({ state: "done" });
    await page.mouse.down();
    await page.mouse.up();
    await wait(200);
    check("a double click saves once, however fast the save", (await got()).length === 2, (await got()).length);
    check("no link is followed", await page.evaluate(() => location.hash === ""));
    await page.mouse.down({ button: "right" });
    await page.mouse.up({ button: "right" });
    await page.mouse.down({ button: "middle" });
    await page.mouse.up({ button: "middle" });
    await wait(200);
    check("other mouse buttons do nothing", (await got()).length === 2 && (await events()).length === 0);

    await bring("#poster");
    b = await buttonOn(await over("#poster"));
    const before = b.state;
    await page.evaluate(([x, y]) => {
      const at = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, detail: 1, isPrimary: true, pointerType: "mouse" };
      const target = document.elementFromPoint(x, y);
      for (const type of ["pointerdown", "pointerup"]) target.dispatchEvent(new PointerEvent(type, at));
      target.dispatchEvent(new MouseEvent("click", at));
      const host = document.querySelector("[data-video-button]");
      host.click();
      for (const type of ["pointerdown", "pointerup", "click"]) host.dispatchEvent(new PointerEvent(type, { ...at, detail: 0 }));
    }, middle(b));
    await wait(300);
    check("a page's script cannot press it", (await got()).length === 2 && (await t.button())?.state === before);

    await events();
    await page.mouse.move(...middle(b));
    await page.mouse.down();
    await page.mouse.move(b.x - 60, b.y + 90, { steps: 3 });
    await page.mouse.up();
    await wait(300);
    check("pressed, and let go elsewhere: nothing", (await got()).length === 2 && (await events()).length === 0);
    await page.mouse.click(b.x - 60, b.y + 90);
    check("clicks beside it are the page's", (await events()).some((e) => e.startsWith("click")));
  },

  // An ordinary download says four things, one after the other, on a button of
  // one size. And wherever on it the first click was: the next one there, by
  // habit, never comes down on something else.
  async steady() {
    await open("button-covered");
    await over("#layer", [0.3, 0.5]);
    let b = await button();
    const spot = [b.x + 2, b.y + b.height / 2]; // the far end, which a narrower button would give up
    await page.mouse.move(...spot, { steps: 4 });
    await wait(400);
    await page.evaluate(() => (events.length = 0));
    const again = async () => (await page.mouse.down(), await page.mouse.up(), page.evaluate(() => events.length));
    const look = async () => ({ ...(await box("[data-video-button]")), icon: (await part("icon")).x, word: (await part("label")).x });
    const before = await look();
    const word = await part("label");
    check("it is as wide as its first word needs, and no wider", near(word.width, word.words, 0.6), word);
    await saveFrom(again);
    const says = { preparing: null, "how much is not known": {}, "7 %": { progress: 0.07 }, "42 %": { progress: 0.42 }, "99 %": { progress: 0.99 }, paused: { progress: 0.99, paused: true }, saved: { state: "done" } };
    for (const [what, news] of Object.entries(says)) {
      if (news) await tell({ state: "downloading", ...news });
      await wait(60);
      const now = await look();
      check(`the button, its icon and the start of its word stay where they are: ${what}`, Object.keys(before).every((k) => near(before[k], now[k], 0.6)), before, now);
      const heard = await again();
      check("… and one more click there does nothing", !heard && (await got()).length === 1, heard, (await got()).length);
    }

    // A message is longer. A click at its far end makes it short again.
    await tell({ state: "failed", reason: "network" });
    await wait(500);
    const long = await look();
    check("a message begins in the same corner", near(long.x + long.width, before.x + before.width) && near(long.y, before.y) && long.width > before.width + 20, long, before);
    const far = [long.x + 4, long.y + long.height / 2];
    await page.mouse.move(...far, { steps: 4 });
    await wait(1100);
    await saveFrom(again);
    await state("preparing", 1500);
    const short = await look();
    const heard = await again();
    check("where only the message was, a second click is not the page's", short.x > far[0] && !heard && (await got()).length === 2, short, far, heard, (await got()).length);
    await wait(2100);
    check("… for two seconds", (await again()) > 0);

    // After "Saved" a click means "again": but only when somebody had the time to read it.
    b = await t.button();
    await page.mouse.move(...middle(b), { steps: 4 });
    await tell({ state: "done" });
    await wait(500);
    await again();
    await wait(200);
    check("a click right after the end does not save it twice", (await got()).length === 2, (await got()).length);
    await wait(800);
    check("… one that is meant does", await saveFrom(again));
  },

  // Most frames never have a video in them. There the larger part of the script stays outside.
  async door() {
    const doors = () =>
      worker.evaluate(async () => {
        const [{ id: tabId }] = await chrome.tabs.query({ url: "http://*/*" });
        const all = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: () => ((door) => (!door ? "none" : door.get ? "shut" : "open"))(Object.getOwnPropertyDescriptor(globalThis, "videoButton")) });
        return all.map((one) => one.result).join(" ");
      });
    await open(`${site.url}/pages/button-feed.html?videos=0`);
    await page.mouse.move(400, 300, { steps: 5 });
    await page.mouse.wheel(0, 300);
    await page.keyboard.press("Tab");
    await page.mouse.click(420, 320);
    await wait(700);
    check("without a video only the door is there", (await doors()) === "shut", await doors());
    await page.evaluate(() => {
      const video = Object.assign(document.createElement("video"), { id: "late", src: "/media/a.mp4", muted: true, autoplay: true, loop: true, width: 480, height: 270 });
      addEventListener("loadstart", (e) => (window.began = Math.round(performance.timeOrigin + e.timeStamp)), { capture: true, once: true });
      document.body.prepend(video);
      scrollTo(0, 0);
    });
    check("it opens when one begins to load", await until(async () => (await doors()) === "open", 3000), await doors());
    const save = await saveFrom(async () => press((await buttonOn(await over("#late"))) ?? { x: 0, y: 0, width: 2, height: 2 }));
    const began = await page.evaluate(() => window.began);
    check("… and nothing of it was missed", near(save?.video.since, began, 1), save?.video.since, began);

    // The popup asks every frame.
    await open(`${site.url}/pages/button-feed.html?videos=0`);
    const list = await worker.evaluate(async () => {
      const [{ id: tabId }] = await chrome.tabs.query({ url: "http://*/*" });
      return (await chrome.scripting.executeScript({ target: { tabId }, func: () => globalThis.videoButton.list() }))[0].result;
    });
    check("the popup gets its answer from any frame", list?.videos.length === 0 && list.url === page.url() && (await doors()) === "open", list);

    // A page was loaded again to record a video, and its player has loaded nothing yet: the recorder's way out of
    // the page (src/page/capture/link.js) calls for the button.
    await page.mouse.move(-20, -20); // a pointer over the page would have opened it already
    await page.goto(`${site.url}/pages/button-empty.html`, { waitUntil: "load" });
    const before = await doors();
    await worker.evaluate(async () => {
      const [{ id: tabId }] = await chrome.tabs.query({ url: "http://*/*" });
      await chrome.scripting.executeScript({ target: { tabId }, files: ["dist/capture-link.js"] });
    });
    await page.evaluate(() => postMessage({ type: "vdl:recorder" }, "*", [new MessageChannel().port1]));
    check("a recorder calls it in before anything loads", before === "shut" && (await until(async () => (await doors()) === "open", 3000)), before, await doors());
    await worker.evaluate(async () => {
      const [{ id: tabId }] = await chrome.tabs.query({ url: "http://*/*" });
      await tell({ state: "recording", waiting: "play" }, { tabId, id: "of the page before" });
    });
    await over("#a");
    check("… so that it can say what to do", (await button()) && (await heard()).name === "Waiting for the video. Press play to record it", await heard());

    // An element of the page's own may have the name.
    await open("two");
    await page.evaluate(() => (document.querySelector("video").id = "videoButton"));
    await over("video");
    check("a page's element of that name changes nothing", await button());
  },

  async touch() {
    await open("button-covered");
    const { x, y, width, height } = await box("#layer");
    const tap = async (x, y) => {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      await wait(60);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    await tap(x + width / 2, y + height / 2);
    const b = await button();
    check("a tap on the video shows it", b);
    await page.evaluate(() => (events.length = 0));
    await tap(...middle(b));
    check("a tap on it saves", await state("preparing", 2000));
    await wait(400);
    check("… and the page sees nothing of it", !(await page.evaluate(() => events.length)), await page.evaluate(() => events));
    await tell({ state: "cancelled" });
    check("it goes by itself: no pointer will leave", await gone(7000));
    // Two quick taps are a "like" on many sites, also where the button is about to come up.
    const sent = (await got()).length;
    const corner = [x + width - 60, y + 28];
    await tap(...corner);
    await wait(80);
    await tap(...corner);
    await wait(400);
    const taps = await page.evaluate(() => events.filter((e) => e.startsWith("touchstart")).length);
    check("a double tap in its corner is the page's", taps === 2 && (await got()).length === sent, { taps });
  },

  async states() {
    await open("plain");
    const video = await over("video");
    await press(await button());
    const says = async (what, news, name) => {
      const seen = await tell(news);
      await wait(120);
      const h = await heard();
      check(what, h.name === name && seen === true, { h, seen });
      return h;
    };
    check("preparing", (await heard()).name === "Preparing" && (await heard()).status === "Preparing", await heard());
    await says("downloading, how much is not known", { state: "downloading" }, "Saving");
    let h = await says("downloading, 42 %", { state: "downloading", progress: 0.426 }, "Saving, 42%");
    check("… but only the change of state is announced", h.status === "Saving", h);
    await says("never 100 % before it is there", { state: "downloading", progress: 1 }, "Saving, 99%");
    await says("paused", { state: "downloading", progress: 0.5, paused: true }, "Paused, 50%");
    await says("paused, as the browser asks", { state: "downloading", progress: 0.99, paused: true, text: "The browser asks if you want to keep it" }, "Paused. The browser asks if you want to keep it");
    h = await says("saved", { state: "done" }, "Saved. Download again");
    check("… announced", h.status === "Saved. Download again", h);
    await page.mouse.move(3, 3);
    await wait(2000);
    check("… and stays a moment, wherever the pointer is", (await t.button())?.state === "done");
    check("… but not for good", await gone(4000));
    await over("video");
    check("the video is still marked as saved", (await button())?.state === "done");
    await press(await t.button());
    check("a click saves it again", await until(async () => (await got()).length === 2, 2000));
    await says("saved without its sound", { state: "done", silent: true }, "Saved. Without sound. Download again");
    await says("saved, but not as good as the site has it", { state: "done", lesser: 360 }, "Saved. Only in 360p. Download again");

    await wait(1100);
    await press(await t.button());
    await says("a recording", { state: "recording", live: true }, "Recording. Stop and save");
    await t.shot("recording");
    await wait(1100);
    await press(await t.button());
    check("a click stops it", (await until(async () => (await got("save-stop")).length === 1, 2000)) && (await heard()).name === "Saving", await heard());
    await says("… and until it is saved, it says so", { state: "recording", live: true }, "Saving");
    await tell({ state: "done" });

    const reasons = {
      offline: "No internet connection. Try again",
      network: "The site isn't responding. Try again",
      refused: "The site refused the download. Try again",
      gone: "The site no longer has this video. Try again",
      notVideo: "Couldn't find the video file. Play the video, then try again",
      notFound: "Couldn't find the video file. Play the video, then try again",
      protected: "This video is protected. It can't be downloaded",
      disk: "Couldn't write the file to disk. Try again",
      diskFull: "Not enough disk space. Try again",
      blocked: "The browser blocked the file. Try again",
      other: "Couldn't download this video. Try again",
    };
    for (const [reason, name] of Object.entries(reasons)) await says(`failed: ${reason}`, { state: "failed", reason }, name);
    await says("failed, and the worker knows more", { state: "failed", reason: "refused", text: "This video is private" }, "This video is private. Try again");
    h = await t.button();
    check("a message keeps to the video's corner", h && near(video.x + video.width - h.x - h.width, 12) && near(h.y - video.y, 12), h);
    const before = (await got()).length;
    await wait(1100);
    await press(h);
    check("a click tries again", (await state("preparing", 1500)) && (await until(async () => (await got()).length === before + 1, 2000)));
    await open("two");
    await over("video");
    await press(await button());
    await state("preparing");
    await tell({ state: "cancelled" });
    check("cancelled by the person: as if nothing had been", await state("idle", 1500));
  },

  // There is no file, but the video can be recorded while the page plays it: src/page/capture.
  async recording() {
    await open("two");
    await over("#two");
    await press(await button());
    check("says whether the video could be recorded", (await until(async () => (await got())[0], 2000))?.canRecord === true);
    // The person is about to click something else when the offer comes up under the pointer.
    await wait(1100);
    await tell({ state: "failed", reason: "notFound", record: true });
    await page.mouse.down();
    await page.mouse.up();
    await wait(300);
    check("offers it; a click that was on its way does not agree to it", (await t.button())?.state === "failed" && (await got()).length === 1, (await t.button())?.state, (await got()).length);
    const length = await page.evaluate(() => document.querySelector("#two").duration);
    check("… says that the page is loaded again, and how long it takes", (await heard()).name === `Couldn't find the video file. Reload the page and record it, about ${Math.ceil(length / 10) * 10} sec`, await heard(), length);
    await tell({ state: "failed", reason: "notFound", record: true, takes: 290, typed: true });
    await wait(200);
    check("… and what is lost by that", (await heard()).name === "Couldn't find the video file. Reload the page and record it, about 5 min. What you typed on this page will be lost", await heard());
    await wait(1000);
    await press(await t.button());
    const save = await until(async () => (await got())[1], 2000);
    check("a click asks for it, and says what was read", save?.record === true && save.typed === true && save.look && save.id !== (await got())[0].id, save);
    await page.reload();
    await worker.evaluate(() => void (got.at(-1).documentId = undefined)); // this document is gone
    await over("#one", [0.3, 0.5]);
    check("the new page knows nothing of it at first", (await button())?.state === "idle");
    await tell({ state: "recording", waiting: "play" });
    await wait(200);
    check("until it plays: says what to do, on whichever video", (await heard()).name === "Waiting for the video. Press play to record it", await heard());
    await tell({ state: "recording", waiting: "advert" });
    await wait(200);
    check("during an advert there is nothing to do", (await heard()).name === "Waiting for the video. Recording starts after the advert", await heard());
    await tell({ state: "recording", progress: 0.12, path: [1, "video"] });
    await over("#two");
    check("then the right one has it", await until(async () => (await heard()).name === "Recording 12%. Keep this page open, or click to stop", 3000), await heard());
    await over("#one", [0.3, 0.5]);
    check("… and the other one has not", await state("idle", 3000));
    await over("#two");
    await state("recording", 3000);
    await press(await t.button());
    check("a click calls it off", (await until(async () => (await got("save-stop"))[0], 2000))?.id === (await got("save-stop"))[0]?.id && (await heard()).name === "Stopping", await heard());
    await tell({ state: "cancelled", path: [1, "video"] });
    check("… and then it is as if nothing had been", await state("idle", 2000));

    await wait(1000);
    await press(await t.button());
    await until(async () => (await got()).length === 1, 2000);
    await tell({ state: "failed", reason: "notFound", record: true });
    await page.evaluate(() => void (document.querySelector("#two").dataset.gone = true));
    await wait(1100);
    const sent = (await got()).length;
    await press(await t.button());
    await wait(400);
    check("when it cannot be recorded any more, the button says so and sends nothing", (await got()).length === sent && (await heard()).name === "Couldn't find the video file. Play the video, then try again", await heard());
  },

  async silence() {
    await open("plain");
    await over("video");
    await answers("");
    await press(await button());
    check("a worker that does not answer: the click shows all the same", (await t.button())?.state === "preparing");
    check("… then the button says so", await state("failed", 8000));
    check("… and offers another try", (await heard()).name === "The extension didn't answer. Try again", await heard());
    let sent = await got();
    check("… after three tries with one id", sent.length === 3 && new Set(sent.map((m) => m.id)).size === 1, sent.map((m) => m.id));
    await answers({ ok: true });
    await wait(500); // to read it
    await press(await t.button());
    check("which then works", (await state("preparing", 1500)) && (await until(async () => (await got()).length === 4, 2000)) && (await got())[3].id !== sent[0].id);

    // News of the save is an answer, too.
    await tell({ state: "cancelled" });
    await wait(1100);
    await worker.evaluate(() => ((got.length = 0), (answer = "")));
    await press(await button());
    await until(async () => (await got()).length, 2000);
    await tell({ state: "downloading", progress: 0.1 });
    await wait(2500);
    sent = await got();
    check("nothing is sent again once there is news", sent.length === 1 && (await t.button())?.state === "downloading", sent.length);

    // Nothing is heard for ten seconds: the button asks.
    await worker.evaluate(() => void (answer = (m) => (m.type === "save-check" ? { state: "downloading", progress: 0.7 } : { ok: true })));
    check("asks when it hears nothing", await until(async () => (await got("save-check")).length, 14_000));
    await wait(200);
    check("… and shows the answer", (await heard()).name === "Saving, 70%", await heard());
    await worker.evaluate(() => void (answer = () => ({ state: "cancelled" })));
    check("a save nobody knows any more is given up", await state("idle", 14_000));

    // The site's script never gets an answer: meanwhile the worker knows nothing of the save, and is not asked.
    await open(`${foreign}/pages/two.html`);
    await worker.evaluate(() => void (answer = (m) => (m.type === "save-check" ? { state: "cancelled" } : { ok: true })));
    await page.evaluate(() => (window.slowly = 60_000));
    await over("video");
    const slow = await saveFrom(async () => press(await button()), 15_000);
    check("a site's script that hangs: the click is not forgotten", slow?.siteError === "bench: timeout" && (await t.button())?.state === "preparing" && !(await got("save-check")).length, slow);

    // Only our own scripts are asked. A page could name any address.
    await open("two");
    await page.evaluate(() =>
      addEventListener(
        "vdl:ask",
        (e) => {
          window.wasAsked = true;
          e.preventDefault();
          dispatchEvent(new CustomEvent("vdl:answer", { detail: JSON.stringify({ n: JSON.parse(e.detail).n, source: { id: "x", options: [{ kind: "file", url: "https://example.com/" }] } }) }));
        },
        true
      )
    );
    await over("video");
    const own = await saveFrom(async () => press(await button()));
    check("a page without a script of ours is not asked", own?.source === null && !(await page.evaluate(() => window.wasAsked)), own);
  },

  // The extension is loaded again, as after an update, or is taken away, while the page is open.
  async updated() {
    let reloaded = Date.now();
    const mayReload = () => wait(Math.max(0, reloaded + 11_100 - Date.now())); // the browser switches an extension off that does this too often
    const reload = async (refill) => {
      await mayReload();
      reloaded = Date.now();
      if (refill != null) await worker.evaluate((refill) => chrome.storage.local.set({ refill }), refill);
      const old = worker;
      await old.evaluate(() => chrome.runtime.reload()).catch(() => {});
      return until(() => (worker = t.ctx.serviceWorkers().find((w) => w !== old)), 15_000);
    };
    const hosts = () => page.locator("[data-video-button]").count();
    /** Presses the button in the moment in which its extension goes. (Too late, the click is the page's: again.) */
    const pressed = async (refill) => {
      for (let tries = 0; tries < 5; tries++) {
        await open("plain");
        await over("video");
        const b = await button();
        await page.mouse.move(...middle(b), { steps: 4 });
        await page.evaluate(() => ((window.clicks = 0), addEventListener("click", () => clicks++)));
        await answers(""); // the old worker gets nothing done any more
        await mayReload();
        const back = reload(refill);
        await wait(20 + tries * 30);
        await page.mouse.down();
        await page.mouse.up();
        const early = await until(async () => (await page.evaluate(() => document.querySelector("[data-video-button]")?.dataset.state)) === "preparing", 300);
        await back;
        if (early && !(await page.evaluate(() => clicks))) return true;
        await wait(1500);
      }
      return false;
    };

    await open("plain");
    const near = () => worker.evaluate(async () => { const [tab] = await chrome.tabs.query({ active: true }); return (await chrome.tabs.sendMessage(tab.id, { type: "save-near" }).catch(() => null)) ?? null; });
    check("nobody is near the button: it says nothing", (await near()) === null, await near());
    await mayReload();
    await over("video");
    let b = await button();
    check("somebody is: it asks for a moment", (await near()) === true);
    await reload();
    check("the extension goes: the button is gone, too", (await gone(3000)) && (await until(async () => !(await hosts()), 1000)), await hosts());
    await page.evaluate(() => ((window.clicks = 0), addEventListener("click", () => clicks++)));
    await page.mouse.click(...middle(b));
    check("… and the click there is the page's", (await page.evaluate(() => clicks)) === 1);

    await open("plain");
    await mayReload();
    await over("video");
    b = await button();
    await reload(500);
    await wait(1500);
    await over("video", [0.4, 0.6]);
    b = await button(4000);
    check("the new one takes over in the open page", b?.state === "idle" && (await hosts()) === 1, b, await hosts());
    check("… and works", await saveFrom(() => press(b)));

    check("(a click in between)", await pressed(900));
    const save = await until(async () => (await got())[0], 6000);
    await wait(1500);
    check("a click in between is taken over by the new button", save && (await got()).length === 1 && (await t.button())?.state === "preparing" && (await hosts()) === 1, (await got()).length, await t.button(), await hosts());
    check("… and the page sees nothing of it", !(await page.evaluate(() => clicks)));

    check("(a click, and no new button comes)", await pressed());
    check("then it says what to do", (await state("failed", 6000)) && (await heard()).name === "The extension was stopped. Reload the page, then try again", await heard());
    const before = await page.evaluate(() => performance.timeOrigin);
    await wait(1100);
    await press(await t.button());
    await page.waitForFunction((before) => performance.timeOrigin !== before && document.readyState === "complete", before, { timeout: 8000 }).catch(() => {});
    check("a click reloads the page", (await page.evaluate(() => performance.timeOrigin)) !== before);
    await wait(500);
    await over("video");
    b = await button();
    check("which brings a button that works", b?.state === "idle" && (await hosts()) === 1 && (await saveFrom(() => press(b))), b);
  },

  async shapes() {
    await open("button-shapes");
    // How far the picture lies inside the element: [left and right, top and bottom]
    const bars = { wide: [106.7, 0], tall: [0, 125.6], attop: [0, 0], none: [73, 20] };
    const round = { round16: 16, round40: 40, circle: 150, cropped: 24 };
    for (const id of ["wide", "tall", "cover", "attop", "none", "round16", "round40", "circle", "cropped", "turned", "scaled", "zoomed", "small", "smallest", "strip", "narrow"]) {
      await away();
      await page.locator(`#${id}`).scrollIntoViewIfNeeded();
      let b = await over(`#${id}`);
      const [dx, dy] = bars[id] ?? [0, 0];
      const picture = { x: b.x + dx, y: b.y + dy, width: b.width - 2 * dx, height: b.height - 2 * dy };
      b = await button();
      const isSmall = picture.width < 320 || picture.height < 110;
      const margin = isSmall ? 8 : picture.width > 900 ? 16 : 12;
      const right = b && picture.x + picture.width - b.x - b.width;
      const top = b && b.y - picture.y;
      let ok = b && !b.covered && near(right, top);
      if (round[id]) {
        // The button's own corner is inside the curve.
        const r = round[id];
        ok &&= right >= margin - 1 && (right >= r || Math.hypot(r - right, r - top) < r - 1) && right < 60;
      } else ok &&= near(right, margin);
      check(`"${id}": in the picture's corner${isSmall ? ", as an icon" : ""}`, ok && b.width < 40 === isSmall, { b, picture });
    }
    await t.shot("shapes");
  },

  async off() {
    const set = (off) => worker.evaluate((off) => chrome.storage.local.set({ off }), off);
    try {
      await open("plain");
      await over("video");
      const b = await button();
      check("on: there it is", b);
      await set({ everywhere: true, sites: [] });
      check("switched off everywhere: gone at once from an open page", await gone(500));
      await over("video", [0.4, 0.4]);
      check("… and does not come back", !(await button(1500)));
      await page.evaluate(() => ((window.seen = 0), addEventListener("click", () => seen++, true)));
      await page.mouse.click(...middle(b));
      check("… and a click there is the page's", (await page.evaluate(() => seen)) === 1 && !(await got()).length);
      await set({ everywhere: false, sites: [] });
      check("on again: back at once", await button(1000));
      await set({ everywhere: false, sites: ["localhost"] });
      await over("video", [0.5, 0.4]);
      check("off on another site: no matter", await button(1000));
      await set({ everywhere: false, sites: ["127.0.0.1"] });
      check("off on this site", await gone(500));
      await open("plain");
      await over("video");
      check("… also on a page loaded later", !(await button(1500)));
      // An embedded player of another site goes with the page it is in.
      await page.evaluate((src) => document.body.prepend(Object.assign(document.createElement("iframe"), { src, id: "in", width: 700, height: 420 })), `${foreign}/pages/plain.html`);
      await page.evaluate(() => scrollTo(0, 0));
      await wait(1500);
      await over("#in", [0.5, 0.4]);
      check("… nor in a frame of another site", !(await button(1500)));
      await set({ everywhere: false, sites: [] });
      await over("#in", [0.45, 0.4]);
      check("… until it is on again", await button(2000));
    } finally {
      await set({ everywhere: false, sites: [] });
    }
  },

  /** Edge's own bar over a video, see BAR in main.js. It is no part of the page: only where it would be can be checked. */
  async bar() {
    await open("button-shorts");
    await page.evaluate(() => document.querySelector(".controls").remove());
    const v = await over("video", [0.5, 0.6]);
    const bar = { x: v.x + v.width / 2 - 38, y: v.y + 20, width: 76, height: 40 };
    const first = await button();
    check("the button is beside it", first && !touching(first, bar), first, bar);
    await press(first);
    await wait(500);
    await tell({ state: "failed", reason: "refused" });
    await wait(700);
    let b = await t.button();
    check("a message is below it, also with the pointer where the button was", b?.state === "failed" && !touching(b, bar), b, bar);
    await t.shot("bar");
    await wait(600);
    await press(b);
    await over("video", [0.5, 0.6]);
    await tell({ state: "cancelled" });
    await wait(700);
    b = await t.button();
    check("… and after it the button is in its corner again", b && near(b.y, first.y), b, first);
    await page.evaluate(() => (document.querySelector(".short").style.width = "310px"));
    await wait(700);
    check("no room beside it: the icon only", (await t.button())?.width < 40, await t.button());
  },

  async players() {
    await open("button-shorts");
    await over("#player");
    let b = await button();
    const menu = await box("#menu");
    await wait(400);
    check("Shorts: keeps clear of the menu in the corner", b && !touching(b, menu) && near(b.y, menu.y + 48, 12), b, menu);
    let seen = await watch(1500);
    check("… and does not jump about", seen.length === 1, seen);
    await press(b);
    check("… and can be clicked", await state("preparing", 1500));
    await tell({ state: "failed", reason: "network" });
    await wait(200);
    check("… and its messages keep clear, too", !touching(await t.button(), menu), await t.button());
    await t.shot("shorts");

    await open("button-embed");
    for (const id of ["big", "small"]) {
      await away();
      const frame = await (await page.$(`#${id}`)).contentFrame();
      const f = await over(`#${id}`);
      b = await button();
      const later = await box("#later", frame);
      check(`embedded player (${id}): below its buttons`, b && inside(b, f) && b.y >= later.y + later.height, b, later);
      seen = await watch(1200, frame);
      check("… and does not jump about", seen.length === 1, seen);
      await press(b);
      check("… and can be clicked, and the player goes on", (await state("preparing", 1500)) && (await frame.evaluate(() => !document.querySelector("video").paused)));
      await tell({ state: "cancelled" });
    }
    await over("#big", [0.4, 0.6]);
    await button();
    await t.shot("embed");
  },

  async scrolling() {
    await open("button-covered");
    const v = await over("#link", [0.5, 0.9]);
    await button();
    await page.evaluate(() => scrollTo(0, 160));
    await page.mouse.move(v.x + 300, v.y + 100, { steps: 3 });
    await wait(900);
    let b = await t.button();
    check("in the part of a video that is to be seen", b && b.y >= 64 && b.y < 64 + 40, b);
    // The browser moves the two together, also while the page is busy.
    await page.evaluate(() => scrollTo(0, 0));
    await wait(900);
    const moving = (how) => page.evaluate(async (how) => {
      const host = document.querySelector("[data-video-button]");
      const video = document.querySelector("#link video");
      const seen = new Set();
      for (let i = 0; i < 60; i++) {
        const step = i % 30 < 15 ? 1 : -1;
        if (how === "transform") document.querySelector("#link").style.transform = `translateY(${(i % 30 < 15 ? i % 30 : 30 - (i % 30)) * 3}px)`;
        else scrollBy(0, step * (how === "fast" ? 3 : 1)); // the video's top stays in the window
        for (const end = performance.now() + 12; performance.now() < end; );
        // Right after the next picture: before it, the browser has not moved the button yet.
        await new Promise((done) => requestAnimationFrame(() => {
          const after = new MessageChannel();
          after.port1.onmessage = done;
          after.port2.postMessage(0);
        }));
        if (host.matches(":popover-open")) seen.add(Math.round(host.getBoundingClientRect().top - video.getBoundingClientRect().top));
      }
      document.querySelector("#link").style.transform = "";
      return [...seen];
    }, how);
    for (const how of ["slow", "fast", "transform"]) {
      await page.mouse.move(v.x + 300 + how.length, v.y + 100, { steps: 3 });
      await wait(700);
      const apart = await moving(how);
      check(`does not wobble while ${how === "transform" ? "the page moves the player" : `the page scrolls (${how})`}`, apart.length === 1, apart);
    }
  },

  async recycled() {
    await open("button-recycled");
    const at = { x: (await page.evaluate(() => innerWidth)) / 2, y: 300 };
    await page.mouse.move(at.x - 20, at.y - 20);
    await page.mouse.move(at.x, at.y, { steps: 3 });
    let b = await button();
    check("feed: shows on the first post", b);
    await press(b);
    await page.mouse.move(at.x, at.y, { steps: 3 });
    await tell({ state: "done" });
    check("… which is saved", await state("done", 1500));
    for (let post = 1; post <= 4; post++) {
      await page.mouse.wheel(0, 400);
      await wait(700);
      b = await button(3000);
      const player = await page.evaluate(() => players.findIndex((p) => { const r = p.getBoundingClientRect(); return p.isConnected && r.top < 300 && r.bottom > 300; }));
      check(`after the wheel, without moving: on post ${post} (player ${player}), and not marked`, b?.state === "idle", b);
      await until(() => page.evaluate(() => !busy), 4000);
    }
    // The pointer waits on the button from post to post. There every click is meant, however soon it comes.
    b = await button();
    await page.mouse.move(...middle(b), { steps: 3 });
    await wait(400);
    for (const post of [5, 6]) {
      await page.evaluate(() => {
        window.wasGone = false;
        document.querySelector("[data-video-button]").addEventListener("beforetoggle", (e) => e.newState === "closed" && (window.wasGone = true), { once: true });
      });
      await page.mouse.wheel(0, 400);
      await page.waitForFunction(() => { const b = document.querySelector("[data-video-button]"); return window.wasGone && b?.matches(":popover-open") && getComputedStyle(b).opacity > 0; }, null, { polling: "raf", timeout: 6000 }).catch(() => {});
      const next = await saveFrom(async () => (await page.mouse.down(), page.mouse.up()));
      check(`the pointer waits on the button: post ${post} is saved at once`, next?.video.src.endsWith(`post=${post}`), next?.video.src);
      await tell({ state: "cancelled" });
      await until(() => page.evaluate(() => !busy), 4000);
      await wait(1100);
    }
    // The player is swapped between pointing and clicking.
    await page.mouse.move(at.x + 4, at.y, { steps: 2 });
    b = await button();
    await page.mouse.move(...middle(b), { steps: 3 });
    await page.evaluate(() => {
      const old = players.find((p) => posts[at].contains(p));
      const next = Object.assign(old.cloneNode(), { muted: true, src: "/media/b.mp4?swapped" });
      old.replaceWith(next);
    });
    let save = await saveFrom(async () => (await page.mouse.down(), page.mouse.up()));
    check("a click is for the video that is under it now", save?.video.src.endsWith("swapped"), save?.video.src);
    // … and that is how it was in the very moment of the swap, too.
    await tell({ state: "cancelled" });
    await wait(1100);
    save = await saveFrom(() =>
      page.evaluate(() => {
        const old = [...document.querySelectorAll("video")].find((v) => v.src.endsWith("swapped"));
        addEventListener("pointerdown", () => {}, true);
        old.replaceWith(Object.assign(old.cloneNode(), { muted: true, src: "/media/a.mp4?again" }));
      }).then(() => page.mouse.down()).then(() => page.mouse.up())
    );
    check("… also in the moment in which it comes", save?.video.src.endsWith("again"), save?.video.src);
    await page.evaluate(() => document.querySelectorAll("video").forEach((v) => v.remove()));
    check("no video, no button", await gone(6000));

    // Posts of one length take turns in the same element, on the same page: none but the first was saved.
    await page.goto(`${foreign}/pages/button-recycled.html?same`);
    await wait(800);
    await page.mouse.move(at.x - 20, at.y - 20);
    await page.mouse.move(at.x, at.y, { steps: 3 });
    const first = await saveFrom(async () => press(await button()));
    await page.mouse.move(at.x, at.y, { steps: 3 });
    await tell({ state: "done" });
    check("a feed whose posts are of one length: saved", first?.source?.id === "bench:0" && (await state("done", 1500)), first?.source);
    for (const post of [1, 2, 3]) {
      await page.mouse.wheel(0, 400);
      await wait(700);
      check(`… post ${post} is not marked${post === 2 ? ", in the element of the first" : ""}`, (await button(3000))?.state === "idle", await t.button());
      await until(() => page.evaluate(() => !busy), 4000);
    }

    // An embedded player that has loaded nothing yet, only shows a poster.
    await open("two");
    await page.evaluate(() => {
      const empty = Object.assign(document.createElement("video"), { id: "empty", poster: "/media/a.mp4.jpg", muted: true });
      empty.style.cssText = "display:block;width:480px;height:270px;background:#345";
      document.body.prepend(empty);
      scrollTo(0, 0);
    });
    await over("#empty");
    save = await saveFrom(async () => press(await button()));
    check("a player that has loaded nothing: a click shows", save && (await state("preparing", 1500)), await t.button());
    const loads = (src) => page.evaluate((src) => new Promise((done) => ((empty.onloadedmetadata = done), (empty.src = src))).then(() => empty.play()), src);
    await loads("/media/a.mp4?first");
    await tell({ state: "downloading", progress: 0.3 });
    check("… also once it plays", await until(async () => (await heard()).name === "Saving, 30%", 1500), await heard());
    await page.evaluate(() => (empty.poster = "/media/b.mp4.jpg"));
    await loads("/media/a.mp4?next");
    check("… and not on what it plays next", await state("idle", 1500));

    // The state goes with the content.
    await open("two");
    await over("video");
    await press(await button());
    await tell({ state: "done" });
    await state("done");
    const reaction = await page.evaluate(async () => {
      const host = document.querySelector("[data-video-button]");
      const from = performance.now();
      document.querySelector("video").src = "/media/tall.mp4";
      while (host.dataset.state === "done" && performance.now() - from < 2000) await new Promise(requestAnimationFrame);
      return performance.now() - from;
    });
    check("another video in the same element: no longer marked, at once", reaction < 400, { reaction });
  },

  async frames() {
    await open(`${site.url}/pages/button-frames.html?other=${encodeURIComponent(foreign)}`);
    // It has a process of its own, as an embedded player of another site has.
    const inner = await t.ctx.newCDPSession(page.frames().find((f) => f.url().startsWith(foreign)));
    inner.on("Runtime.exceptionThrown", onException);
    await inner.send("Runtime.enable");
    const count = async () => {
      const all = await Promise.all(page.frames().map((f) => f.evaluate(() => [...document.querySelectorAll("[data-video-button]")].filter((h) => h.matches(":popover-open")).length)));
      return all.reduce((a, b) => a + b, 0);
    };
    const isOne = () => until(async () => (await count()) === 1, 1500);
    for (const id of ["own", "same", "written", "foreign", "own", "foreign"]) {
      const at = await over(`#${id}`);
      const b = await buttonOn(at);
      check(`one button on the page: on "${id}"`, b && (await isOne()), b, at);
    }
    // There and back, before the button here is gone. (These movements come without the news that the pointer has
    // left a frame, as a real mouse brings them. So it is told by the other frame's button, and that needs a moment.)
    const [there, back] = [middle(await box("#foreign")), middle(await box("#own"))];
    for (const rest of [200, 400]) {
      await page.mouse.move(...back);
      await wait(400);
      await page.mouse.move(...there);
      await wait(rest);
      await page.mouse.move(...back);
      await page.mouse.move(back[0] + 6, back[1]);
      check(`one button after a visit of ${rest} ms`, await until(async () => (await count()) === 1 && inside((await t.button()) ?? { x: -9 }, await box("#own")), 3000), await count(), await t.button());
    }
    await over("#foreign");
    await buttonOn(await box("#foreign"));
    await press(await t.button());
    check("a click inside a frame of another site", (await state("preparing", 1500)) && (await got()).length === 1);
    await over("#own");
    check("the pointer goes to another video: the button goes with it", (await until(async () => (await t.button())?.state === "idle", 3000)) && (await isOne()));
    const same = await over("#same");
    check("… also into a third frame, while the save goes on", (await buttonOn(same))?.state === "idle" && (await isOne()), await t.button());
    await page.mouse.move(3, 3);
    check("then back to the save that is running", await until(async () => (await t.button())?.state === "preparing", 4000));
    const leaks = await Promise.all(page.frames().map((f) => f.evaluate(() => window.heard ?? [])));
    check("no page hears of it", leaks.flat().length === 0, leaks);

    // A frame that a script makes is an empty page first, and the next one may get its window.
    await tell({ state: "cancelled" });
    for (const [how, ms] of [["at once", -1], ["a moment later", 0], ["when it has been there for a while", 400]]) {
      await away();
      await page.evaluate((ms) => {
        document.querySelector("#made")?.remove();
        const frame = Object.assign(document.createElement("iframe"), { id: "made", allow: "autoplay", style: "position:fixed;left:460px;top:300px;z-index:2" });
        const go = () => (frame.src = "/pages/button-frame.html?made");
        if (ms < 0) go();
        document.body.append(frame);
        if (ms >= 0) setTimeout(go, ms);
      }, ms);
      await wait(1500);
      const at = await over("#made");
      const b = await buttonOn(at);
      check(`a frame made by a script, with its address set ${how}`, b && (await isOne()), b, at);
    }
  },

  async roots() {
    await open("button-roots");
    await page.evaluate(() => addLate());
    await wait(300);
    for (const id of ["open", "closed", "nested", "veiled", "slotted", "late"]) {
      await away();
      const at = await over(`#${id}`);
      const b = await button(3000);
      check(`"${id}" shadow root`, b && !b.covered && inside(b, at) && near(at.x + at.width - b.x - b.width, 12), b, at);
      await press(b ?? at);
      check("… and a click", await state("preparing", 1500));
      await tell({ state: "cancelled" }).catch(() => {});
    }
    await away();
    await page.evaluate(() => move());
    await bring("#other");
    await wait(500);
    const at = await over("#other");
    const b = await button(3000);
    check("a video that moved into another document", b && inside(b, at), b, at);
    await press(b ?? at);
    check("… and a click", await state("preparing", 1500));
  },

  async preview() {
    await open("button-preview");
    const card = await box(".thumb");
    await page.mouse.move(card.x + 100, card.y + 100, { steps: 4 });
    const b = await button(4000);
    check("a preview that starts under a pointer at rest", b, b);
    await page.mouse.move(...middle(b), { steps: 4 });
    await wait(600);
    check("the preview goes on while the pointer is on the button", (await page.evaluate(() => left)) === 0 && (await t.button()));
    await press(b);
    check("a click saves it and opens no link", (await state("preparing", 1500)) && (await page.evaluate(() => location.hash === "")));

    // The pointer goes to a card to open it, and happens to be where the button then comes up.
    await open("button-preview");
    let isOpened;
    let took;
    for (let i = 0; i < 4; i++) {
      await page.mouse.move(...middle(b).map((n, i) => n + (i ? 14 : 20)), { steps: 3 });
      await page.mouse.move(...middle(b));
      await page.waitForFunction(() => { const b = document.querySelector("[data-video-button]"); return b?.matches(":popover-open") && getComputedStyle(b).opacity > 0; }, null, { polling: "raf", timeout: 5000 });
      took = Date.now();
      await page.mouse.down();
      await page.mouse.up();
      took = Date.now() - took;
      await wait(200);
      isOpened = (await page.evaluate(() => location.hash)) === "#one" && !(await got()).length;
      if (isOpened || took < 150) break;
      await tell({ state: "cancelled" }).catch(() => {}); // the PC was too slow for a click that was on its way
      await open("button-preview");
    }
    check("a click that was on its way when the button came up is the page's", isOpened, took, (await got()).length);
    await wait(300);
    check("… the next one is the button's", await saveFrom(async () => (await page.mouse.down(), page.mouse.up())));

    // The browser's own ⋮ menu of a small player opens over the corner.
    await open("button-keyboard");
    const native = await over("#native");
    check("on a small player with the browser's controls", await buttonOn(native));
    await page.mouse.click(native.x + native.width - 28, native.y + native.height - 52);
    const asked = Date.now();
    check("… it makes room for their menu", await gone(4000));
    console.log("       after", Date.now() - asked, "ms");
    await page.keyboard.press("Escape");
    await away();
    await wait(400);
    await over("#native");
    check("… and comes back after it", await button());
  },

  async fullscreen() {
    for (const how of ["page", "whole", "only"]) {
      await open("button-fullscreen");
      await page.click(`#${how}`);
      await until(() => page.evaluate(() => !!document.fullscreenElement));
      await wait(500);
      const { width, height, x } = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, x: screenX }));
      if (x > -1500) return check("the window stays off the screen", false, { x });
      await page.evaluate(() => (events.length = 0));
      await page.mouse.move(width / 2 - 30, height / 2 - 20);
      await page.mouse.move(width / 2, height / 2, { steps: 4 });
      let b = await button();
      const v = await box("#v");
      check(`full screen (${how}): shows, on top`, b && !b.covered && inside(b, v), b, v);
      await t.shot(`fullscreen-${how}`);
      await press(b ?? v);
      check("… and works", await state("preparing", 1500));
      const after = await page.evaluate(() => ({ events: events.splice(0), full: !!document.fullscreenElement, plays: !v.paused }));
      check("… and the page sees nothing", !after.events.length && after.full && after.plays, after);
      if (how !== "whole") continue;
      await page.evaluate(() => settings.showModal());
      check("a dialog opened in full screen is in front", await gone(3000));
      await page.evaluate(() => settings.close());
      await page.mouse.move(width / 2 + 40, height / 2, { steps: 4 });
      check("… and once it is closed the button is back", await button(3000));
      await page.evaluate(() => settings.show());
      await wait(500);
      b = await t.button();
      check("above whatever else opens there", b && !b.covered, b);
      await page.evaluate(() => document.exitFullscreen());
      await until(() => page.evaluate(() => !document.fullscreenElement));
      await over("#v");
      b = await button();
      check("out of full screen: in the corner again", b && inside(b, await box("#v")) && !b.covered, b);
    }
    await open("button-embed");
    const frame = await (await page.$("#big")).contentFrame();
    await over("#big");
    await frame.click("#full");
    await until(() => frame.evaluate(() => !!document.fullscreenElement));
    await wait(500);
    await page.mouse.move(500, 380);
    await page.mouse.move(540, 400, { steps: 4 });
    const b = await button();
    check("full screen out of a frame: shows, on top", b && !b.covered, b);
    await t.shot("fullscreen-frame");
    await press(b ?? { x: 0, y: 0, width: 2, height: 2 });
    check("… and works", (await state("preparing", 1500)) && (await frame.evaluate(() => !!document.fullscreenElement && !document.querySelector("video").paused)));
    await frame.evaluate(() => document.exitFullscreen());
  },

  async keyboard() {
    await open("button-keyboard");
    const at = () =>
      page.evaluate(() => {
        let el = document.activeElement;
        while (el.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
        return el.id || (el.hasAttribute("data-video-button") ? "OURS" : el.localName);
      });
    await page.focus("#before");
    const way = [];
    for (let i = 0; i < 40 && way.at(-1) !== "after"; i++) {
      await page.keyboard.press("Tab");
      await wait(350);
      way.push(await at());
      if (way.at(-1) === "OURS" && way.filter((x) => x === "OURS").length === 1) {
        const b = await t.button();
        check("Tab reaches it from the player's controls", b && !b.covered && inside(b, await box("#custom")), b);
        await t.shot("keyboard");
        check("… with a name", (await heard()).name === "Download this video", await heard());
        await page.evaluate(() => (keys.length = 0));
        await page.keyboard.press("Enter");
        check("Enter saves", await state("preparing", 1500));
        check("… and the page sees neither key nor click", (await page.evaluate(() => keys)).length === 0, await page.evaluate(() => keys));
        await tell({ state: "done" });
        await wait(200);
        check("the focus stays on it when the state changes", (await at()) === "OURS");
        await wait(1000);
        await page.keyboard.press("Space");
        check("Space saves, too", await until(async () => (await got()).length === 2, 1500));
        await tell({ state: "cancelled" });
        await wait(3200);
        check("it does not go away under the focus", (await at()) === "OURS" && (await t.button()));
        check("… but fades when no key is pressed for long", (await gone(8000)) && (await at()) === "OURS");
        const sent = (await got()).length;
        await page.keyboard.press("Enter");
        check("… and the next key only brings it back", (await button(1500)) && (await got()).length === sent && (await at()) === "OURS");
        await page.keyboard.press("Enter");
        check("… and the one after that saves", await until(async () => (await got()).length === sent + 1, 1500));
        await tell({ state: "cancelled" });
      }
    }
    console.log("       the way:", way.join(" "));
    check("Tab is never caught", way.at(-1) === "after");
    check("once per player, right after the first thing in it", ["play OURS", "native OURS", "inner OURS", "post OURS"].every((pair) => way.join(" ").includes(pair)) && way.filter((x) => x === "OURS").length === 4);
    await page.mouse.click(3, 3);
    check("and it goes with the focus", await gone(2500));
    await page.focus("#between");
    await page.keyboard.press("Shift+Tab");
    await wait(300);
    check("backwards, too", (await until(async () => (await t.button()) && true, 1500)) && ["seek", "OURS"].includes(await at()), await at());
    // Somebody watches, with the focus still on a control.
    check("fades while a control only has the focus", (await gone(5000)) && (await at()) === "seek");
    await page.keyboard.press("Tab");
    await wait(300);
    check("… and Tab still finds it", (await at()) === "OURS" && (await t.button()), await at());
  },

  async styles() {
    await open("button-hostile");
    await over("video");
    const b = await button();
    check("a page's styles for everything do not touch it", b && !b.covered && near(b.width, 108, 4) && near(b.height, 34, 0.5) && near(b.x + b.width, 40 + 640 - 12) && near(b.y, 52), b);
    await t.shot("hostile");
    await press(b);
    check("… and it works", await state("preparing", 1500));

    await open("button-strict");
    await page.evaluate(() => {
      window.refused = [];
      document.addEventListener("securitypolicyviolation", (e) => refused.push(`${e.violatedDirective} ${e.blockedURI}`));
    });
    await over("video");
    const s = await button();
    check("under a strict content security policy", s && near(s.width, b?.width) && near(s.height, 34, 0.5), s);
    await press(s);
    check("… and it works", await state("preparing", 1500));
    check("… and breaks no rule", (await page.evaluate(() => refused)).length === 0, await page.evaluate(() => refused));
    await t.shot("strict");
  },

  async rtl() {
    await open("button-rtl");
    for (const id of ["v", "inner"]) {
      await page.locator(`#${id}`).scrollIntoViewIfNeeded();
      await away();
      const v = await over(`#${id}`);
      const b = await button();
      check(`a page that is read from right to left ("${id}"): top right`, b && near(v.x + v.width - b.x - b.width, 12) && near(b.y - v.y, 12), b, v);
    }
  },

  async zoom() {
    await open("plain");
    const setZoom = (z) => worker.evaluate(async (z) => { const [tab] = await chrome.tabs.query({ active: true }); await chrome.tabs.setZoom(tab.id, z); }, z);
    await setZoom(2);
    await wait(500);
    // The browser's zoom makes CSS pixels bigger; the kit's boxes are in those.
    await over("video", [0.4, 0.4]);
    let b = await button();
    const room = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    check("at 200 %: in the visible part of the video", b && !b.covered && inside(b, { x: 0, y: 0, ...room }), b, room);
    await t.shot("zoom-200");
    await setZoom(1);
    await open("plain");
    await page.evaluate(() => (document.documentElement.style.zoom = 1.5));
    await wait(300);
    const v = await over("video", [0.4, 0.4]);
    b = await button();
    check("a page that zooms itself: the button keeps its size and place", b && near(b.height, 34, 0.7) && near(b.y - v.y, 16) && near(v.x + v.width - b.x - b.width, 16), b, v);
  },

  async cost() {
    await cdp.send("Performance.enable");
    const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
    await cdp.send("Profiler.enable");
    // How long our own script ran, with everything it made the browser do.
    const ours = async (work) => {
      await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
      await cdp.send("Profiler.start");
      const before = await metrics();
      const from = Date.now();
      await work();
      const seconds = (Date.now() - from) / 1000;
      const after = await metrics();
      const { profile } = await cdp.send("Profiler.stop");
      const byId = new Map(profile.nodes.map((n) => [n.id, n]));
      const parent = new Map(profile.nodes.flatMap((n) => (n.children ?? []).map((c) => [c, n.id])));
      const isOurs = (id) => {
        for (; id !== undefined; id = parent.get(id)) if (/^chrome-extension:/.test(byId.get(id).callFrame.url)) return true;
        return false;
      };
      const time = profile.samples.reduce((sum, id, i) => sum + (isOurs(id) ? profile.timeDeltas[i] : 0), 0);
      const per = (name) => Math.round((after[name] - before[name]) / seconds);
      return { "ours, ms per second": +(time / 1000 / seconds).toFixed(2), "ours, ms in all": +(time / 1000).toFixed(1), "layouts per second": per("LayoutCount"), "style recalculations per second": per("RecalcStyleCount") };
    };
    // What the same piece of work takes at this moment: says how busy the PC is.
    const reference = () => page.evaluate(() => {
      const from = performance.now();
      let x = 0;
      for (let i = 0; i < 2e7; i++) x = (x * 31 + i) | 0;
      return x === 0.5 ? 0 : Math.round(performance.now() - from);
    });
    const scrollAbout = async () => {
      for (let i = 0; i < 60; i++) {
        await page.mouse.wheel(0, i < 40 ? 220 : -300);
        await page.mouse.move(600 + (i % 5) * 6, 420 + (i % 7) * 5);
        await wait(60);
      }
    };
    await open("button-feed");
    const feed = await ours(scrollAbout);
    console.log("       50 videos, scrolled all the time:", JSON.stringify(feed));
    check("a busy feed: under 1 % of the time", feed["ours, ms per second"] < 10, feed);
    await open(`${site.url}/pages/button-feed.html?videos=0`);
    const none = await ours(scrollAbout);
    console.log("       the same without a video:        ", JSON.stringify(none));
    check("a page without video: next to nothing", none["ours, ms per second"] < 2, none);
    // The script starts in every frame, also in those of adverts.
    const count = 40;
    const begin = await ours(() =>
      page.evaluate((count) => Promise.all(Array.from({ length: count }, () => new Promise((done) => document.body.append(Object.assign(document.createElement("iframe"), { onload: done, width: 120, height: 60, srcdoc: "<p>An advert" }))))), count)
    );
    const each = begin["ours, ms in all"] / count;
    console.log(`       a frame without video opens:      ${each.toFixed(2)} ms each (reference: ${await reference()} ms)`);
    check("to start in a frame takes next to nothing", each < 3, begin);
    await open("button-feed");
    await over("video");
    await button();
    const still = await ours(async () => {
      for (let i = 0; i < 30; i++) {
        await page.mouse.move(600 + (i % 9) * 9, 300 + (i % 7) * 9);
        await wait(100);
      }
    });
    console.log("       with the button up:              ", JSON.stringify(still));
    check("with the button up: under 1 % of the time", still["ours, ms per second"] < 10, still);
    await gone(8000);
    const idle = await ours(() => wait(5000));
    console.log("       … and the pointer at rest:       ", JSON.stringify(idle));
    check("at rest: nothing", idle["ours, ms per second"] < 2, idle);
  },

  // For looking at: every state on every kind of picture, big and small, and in the special modes.
  async pictures() {
    const scenes = [
      ["idle", null],
      ["hover", null],
      ["focus", null],
      ["preparing", {}],
      ["downloading", { state: "downloading" }],
      ["progress", { state: "downloading", progress: 0.42 }],
      ["paused", { state: "downloading", progress: 0.99, paused: true, text: "The browser asks if you want to keep it" }],
      ["recording", { state: "recording", live: true }],
      ["done", { state: "done" }],
      ["silent", { state: "done", silent: true }],
      ["lesser", { state: "done", lesser: 360 }],
      ["notfound", { state: "failed", reason: "notFound" }],
      ["refused", { state: "failed", reason: "refused" }],
      ["protected", { state: "failed", reason: "protected" }],
      ["record", { state: "failed", reason: "notFound", record: true, takes: 170 }],
      ["typed", { state: "failed", reason: "notFound", record: true, takes: 170, typed: true }],
      ["recorded", { state: "recording", progress: 0.42 }],
      ["waiting", { state: "recording", waiting: "play" }],
      ["advert", { state: "recording", waiting: "advert" }],
      ["stopped", { state: "failed", reason: "stopped" }],
      ["long", { state: "failed", reason: "refused", text: "YouTube wants to check that you are not a bot. Reload this page, do what it asks, then try again" }],
    ];
    const modes = { white: {}, black: {}, a: {}, contrast: { contrast: "more" }, forced: { forcedColors: "active", colorScheme: "dark" }, calm: { reducedMotion: "reduce" } };
    const names = process.argv.slice(3).filter((m) => modes[m]);
    for (const mode of names.length ? names : ["white", "black", "a"]) {
      await page.emulateMedia({ contrast: "no-preference", forcedColors: "none", reducedMotion: "no-preference", colorScheme: "light", ...modes[mode] });
      for (const [size, width, height] of [["big", 640, 360], ["small", 200, 112], ["tiny", 128, 76]]) {
        await open("plain");
        const src = `/media/${/white|black/.test(mode) ? mode : "a"}.mp4`;
        await page.evaluate(([src, width, height]) => {
          const v = document.querySelector("video");
          Object.assign(v, { src, loop: true, muted: true });
          v.style.cssText = `position:absolute;left:200px;top:40px;width:${width}px;height:${height}px;object-fit:cover`;
          document.body.append(Object.assign(document.createElement("button"), { id: "control", style: `position:absolute;left:${200 + width / 2}px;top:${20 + height}px;width:20px;height:12px;opacity:0` }));
          return v.play();
        }, [src, width, height]);
        const shoot = async (name) => {
          await wait(330);
          await page.screenshot({ path: path.join(t.shots, `${name}-${size}-${mode}.png`), clip: { x: 200 + width - 300, y: 30, width: 320, height: 130 } });
        };
        await over("video", [0.3, 0.7]);
        await button();
        await shoot("idle");
        await page.mouse.move(...middle(await t.button()), { steps: 3 });
        await shoot("hover");
        await page.mouse.move(3, 3);
        await gone();
        await page.focus("#control");
        await page.keyboard.press("Tab");
        await wait(300);
        await page.focus("#control");
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("Tab");
        await wait(500);
        await page.keyboard.press("Tab");
        await shoot("focus");
        await page.evaluate(() => document.activeElement.blur());
        await over("video", [0.3, 0.7]);
        await press(await button());
        await over("video", [0.3, 0.7]);
        await shoot("preparing");
        for (const [name, news] of scenes.slice(4)) {
          await tell(news);
          await shoot(name);
        }
      }
    }
  },
};

const wanted = process.argv.slice(2).filter((name) => groups[name]);
try {
  for (const name of wanted.length ? wanted : Object.keys(groups).filter((name) => name !== "pictures")) {
    console.log(name);
    await groups[name]().catch((e) => check(`${name} got to its end`, false, e.message.split("\n")[0], e.stack.split("\n").find((line) => /button\.mjs/.test(line))?.trim()));
  }
  check("no exception in the button's script", !broken.length, ...new Set(broken));
} finally {
  await t.close();
  await site.close();
  await other.close();
}
console.log(failed ? `${failed} failed` : "all good");
process.exitCode = failed ? 1 : 0;
