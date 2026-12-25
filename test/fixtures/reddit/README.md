`embed.html` is the page of a post shown on another site (embed.reddit.com), as
the signed-out test browser got it on 25 December 2026: cut down to the title,
the author and the player, without signatures, the author's name changed.

`packaged-media.json` is made up, in the shape of the attribute of that name in
`embed.html`, with a VP9 file next to each H.264 one, as open-source tools for
Reddit describe it. These also say what is known here of the pages that nobody
has recorded:

- `<shreddit-player>` / `<shreddit-player-2>`, open shadow root with the `<video>`;
  attributes `src`, `packaged-media-json`, `post-id`, `gif`, `poster`, `has-audio`:
  kryptobolt07/reddittweaks (docs/specs/video-control-spec.md, December 2026),
  kookaburrabarrel/sheddit (docs/engineering-log.md, measured up to November 2026)
- `packaged-media-json`: files `m2-res_<n>p.mp4` and, before them in the list,
  `m2-vp9-res_<n>p.mp4`; `e=` is when the signature runs out, about four hours;
  some videos never get the attribute, and the files of some answer 403: sheddit,
  Sulaiman-Dawood/quality-manager, quantavil/userscript (reddit-reels/AGENTS.md),
  joelacus/RedditEnhancer
- `<shreddit-post>` attributes `id`, `author`, `post-title`: the same
- old Reddit: `.thing[data-author]`, `a.title`, `.reddit-video-player-root[data-hls-url]`:
  joelacus/RedditEnhancer
