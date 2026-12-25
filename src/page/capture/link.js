// From the recorder in the page's world to the offscreen document, and back.
//
// Runs in the extension's own world, in the one loading of the page that is
// recorded. The page's own listeners do not get to see the message that brings
// the port: this one is on the window before any of them.

const PIECE = 3 * 2 ** 18; // bytes; a multiple of 3, so that the pieces of text can be put together again
const AHEAD = 12; // pieces on the way at once

addEventListener("message", hello, true);

function hello(e) {
  if (e.source !== window || e.data?.type !== "vdl:recorder" || !e.ports[0]) return;
  e.stopImmediatePropagation();
  removeEventListener("message", hello, true); // whatever comes now is not from us
  link(e.ports[0]);
}

function link(inner) {
  // The button has something to say here ("Press play to record it"), and that
  // may be before the player loads anything: this calls it in (src/button/door.js).
  void globalThis.videoButton;
  const outer = chrome.runtime.connect({ name: "capture" });
  const waiting = []; // messages of the recorder, in order
  let onTheWay = 0;

  outer.onMessage.addListener((message) => {
    if (message.type === "got") onTheWay--;
    else inner.postMessage(message);
    send();
  });
  // The offscreen document has what it wants, has given up, or never wanted this frame.
  outer.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    waiting.length = 0;
    inner.postMessage({ type: "stop" });
  });
  inner.onmessage = ({ data }) => {
    waiting.push(data);
    send();
  };

  let at = 0; // of the first waiting message's bytes
  function send() {
    while (waiting.length && onTheWay < AHEAD) {
      const { bytes, ...message } = waiting[0];
      if (!bytes) {
        outer.postMessage(message);
      } else {
        const piece = new Uint8Array(bytes, at, Math.min(PIECE, bytes.byteLength - at));
        at += piece.byteLength;
        onTheWay++;
        outer.postMessage({ ...message, text: piece.toBase64(), more: at < bytes.byteLength });
        if (at < bytes.byteLength) continue;
      }
      at = 0;
      waiting.shift();
    }
  }
}
