import assert from "node:assert/strict";
import { test } from "node:test";
import { Browser, guarded, page, refused, silence, status, video } from "./browser.mjs";

const A = "https://cdn.example/a.mp4";
const B = "https://cdn.example/b.mp4";
const file = (url, extra) => ({ kind: "file", url, ...extra });
const source = (...options) => ({ id: "site:1", title: "A clip", duration: 10, options });

async function save(servers, message, ms = 60_000) {
  const edge = new Browser(servers);
  const button = edge.button();
  button.click(message);
  await edge.run(ms);
  assert.deepEqual(edge.problems, []);
  return { edge, button };
}

test("a plain file is an ordinary download", async () => {
  const { edge, button } = await save({ [A]: video(5_000_000) }, { source: source(file(A)) });
  assert.deepEqual(edge.files, ["A clip.mp4"]);
  assert.deepEqual(button.states, ["downloading", "done"]);
  assert.deepEqual(edge.requests.map((r) => r.by), ["look", "download"]);
  assert.deepEqual(edge.remains, []);
  assert.deepEqual(edge.notifications, []);
});
