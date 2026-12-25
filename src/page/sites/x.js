// X (x.com, twitter.com and embedded posts)

import { site } from "../site.js";

site({
  name: "x",
  resolve() {
    return null; // not written yet: the worker falls back to what the tab loaded
  },
});
