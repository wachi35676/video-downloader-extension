# The button on the video

Point at a video on any page: a small button shows at the video's top right. One
click, and the video is saved as an ordinary browser download. No other window,
no other program.

## How a click becomes a file

```
the page's own world (MAIN)          src/page/sites/<site>.js   what is this <video>? -> Source
   ^ vdl:ask   | vdl:answer          (events, see src/shared/channel.js)
   |           v
the extension's world, every frame   src/button/                draws the button, finds the video, takes the click
   |  "save"   ^ "save-state"
   v           |
service worker                       extension/save.js          options in order until one gives a file
                                     extension/background.js    queue, browser downloads, what each tab loaded
   |           ^
   v           |
offscreen document                   src/offscreen/             fetches and joins what is not one plain file
```

1. `src/button` asks the page's own world about the `<video>` (event `vdl:ask`).
2. The site's script, if there is one, answers with a **Source**.
3. `src/button` sends `{ type: "save", id, video, source, siteError }` to the worker.
4. The worker tries `source.options`, then what it saw that frame load, in order.
   The first option that gives a real video wins; the button only says "failed"
   when all of them failed.
5. The worker reports `{ type: "save-state", id, state, progress?, text? }` to the
   frame. States: `preparing`, `downloading`, `done`, `failed`.

## Source (a site script's answer; plain JSON)

```js
{
  id: "x:1234567890",        // the site's own id for this very video
  title: "NBA - Steph from the logo",   // for the file name: who, then what
  duration: 37.8,            // seconds, if known; lets the worker reject a wrong file
  options: [                 // best first; each one alone is enough to save the video
    { kind: "file",    url, width, height, bitrate, codec },  // one file with picture AND sound
    { kind: "stream",  url },                                 // an HLS or DASH manifest
    { kind: "media",   candidates: [videoUrl, audioUrl], duration },  // separate picture and sound, joined without re-encoding
    { kind: "youtube", url: "https://www.youtube.com/watch?v=…" },
  ],
}
```

- `kind: "file"` is the best kind: the browser downloads it itself, at once.
- **H.264 picture and AAC sound first**, at the highest resolution that has them:
  the files are for sending to people, and some chat apps play nothing else. VP9,
  AV1, HEVC or Opus only when there is nothing better.
- `referrer: "https://www.example.com/"` on an option whose server refuses requests
  without that Referer.
- `silent: true` when the original has no sound track, so that a file without
  sound is known to be right.
- `null` when the script cannot tell. Never guess: saving a neighbour's video is
  worse than failing.

## Rules

- **The clicked video is the saved video.** Feeds hold several players at once,
  reuse one `<video>` for many posts, and preload neighbours. Tie the element to
  its data by something on the element itself (poster, React props, the post's own
  link), not by "the latest one loaded".
- **Leave the page alone.** Nothing the page can notice, no extra requests before
  a click, no work per animation frame, no errors into its console. Hooks must
  survive the page doing odd things with fetch, XHR and prototypes.
- **Do not trust the page.** Whatever comes from it is only an address and a name.
- **DRM is off limits.** Say that the video is protected; never try to get round it.
- Site scripts read what the page already loaded. If they must ask the site for
  something, it is one request, on a click, of the kind the page itself makes.
- Permissions stay as they are.

## Building and testing

```
npm ci --ignore-scripts
npm run build          # extension/dist, then load extension/ unpacked
npm test               # unit tests (test/unit), no browser
npm run bench          # local pages with awkward players, in the installed Edge
node test/try.mjs <address…>   # saves the biggest video of real pages
```

`test/kit.mjs` drives the installed Edge off screen with a throwaway profile and
checks each saved file with ffprobe. `test/bench/pages` are the local pages.
