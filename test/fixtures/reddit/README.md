Recorded by the signed-out test browser on 25 December 2026, cut down to what the
script reads and its surroundings, without signatures, the authors' names changed:

- `feed.html`: three posts of feeds (r/oddlysatisfying, r/gifs). The first has
  whole files, VP9 before H.264; the second has none, as many further down in a
  feed; the third is a GIF.
- `embed.html`: a post shown on another site (embed.reddit.com).

What nobody has seen here, and where the tests have it from:

- `<shreddit-player-2>`, `has-audio`, `<shreddit-ad-post>`, comments and results of
  a search: kryptobolt07/reddittweaks (docs/specs/video-control-spec.md, December
  2026), kookaburrabarrel/sheddit (docs/engineering-log.md, up to November 2026),
  quantavil/userscript (reddit-reels/AGENTS.md)
- the files of some videos answer 403; `e=` is when a signature runs out, after
  about four hours: sheddit, Sulaiman-Dawood/quality-manager
- old Reddit, which asks a signed-out browser to log in: `.thing[data-author]`,
  `a.title`, `.reddit-video-player-root[data-hls-url]`: joelacus/RedditEnhancer
