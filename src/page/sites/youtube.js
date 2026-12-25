// YouTube (Shorts, watch, the small player, hover previews, embeds)

import { site } from "../site.js";
import { decide, lengthOf, look, nameOf, playerOf, watchUrl } from "../youtube-player.js";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const PATIENCE = 2000;

site({
  name: "youtube",
  async resolve(video) {
    const player = playerOf(video);
    if (!player) return null;
    // Asked at once, while the clicked video is still the one on screen.
    let seen = look(player, location.href);
    let { id, sure } = decide(seen);
    for (const until = Date.now() + PATIENCE; !sure && Date.now() < until; ) {
      await wait(50);
      seen = look(player, location.href);
      ({ id, sure } = decide(seen));
    }
    // Still not agreed: an embed that was given another video, for one. What
    // the player itself says is what is on screen.
    if (!id) return null;
    return {
      id: `youtube:${id}`,
      title: nameOf(seen),
      duration: lengthOf(video, seen),
      // One Referer for all of YouTube, whatever page the player is on.
      options: [{ kind: "youtube", url: watchUrl(id), referrer: "https://www.youtube.com/" }],
    };
  },
});
