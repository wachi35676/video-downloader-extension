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
                                       attempt.js                 one option -> one finished download
                                       look.js, downloads.js      looks at an address first; the browser's own downloads
                                       jobs.js, rules.js          the offscreen document's jobs, and the Referer for them
                                       names.js, address.js       page text -> file name; which addresses are fetched
                                     extension/background.js    what each tab loaded
   |           ^
   v           |
offscreen document                   src/offscreen/             fetches and joins what is not one plain file
```

1. `src/button` asks the page's own world about the `<video>` (event `vdl:ask`).
2. The site's script, if there is one, answers with a **Source**.
3. `src/button` sends `{ type: "save", id, video, source, siteError }` to the worker.
4. The worker tries `source.options` in order, and after them only the address
   the clicked player itself is at. When the site's script has no options (`null`,
   or an empty list), `extension/seen.js` looks for the file or stream that belongs
   to the player among all that the frame loaded. The first option that gives a
   real video wins; the button only says "failed" when all of them failed.
5. The worker reports `{ type: "save-state", id, … }` to the frame, see below.

A plain file is looked at first (64 KB, one round trip): a refusal, a sign-in
page, another video's length or a missing sound track sends the worker to the
next option before anything shows in the download list. Then the browser
downloads the file itself. Where a server wants the page's Referer, which
`chrome.downloads` cannot send, the offscreen document fetches the file, and it
appears in the list when it is complete.

## Messages between button and worker

The worker can be stopped by the browser at any moment, so every message can
get lost, and nothing may hang because of it.

| From the button | Answer |
|---|---|
| `{ type: "save", id, video, source, siteError }` | `{ ok: true }` once the click is stored where it survives. No answer: the button sends the same message again (3 tries), with the **same id**; the worker never saves an id twice |
| `{ type: "save-check", id }`, when a running save has not been heard of for 10 s | the fields of `save-state`; `{ state: "cancelled" }` when the worker knows nothing of it (the browser was restarted) |
| `{ type: "save-stop", id }` | ends a live recording and keeps its file; gives up any other save |

`{ type: "save-state", id, state, progress, paused, live, silent, reason, text }`
goes to the frame of every button that waits for the save, at least every five
seconds while it runs. The button answers `true` when the person can see that
state now, and `false` when not; that decides whether a failure becomes a
Windows notification. ("Done" only becomes one when the page is gone: Edge
shows finished downloads itself.)

| `state` | |
|---|---|
| `preparing` | |
| `downloading` | `progress` 0..1, or null while the size is unknown. `paused: true`: in Edge's own list, or Edge asks something (then `text` says so) |
| `recording` | the video has to play through to be saved (`progress`), or it is a live stream (`live: true`) |
| `done` | the file is on the disk. `silent: true`: its sound could not be had |
| `failed` | `reason`: `offline`, `network`, `refused`, `gone`, `notVideo`, `protected`, `disk`, `diskFull`, `blocked` (the browser or Windows stopped the file), `notFound`, `other`. `text` only when it says more than that: "This video is private" |
| `cancelled` | by the person, in Edge's list or with `save-stop`. Not an error |

A second click on the same video while it is being saved joins that save. The
same video means: the same `source.id` on the same site, or the same address in
the same page. After it has ended, a click saves it again, as "(1)".

For the test kit the button's element has `data-video-button` and `data-state`
(`idle`, `preparing`, `downloading`, `recording`, `done`, `failed`).

## The last resort: recording

Some players have no address that leads to a whole file: pieces that load only
once, or that the site's own script has to unscramble. What the browser is given
to play is ordinary video again, so it can be kept there. That takes a second
yes from the person, because the page is loaded again for it and the video is
played through in front of them.

1. With each click the button says whether that would be possible: `canRecord`,
   from `whyNot(video) === null` (`src/button/record.js`). Not for a video with an
   address of its own, a camera, a live stream, protected video, or on YouTube, X,
   Instagram, Facebook, TikTok and Reddit.
2. When every option has failed, `save-state` says `failed` with `record: true`,
   and the button offers it.
3. The click on that offer sends `{ type: "save", id, record: true, quick, look, video }`.
   `look` (`lookAt(video)`) is how the video is recognised after the page was loaded
   again: its length, the picture at that moment, its place. `quick: true` mutes
   the video and jumps along in it, about as fast as its player can load; `false`
   lets it play as always.
4. `extension/capture.js` registers the recorder for that site, loads the tab again
   (or only the frame the video is in) and takes the registration away as soon as
   the recorder has spoken. On no other page, and at no other time, is anything of
   it there.
5. The recorder (`src/page/capture/`) keeps what the player hands to the browser,
   and has the video played through. `src/offscreen/capture.js` makes one MP4 of
   it, in one quality and without encoding anything, and compares it with what the
   browser says it has played. A hole or a doubt about which video it is: no file.

While that goes on, `save-state` goes to the tab and frame (the document is a new
one) and has two more fields: `path`, where the video is now (`elementAt(path)`), and
`waiting`, `"play"` when the person has to press play and `"advert"` when something
else is playing first.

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
  without a Referer: it saves one refused request. What is sent is always the
  address of the page the player is in, as the browser itself would do.
- `silent: true`, on the source or on one option, when the original has no sound
  track, so that a file without sound is known to be right. Otherwise such a file
  is only kept when no other option of the site has the sound.
- `duration` lets the worker reject a file of another length (off by more than 2 s
  and 2 %). Leave it out rather than guess.
- Addresses are `http(s)`. A page of the internet cannot name one in the person's
  own network.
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
