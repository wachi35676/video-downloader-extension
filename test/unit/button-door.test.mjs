// src/button/door.js: what is in every frame of every page. The window is a
// stand-in, and so is the rest of the button that it lets in.

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { build } from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const rest = {
  name: "rest",
  setup(b) {
    b.onResolve({ filter: /^button:rest$/ }, () => ({ path: "rest", namespace: "rest" }));
    b.onLoad({ filter: /.*/, namespace: "rest" }, () => ({ contents: "export const rest = () => theRest();" }));
  },
};
const { outputFiles } = await build({ absWorkingDir: ROOT, entryPoints: ["src/button/door.js"], bundle: true, format: "iife", write: false, plugins: [rest] });
const code = new vm.Script(outputFiles[0].text);

/** A frame with the door in it. */
function frame({ readyState = "loading", answer = null, active = true, later: comesLater = true } = {}) {
  const listeners = [];
  const entered = []; // what the rest was called in with
  const passed = []; // the events it got
  const looked = []; // where the door looked for components
  const f = {
    entered,
    passed,
    looked,
    videos: [],
    under: [],
    types: () => listeners.map(([type]) => type),
    isInside: true, // the pointer is in this frame
    /** What document.open() does. */
    wipe: () => void (listeners.length = 0),
    /** An event of the browser's own; returns it. */
    fire(type, more = {}) {
      const e = { type, isTrusted: true, stopped: false, stopImmediatePropagation: () => void (e.stopped = true), ...more };
      for (const [t, listener] of [...listeners]) if (t === type) listener(e);
      return e;
    },
    put: () => code.runInContext(f.world),
  };
  f.world = vm.createContext({
    comesLater, // extension/fresh.js says so
    setTimeout,
    clearTimeout,
    CustomEvent: class {
      constructor(type, { detail = null } = {}) {
        Object.assign(this, { type, detail });
      }
    },
    MutationObserver: class {
      constructor(again) {
        f.again = again;
      }
      observe() {}
      disconnect() {
        f.again = null;
      }
    },
    navigator: { userActivation: { isActive: active } },
    chrome: { runtime: { id: "an id" }, dom: { openOrClosedShadowRoot: (el) => el.root ?? null } },
    document: {
      readyState,
      documentElement: { matches: (what) => what === ":hover" && f.isInside },
      getElementsByTagName: () => f.videos,
      elementsFromPoint: (...at) => (looked.push(at), f.under),
    },
    addEventListener(type, listener) {
      if (!listeners.some(([t, l]) => t === type && l === listener)) listeners.push([type, listener]);
    },
    removeEventListener(type, listener) {
      const at = listeners.findIndex(([t, l]) => t === type && l === listener);
      if (at >= 0) listeners.splice(at, 1);
    },
    dispatchEvent(e) {
      f.said = e.type;
      if (answer) f.fire("vdl:clicked", { isTrusted: false, detail: answer });
    },
    theRest() {
      f.world.videoButton = { list: () => "the list" };
      return {
        enter(door) {
          entered.push(door);
          return Object.fromEntries(door.held.map((type) => [type, (e) => passed.push(e)]));
        },
      };
    },
  });
  for (const el of [f.world.document]) el.getRootNode = () => el;
  f.put();
  return f;
}
const element = (f, root = null) => ({ localName: "x-player", root, getRootNode: () => f.world.document });
const later = (ms) => new Promise((done) => setTimeout(done, ms));

test("without a video the rest never comes in", async () => {
  const f = frame();
  for (const type of ["pointermove", "pointerdown", "click", "keydown", "message"]) f.fire(type, { key: "a", target: element(f) });
  f.fire("loadstart", { target: { localName: "audio" } });
  await later(350);
  assert.equal(f.entered.length, 0);
});

test("a video that begins to load lets it in, and that event is not lost", () => {
  const f = frame();
  const e = f.fire("loadstart", { target: { localName: "video" } });
  assert.equal(f.entered.length, 1);
  assert.equal(f.entered[0].first, e);
  assert.deepEqual(f.passed, [e]);
  const click = f.fire("click");
  assert.deepEqual(f.passed, [e, click]);
  assert.equal(f.entered.length, 1);
});

test("a preview begins under a pointer at rest: the rest is told where that is", () => {
  const f = frame();
  const e = f.fire("pointermove", { clientX: 7, clientY: 8 });
  f.fire("pointerdown", { clientX: 7, clientY: 8, pointerType: "mouse" });
  f.fire("loadstart", { target: { localName: "video" } });
  assert.equal(f.entered[0].pointer, e);
});

test("… but not when it has left this frame", () => {
  const f = frame();
  f.fire("pointermove", { clientX: 7, clientY: 8 });
  f.isInside = false;
  f.fire("loadstart", { target: { localName: "video" } });
  assert.equal(f.entered[0].pointer, null);
});

