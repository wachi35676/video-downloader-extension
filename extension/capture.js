// The worker's part of the last resort (src/page/capture.js): loads the page
// again with the recorder in it.
//
// The recorder is registered for the one site, right before, and taken away as
// soon as it has spoken, so it is in this one loading and nowhere else. A frame
// is loaded again by itself; the page around it stays as it is.

const SCRIPTS = "capture";

let line = Promise.resolve();
const inTurn = (f) => (line = line.then(f, f));

async function put(origin, anyCodec) {
  await take();
  const scripts = [
    // First the listener, then what it is to hear.
    { id: `${SCRIPTS}-link`, js: ["dist/capture-link.js"], world: "ISOLATED" },
    { id: SCRIPTS, js: [`dist/capture${anyCodec ? "-any" : ""}.js`], world: "MAIN" },
  ];
  await chrome.scripting.registerContentScripts(scripts.map((script) => ({ ...script, matches: [`${origin}/*`], allFrames: true, matchOriginAsFallback: true, runAt: "document_start", persistAcrossSessions: false })));
}

async function take() {
  const ids = (await chrome.scripting.getRegisteredContentScripts()).map(({ id }) => id).filter((id) => id.startsWith(SCRIPTS));
  if (ids.length) await chrome.scripting.unregisterContentScripts({ ids });
}

async function loadAgain({ tabId, frameId, url, anyCodec }) {
  await inTurn(() => put(new URL(url).origin, anyCodec));
  if (frameId) await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, func: () => location.reload() });
  else await chrome.tabs.reload(tabId);
}

// Asked for by the offscreen document, which cannot do this itself.
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.tab || sender.url !== chrome.runtime.getURL("offscreen.html")) return;
  const work = { "capture-load": () => loadAgain(message), "capture-loaded": () => inTurn(take) }[message?.type];
  if (!work) return;
  work().then(
    () => reply({ ok: true }),
    (e) => reply({ error: String(e?.message ?? e) })
  );
  return true;
});

// Left over when Edge stopped the worker in between.
inTurn(take).catch(() => {});
