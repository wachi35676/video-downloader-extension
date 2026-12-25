// The last resort: keep what the page's own player hands to the browser.
//
// Every other way needs an address that leads to the whole video. Some sites
// have none: pieces that can be fetched only once, scrambled by the site's own
// code, or sent over a socket. But what the browser is given to play is plain
// video again. This keeps it.
//
// It has to be there before the player starts: what the pieces are is said
// once, in front of the first (dash.js and video.js repeat it now and then,
// hls.js and Shaka never do). So nothing of this is on any page until the
// person has agreed to have the page loaded again for it. Then the worker
// (extension/capture.js) puts this script and link.js into that one loading.
//
//   record.js  passes on everything the page gives to its MediaSources
//   drive.js   finds the video that was clicked and has it played through
//   link.js    in the extension's own world: on to the offscreen document
//   look.js    which video was clicked, for finding it again

import { drive } from "./capture/drive.js";
import { offerOnlyH264, stayInThePage } from "./capture/offer.js";
import { record } from "./capture/record.js";

const NOBODY = 10_000; // ms without an answer

const { port1: port, port2 } = new MessageChannel();
const tell = (message, transfer = []) => port.postMessage(message, transfer);
const over = new AbortController();
const undo = [offerOnlyH264(tell), stayInThePage()];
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
      if (data.anyCodec) undo.shift()?.();
      driver = drive({ look: data.look, quick: data.quick, recorder, tell, signal: over.signal });
      driver.over.catch((e) => tell({ type: "error", text: String(e?.stack ?? e) }));
      return;
    case "again":
      return driver?.again(data.ranges);
    case "stop": // done, given up, or this is another frame of the page
      return stop();
  }
};

// Protected video is not ours to save.
addEventListener("encrypted", () => tell({ type: "protected" }), true);

// Heard by link.js, which is on this window before any script of the page.
postMessage({ type: "vdl:recorder" }, "/", [port2]);
