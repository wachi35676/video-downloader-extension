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
//   start.js   puts these together
//   record.js  passes on everything the page gives to its MediaSources
//   drive.js   finds the video that was clicked and has it played through
//   offer.js   what the page is told about the browser: that it plays H.264
//   link.js    in the extension's own world: on to the offscreen document
//   look.js    which video was clicked, for finding it again

import { start } from "./capture/start.js";

start(true);
