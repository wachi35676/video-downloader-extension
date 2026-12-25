// Nobody outside talks to the extension: no page, no other extension, and no
// InPrivate window, whose saves would use the normal windows' logins and list.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "../..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "extension/manifest.json"), "utf8"));
const sources = ["extension", "src"].flatMap((folder) =>
  fs.readdirSync(path.join(root, folder), { recursive: true }).filter((name) => name.endsWith(".js") && !/^dist\b/.test(name)).map((name) => path.join(folder, name))
);

test("the manifest opens no door", () => {
  assert.equal(manifest.externally_connectable, undefined, "web pages could send it messages");
  assert.equal(manifest.web_accessible_resources, undefined, "web pages could load its files");
  assert.equal(manifest.content_security_policy, undefined, "the browser's own is the strictest");
  assert.equal(manifest.incognito, "not_allowed");
});

test("nothing listens to the outside", () => {
  assert.ok(sources.length > 20);
  // Without externally_connectable, every other extension may still send something.
  for (const file of sources) assert.doesNotMatch(fs.readFileSync(path.join(root, file), "utf8"), /\bon(Message|Connect)External\b/, file);
});
