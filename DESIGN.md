# Design

What the extension looks like and how it behaves, and why. So far this covers the
button on the video (`src/button`), the one part of it that people see on every
site. Follow it, or change it here first.

## What it has to be

A guest on other people's pages. It sits on a picture nobody can foresee, next to
a player's own controls, and is looked at for a second by somebody who wants one
thing: this video, saved.

- **One button, one click.** No menu, no second control, no question. Quality and
  "sound only" are choices for the toolbar popup, where there is room to explain them.
- **It belongs to the video.** Top right corner of what can be seen of the picture,
  moving with it, coming and going with the player's own controls.
- **It never costs a click that was meant for the page.** It moves aside for
  anything clickable, its own clicks never reach the page, and a click in the moment in
  which it comes up under the pointer is still the page's.
- **It says what is true.** Never "Saved" before the file is there, never a
  percentage that is not known, never silence after a click.

## Colour

A deep blue ink on every site, light or dark. A theme that followed the page would
be wrong half of the time: what lies behind the button is a moving picture, not the
page. The blue is the one of the extension's icon, taken down to ink and up to sky.

| Name  | Value                         | For                                                    |
| ----- | ----------------------------- | ------------------------------------------------------ |
| ink   | `oklch(0.21 0.028 262 / 0.94)` | the ground                                             |
| ink, pointed at | `oklch(0.31 0.045 262 / 0.97)` | the ground under the pointer                 |
| paper | `oklch(0.985 0.003 262)`      | words, the tray under the arrow, the ring of the focus |
| sky   | `oklch(0.81 0.105 248)`       | the arrow, the progress, what a click does             |
| mint  | `oklch(0.85 0.15 158)`        | the check of a finished download                       |
| amber | `oklch(0.84 0.13 75)`         | the mark of a failure                                  |
| red   | `oklch(0.71 0.18 25)`         | the dot of a recording, nothing else                   |

Contrast over the worst picture (pure white or pure black behind the 6 % that shine
through), also under the pointer: words 11.5 : 1 and up, sky 6.7 : 1, mint 8 : 1,
amber 7.2 : 1, red 4.3 : 1. Colour is never alone: every state has its own shape and words.

The edge is a hairline of 17 % white and a small dark shadow. One of the two shows
on any picture: the line on black, the ground itself on white.

A failure is amber, not red. Nothing is broken on the person's side, and the next
step is one click away.

## Shape, size, type

|                   | Normal               | Small player (under 320 px wide or 110 px high) | With a message |
| ----------------- | -------------------- | ------------------------ | ------------------------ |
| Shows             | icon and word        | icon only                | icon and two lines, always in full |
| Size              | 34 px high; one width for all the words of a download, 107 px in English | 32 × 32 px | up to 270 px wide |
| Radius            | 11 px                | 10 px                    | 11 px                    |
| From the corner   | 12 px (16 px on videos over 900 px wide) | 8 px | the same as the button had |

- **Nothing jumps.** From "Download" to "Saved" the button keeps its size, and the icon its place: no other word of
  a download is longer than the first one, in any language, and the button is never narrower than that. Only a
  message needs more room; it begins in the same corner.
- 11 px on 34 px is neither a pill, which would look like a chip of the player's, nor
  the square of an advert. On rounded and round players the button moves inwards until
  the curve no longer cuts into it.
- The place that counts as "on the button" is 3 px bigger on every side: at least 38 × 38 px.
- Padding is 9 px on the icon's side and 12 px on the other: the icon brings air of its own.
- Type: `"Segoe UI Variable Text", "Segoe UI", system-ui`, 600, 13 / 18 px; the second line
  12 / 16 px. It is the typeface of the browser and of Windows. A font of our own would have to be loaded
  into every frame of every page. Digits have one width, so a percentage does not tremble.
- Icons are drawn on 18 px with 2 px lines and round ends, the weight of the words beside them.

## What it says

Sentence case, plain words, no exclamation marks, no "successfully", no "oops". A failure
says what happened and then what a click does. Texts: `extension/_locales`, keys `button*`.

| State | Icon | Words | A click | Stays while the pointer is away |
| --- | --- | --- | --- | --- |
| ready | arrow into a tray | Download | saves | no |
| preparing | turning ring | Preparing | nothing | yes |
| downloading | ring that fills, or turns | 42%, or Saving | nothing | yes |
| paused, or the browser asks | pause | Paused, and the question | nothing | yes |
| recording a live stream | red dot | Stop and save | ends it and saves | yes |
| saved | check | Saved (and Without sound, or Only in 360p, when that is so) | saves it again | 4 s |
| failed | exclamation mark | the reason, and Try again | tries again | 12 s |
| failed, but it could be recorded | exclamation mark | the reason, and Reload the page and record it, about 3 min; if so, on a third line in amber: What you typed on this page will be lost | does that | 12 s |
| waiting for the page to play it | red dot | Waiting for the video, and Press play to record it, or Recording starts after the advert | nothing | yes |
| being recorded | ring that fills | Recording 42%, Keep this page open, or click to stop | gives it up | yes |
| clicked when the extension had just gone | round arrow | The extension was stopped, Reload the page, then try again | reloads the page | 12 s |

- 100 % is only ever said by "Saved".
- "Saving" and "Saved", as in the toolbar popup. "Downloading" and "Downloaded" would say the same, and make the button wider
  than its first word.
