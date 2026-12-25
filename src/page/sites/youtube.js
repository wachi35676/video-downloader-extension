// YouTube (Shorts, watch, embeds)

import { site } from "../site.js";

site({
  name: "youtube",
  resolve() {
    return null; // not written yet: the worker falls back to what the tab loaded
  },
});
