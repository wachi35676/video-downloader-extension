import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const extension = path.resolve(import.meta.dirname, "../../extension");
const languages = fs.readdirSync(path.join(extension, "_locales"));
const raw = (lang) => fs.readFileSync(path.join(extension, "_locales", lang, "messages.json"), "utf8");

// Two branches that add the same key merge without a conflict; JSON keeps the last one silently.
test("no text is there twice", () => {
  for (const lang of languages) {
    const keys = [...raw(lang).matchAll(/^ {2}"(\w+)": \{/gm)].map((m) => m[1]);
    assert.deepEqual(keys.filter((key, i) => keys.indexOf(key) !== i), [], lang);
    assert.equal(keys.length, Object.keys(JSON.parse(raw(lang))).length);
  }
});

test("every language has every text, with the same places to fill in", () => {
  const english = JSON.parse(raw("en"));
  for (const lang of languages) {
    const texts = JSON.parse(raw(lang));
    assert.deepEqual(Object.keys(texts).toSorted(), Object.keys(english).toSorted(), lang);
    for (const [key, { message, placeholders = {} }] of Object.entries(texts)) {
      assert.deepEqual(Object.keys(placeholders), Object.keys(english[key].placeholders ?? {}), `${lang} ${key}`);
      for (const [, name] of message.matchAll(/\$(\w+)\$/g)) assert.ok(name.toLowerCase() in placeholders, `${lang} ${key}: $${name}$`);
    }
  }
});

test("every text the worker asks for exists", () => {
  const texts = JSON.parse(raw("en"));
  for (const file of ["save.js", "tell.js", "attempt.js", "jobs.js", "downloads.js"]) {
    const code = fs.readFileSync(path.join(extension, file), "utf8");
    for (const [, key] of code.matchAll(/"((?:err|note|notify|actionTitle)[A-Z]\w*)"/g)) assert.ok(texts[key], `${file}: ${key}`);
  }
});

test("what the button shows beside its state fits there", () => {
  for (const lang of languages) assert.ok(JSON.parse(raw(lang)).noteAsking.message.length <= 40, lang);
});
