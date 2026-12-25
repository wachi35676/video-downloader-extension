Nothing here was recorded from reddit.com: it shows the signed-out test browser a
"Prove your humanity" page. `packaged-media.json` is made up, in the shape that
open-source tools for Reddit describe and read:

- `<shreddit-player>` / `<shreddit-player-2>`, open shadow root with the `<video>`;
  attributes `src`, `packaged-media-json`, `post-id`, `gif`, `poster`, `has-audio`:
  kryptobolt07/reddittweaks (docs/specs/video-control-spec.md, December 2026),
  kookaburrabarrel/sheddit (docs/engineering-log.md, measured up to November 2026)
- `packaged-media-json`: `playbackMp4s.permutations[].source.{url,dimensions}`; files
  `m2-res_<n>p.mp4` and, before them in the list, `m2-vp9-res_<n>p.mp4`; `e=` is when
  the signature runs out, about four hours; some videos never get the attribute, and
  the files of some answer 403: sheddit, Sulaiman-Dawood/quality-manager,
  quantavil/userscript (reddit-reels/AGENTS.md), joelacus/RedditEnhancer
- `<shreddit-post>` attributes `id`, `author`, `post-title`: the same
- embed.reddit.com: `<shreddit-embed-title>`, `a[href*="/user/"]`: iAverages/abembed,
  nileshterabaap/aelixto
- old Reddit: `.thing[data-author]`, `a.title`, `.reddit-video-player-root[data-hls-url]`:
  joelacus/RedditEnhancer
