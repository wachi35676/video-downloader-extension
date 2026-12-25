// Is this still the code that lies in the extension's folder?
//
// Of an extension that was added with "Load unpacked", Edge goes on running the
// worker it saw first. When the folder has changed, a restart brings the new
// manifest and the new scripts for the pages, next to the old worker, and tells
// nobody: a worker that is registered already is taken as it was, under a new
// version number too. Only loading the extension again ends that, because Edge
// then lets go of the old one first. So the worker does it.
//
// Every build has a number and writes it into dist/build.js, last of all.
// Imported, it is the number of the code that runs here; read, it is the one in
// the folder. An extension from a store never sees two different ones.

import { BUILD } from "./dist/build.js";
import { loaded, running } from "./store.js";

const EVERY = 3 * 60_000; // from one look into the folder to the next
const SOON = 15_000; // … when there is a new build, but somebody is using this one
const COPYING = 5000; // a number that is this old belongs to a folder that is complete

const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function inFolder() {
  const file = await fetch(chrome.runtime.getURL("dist/build.js"), { cache: "no-store" });
  return /"(.+)"/.exec(await file.text())?.[1];
}

/** Loads the extension again if there is another build. Otherwise resolves with the time until the next look. */
async function compare() {
  const { looked } = await chrome.storage.session.get("looked"); // empty when the browser has just started
  const rest = EVERY - Math.abs(Date.now() - (looked ?? 0));
  if (rest > 0) return rest;
  const build = await inFolder();
  const { reloadedFor } = await chrome.storage.local.get("reloadedFor");
  if (!build || build === BUILD || build === reloadedFor) {
    await chrome.storage.session.set({ looked: Date.now() });
    return EVERY;
  }
  if (looked) {
    await later(COPYING);
    if ((await inFolder()) !== build) return SOON;
  }
  if (await inUse()) return SOON;
  // Once for each build, whatever comes of it: this must not go round in circles.
  await chrome.storage.local.set({ reloadedFor: build });
  if (!running().length) return chrome.runtime.reload();
  await chrome.storage.local.remove("reloadedFor"); // a click, just now
  return SOON;
}

// Loading it again cuts every open page off from the extension for a moment.
async function inUse() {
  await loaded;
  if (running().length) return true;
  if ((await chrome.runtime.getContexts({ contextTypes: ["POPUP", "TAB"] })).length) return true;
  // A button that is up may be clicked at any moment, and a click may still be
  // with the site's own script: this worker does not know of it yet.
  const near = ({ id }) => Promise.race([chrome.tabs.sendMessage(id, { type: "save-near" }).catch(() => false), later(500)]);
  return (await Promise.all((await openPages()).map(near))).includes(true);
}

function look() {
  compare().then(
    (rest) => setTimeout(look, rest),
    () => setTimeout(look, EVERY) // the folder is gone, or being written
  );
}
look();

// --- Pages that are open already -----------------------------------------------------
//
// When the extension is added, switched on or loaded again, the pages that are
// open have no button, or a dead one, which takes itself off. They get one now;
// otherwise it would only be there once the page has been loaded again.

async function fillPages() {
  const { filled } = await chrome.storage.session.get("filled"); // empty when the extension has just been loaded
  if (filled) return;
  // A page that is still loading gets it when it is done: not all of them can be waited for.
  await Promise.race([Promise.allSettled((await openPages()).map(({ id }) => fill(id))), later(20_000)]);
  await chrome.storage.session.set({ filled: true });
}
fillPages().catch(console.error);

function openPages() {
  return chrome.tabs.query({ url: ["http://*/*", "https://*/*"], discarded: false });
}

/** Runs inside a page, in the extension's own world. */
function whatIsHere() {
  globalThis.comesLater = true; // for src/button/door.js: what is put in now has not come with the page
  return {
    host: location.hostname,
    button: Object.hasOwn(globalThis, "videoButton"), // src/button/door.js, of this extension and not of the one before
    site: !dispatchEvent(new CustomEvent("vdl:ask", { cancelable: true })), // src/page/site.js, which goes on without an extension
  };
}

// Every pattern in the manifest is "*://*.x.com/*": this domain, and those below it.
const isAmong = (host, patterns = []) => patterns.some((pattern) => `.${host}`.endsWith(pattern.slice(5, -2)));

async function fill(tabId) {
  const { content_scripts: scripts } = chrome.runtime.getManifest();
  const { exclude_matches: never } = scripts.find(({ js }) => js.includes("dist/button.js"));
  // By document: the frame may be on its way to another page, which has its own.
  const put = (documentId, files, world) => chrome.scripting.executeScript({ target: { tabId, documentIds: [documentId] }, files, world }).catch(() => {});
  // The page itself first: a frame in it may take for ever to load.
  for (const which of [{ frameIds: [0] }, { allFrames: true }]) {
    for (const { documentId, result } of await chrome.scripting.executeScript({ target: { tabId, ...which }, func: whatIsHere })) {
      if (!result || result.button || isAmong(result.host, never)) continue;
      const site = scripts.find(({ world, matches }) => world === "MAIN" && isAmong(result.host, matches));
      if (site && !result.site) await put(documentId, site.js, "MAIN");
      await put(documentId, ["dist/button.js"], "ISOLATED");
    }
  }
}
