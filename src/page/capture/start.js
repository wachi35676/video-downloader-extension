// The recorder, put together. Two bundles start it: capture.js and capture-any.js.

import { drive } from "./drive.js";
import { offerOnlyH264, stayInThePage } from "./offer.js";
import { record } from "./record.js";

const NOBODY = 30_000; // ms without an answer

/** @param {boolean} onlyH264  the page is told that the browser plays nothing else */
export function start(onlyH264) {
  const { port1: port, port2 } = new MessageChannel();
  const post = port.postMessage.bind(port); // the browser's own, whatever the page puts in its place later
  const tell = (message, transfer = []) => post(message, transfer);
  const over = new AbortController();
  const undo = [stayInThePage(), onlyH264 ? offerOnlyH264(tell) : () => {}];
  const recorder = record(tell);
  let driver = null;

  const stop = () => {
    over.abort();
    recorder.stop();
    for (const f of undo.splice(0)) f();
    port.close();
  };
  const nobody = setTimeout(stop, NOBODY);

  port.onmessage = ({ data }) => {
    switch (data.type) {
      case "go":
        clearTimeout(nobody);
        driver = drive({ look: data.look, quick: data.quick, recorder, tell, signal: over.signal });
        driver.over.catch((e) => tell({ type: "failed", text: String(e?.stack ?? e) }));
        return;
      case "again":
        return driver?.again(data.ranges, data.must);
      case "stop": // done, given up, or this is another frame of the page
        return stop();
    }
  };

  // Protected video is not ours to save.
  addEventListener("encrypted", () => tell({ type: "protected" }), { capture: true, signal: over.signal });

  // Heard by link.js, which is on this window before any script of the page.
  postMessage({ type: "vdl:recorder" }, "/", [port2]);
}
