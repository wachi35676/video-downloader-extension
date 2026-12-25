// What the button says: src/button/words.js and its texts in _locales
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, test } from "node:test";
import { face, reasonFor } from "../../src/button/words.js";

const root = path.resolve(import.meta.dirname, "../..");
const texts = Object.fromEntries(["en", "ja"].map((lang) => [lang, JSON.parse(fs.readFileSync(path.join(root, `extension/_locales/${lang}/messages.json`), "utf8"))]));

let missing;
function speak(lang) {
  missing = [];
  globalThis.chrome = {
    i18n: {
      getUILanguage: () => lang,
      getMessage: (key, values = []) => texts[lang][key]?.message.replace(/\$(PART|LINES|TIME)\$/, values[0]) ?? (missing.push(key), ""),
    },
  };
}
beforeEach(() => speak("en"));

const save = (state, more) => ({ state, progress: null, ...more });
const REASONS = ["offline", "network", "refused", "gone", "notVideo", "protected", "disk", "diskFull", "blocked", "notFound", "other", "silence", "stopped", "something new"];
const ALL = [
  null,
  save("preparing"),
  save("downloading"),
  save("downloading", { progress: 0.426 }),
  save("downloading", { progress: 0.4, paused: true }),
  save("downloading", { progress: 0.4, paused: true, text: "Edge is asking" }),
  save("recording", { progress: 0.1 }),
  save("recording", { live: true }),
  save("recording", { live: true, stopping: true }),
  save("recording", { stopping: true }),
  save("recording"),
  save("downloading", { paused: true }),
  save("recording", { waiting: "play" }),
  save("recording", { waiting: "advert" }),
  save("failed", { reason: "notFound", record: true, takes: 100 }),
  save("failed", { reason: "notFound", record: true, takes: 4000, typed: true }),
  save("done"),
  save("done", { silent: true }),
  save("done", { lesser: 360 }),
  ...REASONS.map((reason) => save("failed", { reason })),
];

test("every state has words, in every language", () => {
  for (const lang of ["en", "ja"]) {
    speak(lang);
    for (const s of ALL) {
      const f = face(s);
      assert.ok(f.label && f.name && f.icon && f.state, JSON.stringify([lang, s, f]));
      assert.ok(!("action" in f) || f.action, JSON.stringify([lang, s, f]));
    }
    assert.deepEqual(missing, []);
  }
});

test("what can be read is in the name for screen readers", () => {
  for (const s of ALL) {
    const f = face(s);
    assert.ok(f.name.toLowerCase().includes(f.label.toLowerCase()), `${f.name} / ${f.label}`);
    for (const more of [f.action, f.note]) if (more) assert.ok(f.name.includes(more), `${f.name} / ${more}`);
  }
});

test("the words fit a small button", () => {
  for (const s of ALL) {
    const f = face(s);
    assert.ok(f.label.length <= (f.action ? 34 : 13), f.label);
    assert.equal(!!f.action, !!f.full); // two lines are there to be read
    for (const more of [f.action, f.note]) assert.ok((more ?? "").length <= 48, more);
  }
});

test("percentages: never 100 before it is saved, none that is not known", () => {
  assert.equal(face(save("downloading", { progress: 0.426 })).label, "42%");
  assert.equal(face(save("downloading", { progress: 0.999 })).label, "99%");
  assert.equal(face(save("downloading", { progress: 1 })).label, "99%");
  assert.equal(face(save("downloading", { progress: 0 })).label, "0%");
  assert.equal(face(save("downloading")).label, "Downloading");
  assert.equal(face(save("downloading")).progress, null);
});

test("the worker's own words, when it has some", () => {
  assert.equal(face(save("failed", { reason: "refused", text: "This video is private" })).label, "This video is private");
  assert.equal(face(save("recording", { progress: 0.129 })).label, "Recording 12%");
});

test("what is not as good as it might be is said, the missing sound first", () => {
  assert.equal(face(save("done")).action, undefined);
  assert.equal(face(save("done", { silent: true })).action, "Without sound");
  assert.equal(face(save("done", { lesser: 360 })).action, "Only in 360p");
  assert.equal(face(save("done", { lesser: 360, silent: true })).action, "Without sound");
});

