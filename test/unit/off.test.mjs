// extension/off.js: where the button is switched off.

import assert from "node:assert/strict";
import { test } from "node:test";
import { isOff, read, siteOf, withSite } from "../../extension/off.js";

const none = read(undefined);

test("a site's name", () => {
  assert.equal(siteOf("https://www.example.com/a?b=c#d"), "example.com");
  assert.equal(siteOf("https://m.example.com:8443/"), "m.example.com");
  for (const other of ["edge://extensions", "about:blank", "file:///C:/a.mp4", "null", "", undefined]) assert.equal(siteOf(other), "");
});

test("off on one site, with everything below it, and nowhere else", () => {
  const off = withSite(none, "example.com", false);
  assert.deepEqual(off, { everywhere: false, sites: ["example.com"] });
  assert.equal(isOff(off, "example.com"), true);
  assert.equal(isOff(off, "m.example.com"), true);
  assert.equal(isOff(off, "notexample.com"), false);
  assert.equal(isOff(off, ""), false);
});

test("on again, also when a part of the site is open", () => {
  const off = withSite(withSite(none, "other.org", false), "example.com", false);
  assert.deepEqual(withSite(off, "m.example.com", true).sites, ["other.org"]);
});

test("nothing is kept twice", () => {
  const off = withSite(withSite(none, "m.example.com", false), "example.com", false);
  assert.deepEqual(withSite(off, "example.com", false).sites, ["example.com"]);
});

test("off everywhere keeps the sites for later", () => {
  const off = { ...withSite(none, "example.com", false), everywhere: true };
  assert.equal(isOff(off, "other.org"), true);
  assert.equal(isOff(off, ""), true);
  assert.equal(isOff({ ...off, everywhere: false }, "example.com"), true);
});

test("a broken setting is none", () => {
  for (const bad of [null, 1, "x", { sites: "a" }, { everywhere: "yes", sites: [1, null, ""] }]) assert.deepEqual(read(bad), none);
});