- A state belongs to the video that was clicked, not to the `<video>` element: feeds put
  other posts into the same one. When in doubt the button is an ordinary one again.
- The posts of a feed are often of one length, so a length alone proves nothing. "Saved" on a post that
  nobody saved is the worst thing the button could say: people believe it and scroll on.
- A click that ends something says so first ("or click to stop"), and one that loads the page again says that,
  how long it takes, and what is lost by it. These words are never cut down to an icon.
- When the button begins to say something else, a click in the next 400 ms does nothing: it was on its way
  before anybody could have read that. After "Saved" that lasts a second: one more click by habit does
  not save the video twice.
- The place where the button was clicked stays its own for 2 s, also when a message has become a short word
  again and the button no longer reaches there. The second click by habit never pauses the video or follows a link.
- A failure older than a minute is no news. The button offers the download again.
- When the extension is updated, switched off or removed, its button leaves every open page at once. A click
  in that moment is handed over to the new one; when none comes within 3 s, the button says so.

## When and where

- Comes after the pointer has been on a video for 120 ms; crossing one shows nothing. Goes
  250 ms after it left, or after 3 s at rest, as players do with their controls. Stays under the pointer,
  and as long as the table above says, unless something is in front of the video.
- Not on: cameras and calls, videos smaller than 120 × 72 px, invisible ones, ones behind a dialog, and
  silent endless clips across the whole page with the page's words on them. In any other doubt it shows.
- A `<video>` that is transparent itself counts when the same player shows its picture in another way:
  upscalers and 360° viewers paint it into a canvas. A hidden next clip or preview does not.
- Moves below or to the left of anything clickable, by just enough, and stays there: a place
  that is still free is never given up for a better one while the button is up. It looks again after every
  click on the page and when the pointer gets to it: a menu may have opened there. Then it does not move under the pointer.
- A click within 250 ms after it came up under a pointer that did not move goes to the page. (Two quick taps are a
  "like" on many sites.)
- The browser's own ⋮ menu on a small player opens over that corner, and no script hears of it. But the browser
  says when something is painted over the button: then it stays away until the pointer has left the video.
- Edge draws a bar of its own (picture in picture, Enhance) over a video that is pointed at. It is a window of the browser, in front
  of everything on the page. Measured in Edge 159: in the middle, 20 to 60 px below the top edge, 76 px wide, 40 px on a video of 300 px
  or less. The button lies beside it on any video from 320 px, and is only the icon below that. A message does not fit beside
  it on videos under about 640 px, and goes below it.
- One button on the whole page, frames included.
- Not where the person has switched it off in the toolbar popup, for one site or for all: gone at once from every open page, and every
  click there is the page's. An embedded player goes with the page it is in. A save that is on its way goes on.

## Motion

Seen dozens of times a day, so there is little of it: it takes away jumps, and nothing else.
`cubic-bezier(0.23, 1, 0.32, 1)`, only `opacity` and `transform`.

| What | How | Why |
| --- | --- | --- |
| comes and goes | opacity, 140 ms, no movement | it would compete with the picture |
| pressed | scale 0.97, 140 ms | the click was felt, before anything else can answer |
| one icon for the next | opacity, scale 0.85 to 1, 160 ms | two shapes would jump |
| progress not known | one turn in 800 ms, linear | something is happening |
| brought by the keyboard | none | never animate what a key does |

With reduced motion nothing moves or scales; the ring breathes instead of turning.

## Everybody

- **Keyboard**: Tab to a player (or to the post around it) brings the button, the next Tab goes to
  it, one more goes on. Enter and Space press it. Its focus ring is paper on ink, 2 px, seen on any picture.
  A player keeps the focus for as long as the video plays, so here too the button fades: 3 s after the last key,
  9 s when it has the focus itself. Tab still finds it, and the next key only brings it back.
- **Screen readers**: a real `<button>`, whose name says all that the picture says, also when only the icon
  shows. Changes of state are announced politely, percentages are not.
- **Reduced transparency**: no shine-through. **More contrast**: black, white, a 2 px edge.
  **Windows contrast themes**: the system's own colours and a real border.

## How it is built, as far as it matters for the looks

- One element in the browser's top layer, so no page's `z-index` is above it, with everything in a
  closed shadow root. `:host` rules with `!important` win over whatever a page says about `div` or `[popover]`.
- Tied to the video with CSS anchor positioning: the browser moves the two together, in the same frame, also
  while the page is busy.
- `pointer-events: none`. Clicks are taken by their position, before the page gets them. So hover
  previews go on under the button, the player keeps its focus, and full screen works. The price: the cursor
  over the button is the page's.
- No fonts, no images, no framework.
- In every frame of every page there is only a door (`src/button/door.js`, 2 KB): it has the first place on the window,
  so that a click on the button can be kept from the page, and looks out for a video. All the rest comes in with the
  first one that loads.

## The toolbar popup

For the moments when the button is not enough. The same ink, paper and sky, corners of 11 px for cards and 8 px for controls, the
same typeface; paper with ink buttons in light, ink with sky buttons in dark. In this order: the videos of the page, what is on its way,
what went wrong, the switches.

- **Two switches**, for this site and for all. They say where the button shows, so on means shown. (`extension/off.js`)
- **Copy details** only after a failed save (on its own site for a week, on another one for an hour, the latest) or when no video was
  found. What is copied can be read there first. Nothing is ever sent. (`extension/report.js`)
