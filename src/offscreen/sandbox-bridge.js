// Talks to the sandbox page (iframe#sandbox in offscreen.html), which runs
// work that needs eval.

const TIMEOUT = 15_000;
const frame = document.getElementById("sandbox");
let nextId = 0;
const calls = new Map();
let heard = false; // has the page answered yet?

window.addEventListener("message", (e) => {
  if (e.source !== frame.contentWindow) return;
  const m = e.data;
  if (m?.op === "ready") heard = true;
  if (m?.op === "result") {
    const call = calls.get(m.id);
    calls.delete(m.id);
    if (m.error) call?.reject(new Error(m.error));
    else call?.resolve(m.result);
  }
});

// It may have loaded before this script did, so its first word can be missed.
async function ready() {
  for (const until = Date.now() + TIMEOUT; !heard; await new Promise((r) => setTimeout(r, 20))) {
    if (Date.now() > until) throw new Error("the sandbox page does not answer");
    frame.contentWindow.postMessage({ op: "ping" }, "*");
  }
}

export async function callSandbox(op, payload) {
  await ready();
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => (calls.delete(id), reject(new Error("the sandbox page takes too long"))), TIMEOUT);
    const settle = (done) => (value) => (clearTimeout(timer), done(value));
    calls.set(id, { resolve: settle(resolve), reject: settle(reject) });
    frame.contentWindow.postMessage({ op, id, ...payload }, "*");
  });
}
