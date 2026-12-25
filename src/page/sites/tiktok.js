// TikTok: feeds, single videos, the full-window viewer, Explore, profiles,
// search, and players embedded in other sites. Everything is read on the
// click; until then the script does nothing on the page.

import { site } from "../site.js";
import { findPost } from "../tiktok/find.js";
import { toSource } from "../tiktok/source.js";

site({
  name: "tiktok",
  async resolve(video) {
    const { duration } = video; // … of this post; findPost() may take a while
    const post = await findPost(video);
    return post && toSource(post, duration);
  },
});
