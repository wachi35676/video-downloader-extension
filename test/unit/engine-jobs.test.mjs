import assert from "node:assert/strict";
import test from "node:test";
import { UserError } from "../../src/offscreen/errors.js";
import { answers, files, listeners, perform, revoke } from "./engine-rig.mjs";

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const kept = (key) => answers().find((m) => m.key === key);

// Runs `work` as the job `key` and collects what the worker hears.
function start(key, work) {
  const heard = [];
  const hear = (m) => m.key === key && heard.push({ ...m, at: Date.now() });
  listeners.add(hear);
  return { heard, done: perform(key, {}, work).finally(() => listeners.delete(hear)) };
}

test("a sign of life every second, and at once when the job says something else", async () => {
  let changed;
  const { heard, done } = start("a", async (job) => {
    job.state = { recording: true, waiting: "visible" };
    await wait(1300);
    job.state = { recording: true, waiting: null };
    changed = Date.now();
    await wait(400);
    return { blob: new Blob(["x"]), ext: ".mp4" };
  });
  await done;
  const told = heard.filter((m) => m.type === "stream-progress");
  assert.ok(told.length >= 3 && told.length <= 5, `${told.length} messages`);
  assert.deepEqual([told[1].recording, told[1].waiting, told[1].live], [true, "visible", false]);
  assert.ok(told.find((m) => m.waiting === null).at - changed < 390);
  await revoke("a");
});

test("the last message stays until the worker has no more use for it", async () => {
  await start("b", async () => ({ blob: new Blob(["xyz"]), ext: ".mp4", silent: true, lesser: 360 })).done;
  const { type, silent, lesser, files: [file] } = kept("b");
  assert.deepEqual([type, silent, lesser, file.size, file.ext], ["stream-done", true, 360, 3, ".mp4"]);
  await revoke("b");
  assert.equal(kept("b"), undefined);
});

test("a job that fails says why, once, and leaves nothing behind", async () => {
  const { heard, done } = start("c", async (job) => {
    await job.newFile();
    throw new UserError("errDrm");
  });
  const error = console.error;
  console.error = () => {};
  await done;
  console.error = error;
  assert.equal(heard.filter((m) => m.type === "stream-failed").length, 1);
  assert.deepEqual([kept("c").reason, kept("c").error.key], ["protected", "errDrm"]);
  assert.deepEqual(files(), []);
  await revoke("c");
});

test("revoked while it runs, a job goes without a word", async () => {
  const { heard, done } = start("d", async (job) => {
    await job.newFile();
    await job.net.sleep(60_000);
  });
  await wait(50);
  await revoke("d");
  await done;
  assert.deepEqual([...new Set(heard.map((m) => m.type))], ["stream-progress"]);
  assert.equal(kept("d"), undefined);
  assert.deepEqual(files(), []);
});
