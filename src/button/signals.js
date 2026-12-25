// What the button's own scripts tell each other, by way of the page.

// To the other frames of the page (postMessage): the button is up here, or not any more.
export const SHOWN = "video-button:shown";
export const HIDDEN = "video-button:hidden";

// Between the script of an extension that was updated and the new one (events on the window):
export const HERE = "vdl:here"; // the new script has arrived
export const CLICKED = "vdl:clicked"; // … the old one tells it, at once: there was a click here ("x y")

/** False once the extension was updated, switched off or removed under the open page. */
export function alive() {
  try {
    return !!chrome.runtime?.id;
  } catch {
    return false;
  }
}