test("why a recording does not begin", () => {
  assert.equal(face(save("recording", { waiting: "play" })).action, "Press play to record it");
  assert.equal(face(save("recording", { waiting: "advert" })).action, "Recording starts after the advert");
});

test("the offer to record says that the page is loaded again, how long it takes, and what that costs", () => {
  const offer = (takes, more) => face(save("failed", { reason: "notFound", record: true, takes, ...more }));
  assert.equal(offer(100).action, "Reload the page and record it, about 2 min");
  assert.equal(offer(100).note, undefined);
  assert.equal(offer(100, { typed: true }).note, "What you typed on this page will be lost");
  assert.match(offer(100, { typed: true }).name, /about 2 min\. What you typed on this page will be lost$/);
  for (const [seconds, words] of [[3, "10 sec"], [37.8, "40 sec"], [55, "1 min"], [61, "2 min"], [3000, "50 min"], [5400, "1.5 hr"], [7300, "2.5 hr"]]) assert.ok(offer(seconds).action.endsWith(`about ${words}`), offer(seconds).action);
  speak("ja");
  assert.equal(offer(100).action, "ページを再読み込みして録画（約2 分）");
});

test("what a click does", () => {
  assert.equal(face(null).does ?? "save", "save");
  assert.equal(face(save("downloading")).does, "nothing");
  assert.equal(face(save("recording", { live: true })).does, "stop");
  assert.equal(face(save("recording", { progress: 0.2 })).does, "stop");
  assert.equal(face(save("recording", { progress: 0.2 })).action, "Keep this page open, or click to stop"); // … and says so
  assert.equal(face(save("recording", { progress: 0.2, stopping: true })).does, "nothing");
  assert.equal(face(save("recording", { waiting: "play" })).does, "nothing");
  assert.equal(face(save("done")).does ?? "save", "save");
  assert.equal(face(save("failed", { reason: "network" })).does, "save");
  assert.equal(face(save("failed", { reason: "protected" })).does, "nothing");
  assert.equal(face(save("failed", { reason: "notFound", record: true, takes: 60 })).does, "record");
  assert.equal(face(save("failed", { reason: "notFound", record: true })).does, "save"); // it could not say how long
  assert.equal(face(save("failed", { reason: "protected", record: true, takes: 60 })).does, "nothing");
  assert.equal(face(save("failed", { reason: "stopped" })).does, "reload");
});

test("once the extension is gone its texts are, too, and it still speaks", () => {
  face(null); // while it was there
  globalThis.chrome = {
    i18n: {
      getMessage() {
        throw new Error("Extension context invalidated.");
      },
    },
  };
  assert.equal(face(save("preparing")).label, "Preparing");
  assert.equal(face(save("failed", { reason: "stopped" })).name, "The extension was stopped. Reload the page, then try again");
});

test("reasons out of a text without one", () => {
  const cases = {
    USER_CANCELED: "cancelled",
    NETWORK_FAILED: "offline",
    NETWORK_TIMEOUT: "network",
    SERVER_FORBIDDEN: "refused",
    SERVER_UNREACHABLE: "network",
    FILE_NO_SPACE: "diskFull",
    FILE_ACCESS_DENIED: "disk",
    FILE_VIRUS_INFECTED: "blocked",
    "nothing to download": "notFound",
    "DRM-protected streams are not supported": "protected",
    "Can't get it because of encryption/DRM: x": "protected",
    "Can't fetch the manifest (HTTP 403)": "refused",
    "Can't fetch the manifest (HTTP 404)": "gone",
    "Can't fetch the manifest (HTTP 503)": "network",
    Cancelled: "cancelled",
    "No data was received": "notFound",
    "TypeError: x is not a function": "other",
    "": "other",
  };
  for (const [text, reason] of Object.entries(cases)) assert.equal(reasonFor(text), reason, text);
  assert.equal(reasonFor(undefined), "other");
});

test("both languages have the same texts", () => {
  const keys = (lang) => Object.keys(texts[lang]).filter((key) => key.startsWith("button")).sort();
  assert.deepEqual(keys("ja"), keys("en"));
  for (const lang of ["en", "ja"]) for (const key of keys(lang)) assert.doesNotMatch(texts[lang][key].message, /[!！]|successful|oops/i);
});
