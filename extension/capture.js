// The worker's part of the last resort (src/page/capture.js): what it would
// cost the person, and loading the page again with the recorder in it.
//
// The recorder is registered for the one site, right before, and taken away as
// soon as it has spoken, so it is in this one loading and nowhere else. A frame
// is loaded again by itself; the page around it stays as it is.

// --- What it would cost ---------------------------------------------------------------

/** About how many seconds it takes to record a video of so many, with the loading of the page. */
export const takes = (duration) => (duration > 0 ? Math.ceil(5 + duration * 0.4) : undefined);

/** Would something be lost that the person has typed, if the frame with the video were loaded again? */
export async function typedIn({ tabId, frameId }) {
  const frames = await Promise.race([
    chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: whatIsTyped, injectImmediately: true }),
    new Promise((resolve) => setTimeout(resolve, 3000)),
  ]).catch(() => null);
  const place = frames?.find((frame) => frame.frameId === frameId)?.result?.place;
  // No answer, or one frame could not be looked at: a warning too many is better than one too few.
  if (!place) return true;
  const isLoadedAgain = (frame) => place.every((n, i) => frame.place[i] === n); // this one, or inside it
  return frames.some(({ result }) => !result || (result.typed && isLoadedAgain(result)));
}

// Runs in every frame of the page, in the extension's own world. It says whether
// there is something, never what, and its place in the page: [] is the page
// itself, [2, 0] the first frame in its third one.
function whatIsTyped() {
  // Changed by hand, then left again: the browser remembers that. (The page's scripts
  // fill in fields, too, and React copies what is typed into `defaultValue`.)
  const changed = (field) => field.matches(":user-valid, :user-invalid");
  const SEARCH = "[type=search], [role=searchbox], [role=search] *, search *, [name=q], [name=query], [name=search], [name=s]";
  const isTyped = (field) => {
    // These are often hidden behind a label. Outside of a form they are a player's settings.
    if (field.localName === "select" || /^(checkbox|radio)$/.test(field.type)) return !!field.form && changed(field);
    if (field.type === "file") return field.files.length > 0;
    if (field.localName !== "textarea" && field.localName !== "input") return field.isContentEditable && field.checkVisibility() && field.textContent.trim() !== "";
    if (/^(button|submit|reset|image|range|color)$/.test(field.type) || !field.value || field.matches(SEARCH)) return false;
    return changed(field) || field.getRootNode().activeElement === field || (field.value !== field.defaultValue && field.checkVisibility() && !field.matches(":autofill"));
  };
  const roots = [document];
  // Shadow roots are found on the way.
  for (const root of roots)
    for (const element of root.querySelectorAll("*")) {
      const inner = element.shadowRoot ?? (element instanceof HTMLElement && element.localName.includes("-") ? chrome.dom.openOrClosedShadowRoot(element) : null);
      if (inner) roots.push(inner);
    }
  const place = [];
  for (let frame = window; frame !== frame.parent; frame = frame.parent) place.unshift(Array.from({ length: frame.parent.length }, (_, i) => frame.parent[i]).indexOf(frame));
  return { typed: roots.some((root) => [...root.querySelectorAll("input, textarea, select, [contenteditable]")].some(isTyped)), place };
}

// --- Loading it again -----------------------------------------------------------------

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
