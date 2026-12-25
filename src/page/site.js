// Every site script (./sites/<name>.js) is its own bundle, runs in the page's
// own world from the very start (document_start, MAIN), and calls site() once.
//
// It can see what the site's code sees (its JSON, its React props, its player),
// which the extension's own content script cannot. The page could also forge
// or read these events; that is fine. An answer only says where the page's own
// video is, and the worker treats it as untrusted input (extension/save.js).

import { ANSWER, ASK } from "../shared/channel.js";

const TIMEOUT = 10_000;

/**
 * @param {object} options
 * @param {string} options.name
 * @param {(video: HTMLVideoElement) => Promise<Source|null>|Source|null} options.resolve
 *   Which video is this? Called on a click. Throwing or returning null makes
 *   the worker fall back to what it saw the tab load.
 * @param {() => void} [options.start] Runs once, before any of the page's code.
 */
export function site({ name, resolve, start }) {
  try {
    start?.();
  } catch (e) {
    console.debug(`[video button] ${name}: ${e}`);
  }
  window.addEventListener(
    ASK,
    async (event) => {
      if (event.target === window) return event.preventDefault(); // only "is there a script?" (extension/fresh.js)
      const video = event.composedPath()[0];
      if (!(video instanceof HTMLVideoElement)) return;
      const { n } = JSON.parse(event.detail);
      event.preventDefault(); // "I will answer"
      event.stopImmediatePropagation();
      let source = null;
      let error;
      try {
        const late = new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), TIMEOUT));
        // Inside a function of its own: a resolve() that throws at once must still
        // meet `late`, whose rejection would otherwise turn up in the page's console.
        const answer = (async () => resolve(video))();
        source = (await Promise.race([answer, late])) ?? null;
      } catch (e) {
        error = `${name}: ${e?.message ?? e}`;
      }
      window.dispatchEvent(new CustomEvent(ANSWER, { detail: JSON.stringify({ n, source, error }) }));
    },
    true
  );
}
