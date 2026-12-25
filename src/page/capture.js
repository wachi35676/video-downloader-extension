// The last resort: keep what the page's own player hands to the browser.
//
// The worker registers this script only while a save needs it, and it only does
// something inside the extension's own offscreen document, where a hidden
// second copy of the page plays the video through (src/offscreen/capture.js).
// In every page somebody looks at it stops at the first line.

import { drive } from "./capture/drive.js";
import { record } from "./capture/record.js";
import { setTheStage } from "./capture/stage.js";

const home = location.ancestorOrigins?.[location.ancestorOrigins.length - 1] ?? "";
if (home.startsWith("chrome-extension://")) begin();

function begin() {
  // The copy itself is told what to do through its window's name, before any
  // of the page's code runs. Frames inside it wait to be told by message.
  let job = null;
  try {
    if (parent === top) job = JSON.parse(window.name);
    window.name = "";
  } catch {}
  const same = job && location.origin === job.origin;
  const silent = setTheStage({ h264Only: job?.h264Only ?? true, cookies: same ? job.cookies : null, referrer: same ? job.referrer : null });

  // A channel of our own, so that the page's message listeners see nothing.
  const { port1: port, port2 } = new MessageChannel();
  const tell = (message, transfer) => port.postMessage(message, transfer ?? []);
  const recorder = record(tell);
  const stop = new AbortController();

  // Protected video is not ours to save.
  addEventListener("encrypted", () => tell({ type: "protected" }), true);

  port.onmessage = ({ data }) => {
    if (data.type === "stop") stop.abort();
    if (data.type === "look") drive({ look: data.look, recorder, silent, tell, signal: stop.signal }).catch((e) => tell({ type: "error", text: String(e?.stack ?? e) }));
  };
  top.postMessage({ type: "vdl:copy", url: location.href }, home, [port2]);
}
