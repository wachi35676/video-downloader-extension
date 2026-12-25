// X (x.com, twitter.com and embedded posts)
//
// Every uploaded video has ready MP4 files of several sizes, picture and sound
// in one; X's own data lists them. So a save is: which video is in this
// element, and what does the data say about it?
//
// The element proves which one it is (x/player.js). The data comes from the
// replies the page loaded, or from X's store, or from the player itself.

import { watchReplies } from "../replies.js";
import { site } from "../site.js";
import { createLibrary } from "../x/library.js";
import { sourceFor } from "../x/source.js";

// Timelines, posts and search; messages; an embedded post. Not X's endless
// streams (live_pipeline, Grok's answers).
const REPLIES = [
  /^https:\/\/(?:[\w-]+\.)*(?:x|twitter)\.com\/(?:i\/api\/)?(?:graphql|1\.1\/dm|2\/(?:guide|notifications|search))\b/,
  /^https:\/\/cdn\.syndication\.twimg\.com\/tweet-result\b/,
];
const ROOM = 4_000_000; // characters

const library = createLibrary();
const unread = [];

// Most replies are never needed, so they are read on a click; before that only
// the oldest ones, when many have piled up.
function read(room = 0) {
  let size = unread.reduce((sum, reply) => sum + reply.length, 0);
  while (size > room) {
    const reply = unread.shift();
    size -= reply.length;
    try {
      library.add(reply);
    } catch {} // what it had until then stays
  }
}

site({
  name: "x",
  start() {
    watchReplies(
      (url) => REPLIES.some((address) => address.test(url)),
      (reply) => {
        if (!reply.includes("video.twimg.com")) return;
        unread.push(reply);
        read(ROOM);
      }
    );
  },
  resolve(video) {
    read();
    return sourceFor(video, library);
  },
});
