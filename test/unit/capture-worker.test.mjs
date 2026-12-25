// What the person hears before a page is loaded again to record its video:
// extension/capture.js and the places in save.js that ask it. What counts as
// typed is seen in a real browser (test/e2e/capture.mjs, page "form").

import assert from "node:assert/strict";
import { test } from "node:test";
import { Browser, status, video } from "./browser.mjs";

const A = "https://cdn.example/a.mp4";
const PAGE = "https://www.site.example/post/1"; // where the stand-in's button is
const source = { id: "site:1", title: "A clip", duration: 10, options: [{ kind: "file", url: A }] };
const noWay = { [A]: status(403), [PAGE]: video() };

/** A page whose frames say this about what is typed in them. */
function open(answer, { servers = noWay, ...tab } = {}) {
  const edge = new Browser(servers);
  edge.asked = 0;
  edge.inPage.whatIsTyped = () => (edge.asked++, typeof answer === "function" ? answer() : answer);
  return { edge, button: edge.button(tab) };
}
const typed = { typed: true, frames: [0] };
const nothing = { typed: false, frames: [0] };
const offer = ({ last }) => [last.state, last.record, last.typed];

test("the offer says how long it takes, and whether something typed is lost", async () => {
  for (const [answer, expected] of [
    [nothing, undefined],
    [typed, true],
  ]) {
    const { edge, button } = open(answer);
    button.click({ source, canRecord: true, video: { duration: 60 } });
    await edge.run(20_000);
    assert.deepEqual(offer(button), ["failed", true, expected]);
    assert.equal(button.last.takes, 29);
    assert.deepEqual(edge.problems, []);
  }
});

test("nobody looks into a page when nothing can be offered", async () => {
  for (const [servers, message] of [
    [{ [A]: status(403) }, { canRecord: false }],
    [{ [A]: video(1e6, { encrypted: true }) }, { canRecord: true }],
    [{ [A]: video() }, { canRecord: true }],
  ]) {
    const { edge, button } = open(typed, { servers });
    button.click({ source, ...message });
    await edge.run(20_000);
    assert.deepEqual([edge.asked, button.last.record, button.last.typed, button.last.takes], [0, undefined, undefined, undefined]);
  }
});

test("a page that does not answer: better one warning too many, and nobody waits for long", async () => {
  for (const answer of [
    () => new Promise(() => {}),
    () => {
      throw new Error("Cannot access contents of the page");
    },
  ]) {
    const { edge, button } = open(answer);
    button.click({ source, canRecord: true });
    await edge.run(1_000);
    await edge.run(4_000);
    assert.deepEqual(offer(button), ["failed", true, true]);
  }
});

test("only the frame with the video is loaded again: what is typed around it stays", async () => {
  for (const [frames, lost] of [
    [[0], undefined], // the page around it
    [[7, 0], undefined], // another frame
    [[3, 0], true], // the frame itself
    [[9, 3, 0], true], // a frame in it
  ]) {
    const { edge, button } = open({ typed: true, frames }, { frameId: 3 });
    button.click({ source, canRecord: true });
    await edge.run(20_000);
    assert.deepEqual(offer(button), ["failed", true, lost], String(frames));
  }
});

test("what was typed after the offer was made is not lost without a word", async () => {
  let now = nothing;
  const { edge, button } = open(() => now);
  button.click({ source, canRecord: true });
  await edge.run(20_000);
  assert.deepEqual(offer(button), ["failed", true, undefined]);

  now = typed;
  const record = { record: true, quick: true, look: { path: [0, "video"] }, source: null };
  button.click(record);
  await edge.run(20_000);
  assert.deepEqual(offer(button), ["failed", true, true]);
  assert.equal(edge.document, null, "nothing was loaded again");

  button.click({ ...record, typed: true });
  await edge.run(20_000);
  assert.equal(button.state, "done");
  assert.equal(edge.files.length, 1);
});

test("a recording that goes on after the worker was stopped is not asked about again", async () => {
  let now = nothing;
  const { edge, button } = open(() => now, { servers: { [PAGE]: video(20e6, { speed: 1e6 }) } });
  button.click({ record: true, quick: true, look: { path: [0, "video"] }, source: null });
  await edge.run(5_000);
  assert.equal(edge.document.jobs.size, 1);
  now = typed; // in the page that was loaded again
  edge.kill();
  await edge.run(60_000);
  assert.equal(button.state, "done");
  assert.ok(edge.starts > 1);
  assert.equal(edge.asked, 1);
});

test("the worker stopped while it asks: the offer comes all the same", async () => {
  const { edge, button } = open(() => {
    if (edge.asked === 1) edge.kill();
    return typed;
  });
  button.click({ source, canRecord: true });
  await edge.run(60_000);
  assert.deepEqual(offer(button), ["failed", true, true]);
  assert.equal(edge.asked, 2);
});
