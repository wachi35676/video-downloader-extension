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
                                                                (all but door.js only once there is a video)
   |  "save"   ^ "save-state"
   v           |
service worker                       extension/save.js          options in order until one gives a file
                                       attempt.js                 one option -> one finished download
                                       look.js, downloads.js      looks at an address first; the browser's own downloads
                                       jobs.js, rules.js          the offscreen document's jobs, and the Referer for them
                                       names.js, address.js       page text -> file name; which addresses are fetched
                                       fresh.js                   a new build in the folder; pages that were open before
                                     extension/background.js    what each tab loaded
   |           ^
   v           |
offscreen document                   src/offscreen/             fetches and joins what is not one plain file
```

1. `src/button` asks the page's own world about the `<video>` (event `vdl:ask`).
2. The site's script, if there is one, answers with a **Source**.
3. `src/button` sends `{ type: "save", id, video, source, siteError }` to the worker.
4. The worker tries `source.options` in order, and after them only what the
   clicked player itself is at: the file at its own address, or the data behind it
   that the page holds. When the site's script has no options (`null`, or an empty
   list), `extension/seen.js` looks for the file or stream that belongs to the
   player among all that the frame loaded. The first option that gives a real
   video wins; the button only says "failed" when all of them failed.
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

`{ type: "save-state", id, state, progress, paused, live, silent, lesser, reason, text }`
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
| `done` | the file is on the disk. `silent: true`: its sound could not be had. `lesser: 360`: it has only this many lines, and the site has better that could not be had; absent when there is nothing to say |
| `failed` | `reason`: `offline`, `network`, `refused`, `gone`, `notVideo`, `protected`, `disk`, `diskFull`, `blocked` (the browser or Windows stopped the file), `notFound`, `other`. `text` only when it says more than that: "This video is private" |
| `cancelled` | by the person, in Edge's list or with `save-stop`. Not an error |

`{ type: "save-near" }` goes to every open page before the worker loads the
extension again (see "A new build"). A frame whose button is up, or which is
working on a click, answers `true`; the others do not answer at all.

A second click on the same video while it is being saved joins that save. The
same video means: the same `source.id` on the same site, or the same address in
the same page. After it has ended, a click saves it again, as "(1)".

The last resort is to load the page again and record the video while it plays.
It is never done without being asked for:

- A button that can offer it sends `canRecord: true` with its "save". If that save
  fails, and recording could help, its `save-state` has `record: true`, `takes`
  (about how many seconds) and, when something was typed that would be lost,
  `typed: true`. The button says all of that before it can be clicked.
- When the person agrees, the button sends another "save" with a new `id` and
  `record: true, look, quick`, and `typed: true` when it had said so. It has this one
  way and no other; a failure does not offer it again. Only when something was typed
  since the offer was made, nothing is loaded and the offer comes again, with `typed`.
- The page is loaded anew meanwhile. The states of such a save therefore go to the
  tab and frame, not to the document that was clicked in, and carry `path` (which
  player it is) and `waiting` (the person has to start it, or an advert is on).

For the test kit the button's element has `data-video-button` and `data-state`
(`idle`, `preparing`, `downloading`, `recording`, `done`, `failed`).

## The last resort: recording

Some players have no address that leads to a whole file: pieces that load only
once, or that the site's own script has to unscramble. What the browser is given
to play is ordinary video again, so it can be kept there. The messages for it are
above; this is what happens after the person has agreed.

1. `whyNot(video)` (`src/button/record.js`) is behind `canRecord`: null, or why
   there is nothing to offer. An address of its own, a camera, a live stream,
   protected video; and never on YouTube, X, Instagram, Facebook, TikTok or Reddit.
   `lookAt(video)` gives `look`, by which the video is recognised once the page is
   there again: its length, the picture at that moment, its place.
2. `extension/capture.js` knows what it would cost the person: `takes(seconds)`, by
   what was measured, and `typedIn(save)`, whether something typed would be lost. It
   asks the frames that would be loaded again; they say yes or no, never what it is,
   and no answer within 3 s counts as yes.
   After the click it registers the recorder for that site, loads the tab again
   (or only the frame the video is in) and takes the registration away as soon as
   the recorder has spoken. On no other page, and at no other time, is anything of
   it there.
3. The recorder (`src/page/capture/`) keeps what the player hands to the browser,
   and has the video played through. `quick: true` mutes it and jumps along in it,
   about as fast as its player can load; `false` lets it play as always. What the
   person does to the video comes first, and in the end it is where it was.
4. `src/offscreen/capture.js` makes one MP4 of it, in one quality and without
   encoding anything, and compares it with what the browser says it has played. A
   hole, or a doubt about which video it is: no file.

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
  track, so that a file without sound is known to be right. On an option it may
  also mean: this file is everything the site has, so if it has no sound, there is
  none. The button never says "no sound" about such a file. Without the mark, a
  file without sound is only kept when no other option of the site has the sound.
- `lesser: 360` on an option that has only this many lines, when the site has the
  same video in better H.264 that the extension cannot get: the button says so.
- `duration` lets the worker reject a file of another length (off by more than 2 s
  and 2 %). Leave it out rather than guess.
- Addresses are `http(s)`. A page of the internet cannot name one in the person's
  own network. The person's cookies only go to addresses of the site that the
  frame itself is on (`extension/address.js`).
- `null` when the script cannot tell. Never guess: saving a neighbour's video is
  worse than failing.

## Sites without a script

`extension/seen.js` finds out which file or stream belongs to the clicked
`<video>`. The toolbar popup asks the same function. Nothing says it outright,
so it collects facts from three sides and compares them (`match.js`):

- `inspect(video)` in `src/button/inspect.js`: what the element says of itself.
  It takes notes from the start of the page (when each player began to load, what
  the frame asked the network for) and never touches the page.
- `background.js` ("Stream detection"): manifests and media files that each tab
  loaded, with the frame's `documentId`; those of the site's own workers, which
  belong to no tab, apart from them.
- `in-page.js`: functions that run in the frame only after a click. They read
  manifests from the browser's cache, look behind a `blob:` address, and ask the
  page's own player what it plays. No player is known by name except JW Player
  and Video.js; any object that holds this `<video>` and an address counts. The
  addresses they ask for end in `#t=0`: no server sees that, but the two above do,
  and do not note them as something the player asked for.