test("… and after a tap, that", () => {
  const f = frame();
  f.fire("pointermove", { clientX: 1, clientY: 1 });
  const e = f.fire("pointerdown", { clientX: 7, clientY: 8, pointerType: "touch" });
  f.fire("loadstart", { target: { localName: "video" } });
  assert.equal(f.entered[0].pointer, e);
});

test("a video that was there already: with the first movement", () => {
  const f = frame({ readyState: "complete" });
  f.videos.push({});
  f.fire("click");
  assert.equal(f.entered.length, 0);
  const e = f.fire("pointermove", { clientX: 5, clientY: 5 });
  assert.deepEqual(f.passed, [e]);
});

test("what the page's scripts make up is no sign", () => {
  const f = frame();
  f.videos.push({});
  f.fire("pointermove", { isTrusted: false });
  f.fire("loadstart", { isTrusted: false, target: { localName: "video" } });
  assert.equal(f.entered.length, 0);
});

test("a video inside a component is found under the pointer, where that came to rest", async () => {
  const f = frame();
  const root = { elementsFromPoint: () => [], querySelector: (what) => (what === "video" ? {} : null) };
  for (let x = 0; x < 5; x++) f.fire("pointermove", { clientX: x, clientY: 9 });
  f.under = [element(f, root)];
  await later(350);
  assert.deepEqual(f.looked, [[4, 9]]);
  assert.equal(f.entered.length, 1);
  assert.equal(f.passed[0].clientX, 4);
});

test("with the keyboard: Tab first, then the focus", () => {
  const f = frame();
  f.videos.push({});
  const target = { getBoundingClientRect: () => ({ left: 0, top: 0, right: 10, bottom: 10 }) };
  f.fire("focusin", { target });
  assert.equal(f.entered.length, 0); // a script or a click did that
  const tab = f.fire("keydown", { key: "Tab" });
  const focus = f.fire("focusin", { target });
  assert.deepEqual(f.passed, [tab, focus]);
});

test("what the button's frames tell each other never gets to the page", () => {
  const f = frame();
  assert.equal(f.fire("message", { data: "video-button:shown", userActivation: {} }).stopped, true);
  assert.equal(f.fire("message", { data: "video-button:shown", userActivation: null }).stopped, false);
  assert.equal(f.fire("message", { data: { anything: 1 }, userActivation: {} }).stopped, false);
  assert.equal(f.entered.length, 0);
});

test("document.open() took the listeners off: they come back", () => {
  const f = frame();
  const types = f.types();
  f.again();
  assert.deepEqual(f.types(), types); // none twice
  f.wipe();
  f.again();
  assert.deepEqual(f.types(), types);
});

test("the extension is gone: so is the door, with the first sign of a video", () => {
  const f = frame();
  delete f.world.chrome.runtime.id;
  f.fire("loadstart", { target: { localName: "video" } });
  assert.equal(f.entered.length, 0);
  assert.deepEqual(f.types(), []);
  assert.equal(f.again, null);
});

test("… or when the pointer has moved for a while", async () => {
  const f = frame();
  delete f.world.chrome.runtime.id;
  f.fire("pointermove", { clientX: 1, clientY: 1 });
  await later(350);
  assert.deepEqual(f.types(), []);
});

test("put into one frame twice, it is there once", () => {
  const f = frame();
  const types = f.types();
  f.put();
  assert.deepEqual(f.types(), types);
  f.fire("loadstart", { target: { localName: "video" } });
  f.put();
  assert.deepEqual(f.types(), types);
  assert.equal(f.entered.length, 1);
});

test("the popup and the worker get their answer whether or not there is a video", () => {
  const f = frame();
  assert.equal(vm.runInContext("videoButton.list()", f.world), "the list");
  assert.equal(f.entered.length, 1);
  assert.equal(vm.runInContext("videoButton.list()", f.world), "the list");
  assert.equal(f.entered.length, 1);
});

test("it asks for the old script's click only on a page that was there before", () => {
  assert.equal(frame().said, undefined);
  const f = frame({ readyState: "complete" });
  assert.equal(f.said, "vdl:here");
  assert.equal(f.entered.length, 0);
});

test("the old script had a click left: the new one gets it", () => {
  const f = frame({ readyState: "complete", answer: "100 200" });
  assert.deepEqual(f.passed.map(({ type, detail }) => [type, detail]), [["vdl:clicked", "100 200"]]);
});

test("… but not when nobody has clicked anything: the page could have said that", () => {
  assert.equal(frame({ readyState: "complete", answer: "100 200", active: false }).entered.length, 0);
});

test("… nor when the worker has not put it there: the page may have waited for that", () => {
  assert.equal(frame({ readyState: "complete", answer: "100 200", later: false }).entered.length, 0);
});

test("the page cannot say that there was a click", () => {
  const f = frame();
  f.fire("loadstart", { target: { localName: "video" } });
  f.fire("vdl:clicked", { detail: "1 1" });
  assert.ok(!f.types().includes("vdl:clicked"));
  assert.equal(f.passed.length, 1);
});