First goes out what cannot be it: another length, or asked for only when the
player already had its film. What is left is compared, facts before hints: the
seconds in the buffer against the pieces that were fetched, the length, the size
of the picture; then what the player says, whose frame asked, and when. As soon as
there is more than one film the length has to fit exactly: the next episode is as
long as this one, but for a second. **If two films are left and nothing tells them
apart, the answer is "can't tell"**, never the likelier one.
`test/unit/generic-rivals.test.mjs` has the situations.

What the page says next to the player ("1080p", "download") is offered only when it
is as long as what plays, and one film: several of one size and format under
different names are a list of films.

`VideoInfo`, what `inspect()` returns:

| Field | |
|---|---|
| `src` | its address now; `blob:srcObject` when a MediaSource was given without one; `""` when it has none yet |
| `duration`, `live`, `growing` | seconds or null; endless; a live stream that shows how much there has been so far |
| `width`, `height`, `buffered` | of the picture; `[from, to][]` |
| `since`, `ready` | when it last began to load something, and when it knew the length (ms, the worker's clock) |
| `player` | a number for this `<video>` element |
| `others` | the same of everything else that this frame's players have loaded; with the same `player`: what this element had before |
| `requests` | what the frame asked for: `{ url, by, type, size, first, last, times, inside }`; `inside`: a service worker was asked first |
| `addresses` | hints written near the player: `{ url, type, lines, by }`, `by` = `source`, `attribute`, `link`, `page` or `script` |
| `camera`, `protected` | a camera, call or drawing; has keys for protected videos |
| `titles` | `own`, `near`, `page`, `document`: where a name can come from |

Options that only come from here, besides `file`, `stream` and `media`:

- `{ kind: "page", url }`: only the page itself can load it (its service worker
  answers for the address). `readInPage()` reads it there, piece by piece, and has
  a look at the beginning like at any other file.
- `ext`: the file's ending, when the address does not have one (`blob:`).
- `texts: { address: manifest }`: the page's own copy of the manifests, for
  addresses that were good for one request only. Also a master of our own, when the
  playlists of picture and sound were seen and the one that named both is gone.
- `lines`: what a stream will be saved in: the biggest H.264 picture.

When there is nothing to offer, `why` is the message that says so: `seenNotStarted`,
`seenCamera`, `seenProtected`, `seenPieces` (loaded in pieces that no list names),
`seenUnsure` (several videos fit) or `seenNothing`.

`test/bench/pages/generic-*.html` has a page for each way a site can feed its
player. `node test/e2e/generic.mjs` clicks them all and checks the files;
`--answer` only shows what would be offered, which takes a tenth of the time.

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
node test/e2e/save.mjs         # from click to file: every kind of server, the worker stopped on purpose
node test/try.mjs <address…>   # saves the biggest video of real pages
```

`test/kit.mjs` drives the installed Edge off screen with a throwaway profile and
checks each saved file with ffprobe. `test/bench/pages` are the local pages.
`test/unit/browser.mjs` is a stand-in for Edge that runs the worker in Node, with
a clock of its own and a worker that can be stopped at any call it makes.

### A new build

Of an extension that was added with "Load unpacked", Edge goes on running the
service worker it saw first, also after a restart, next to new scripts in the
pages. (When it starts it registers a worker again only for another version
number, and even then the old script stays, since its address is the same.) So
every build writes a new number into `extension/dist/build.js`, and
`extension/fresh.js` compares the one it was started with to the one in the
folder: when Edge starts, and every few minutes. If they differ, the extension is
loaded again, once for each number, while no save runs, the popup is closed and no
button is up. **After a change in `extension/` run `npm run build`, too**, or Edge
will not notice. (`test/kit.mjs` loads the extension again at every start, so tests
always run what is in the folder. `node test/e2e/fresh.mjs` checks all this with an
extension that was added the way a person does it, `test/edge.mjs`.)

Pages that are open while the extension is added, switched on or loaded again have
no button, or one that reaches nobody any more. The dead one takes itself off, and
the worker puts a new one in at its first start.
