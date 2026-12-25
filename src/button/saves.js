// Which video was clicked, and how its save is going.
//
// A save belongs to what was playing, not to the <video> element: feeds put
// the next post into the same element, or draw the same post again in a new
// one. So each save keeps a mark of the content, and an element shows a save's
// state only while it plays that content. When in doubt it is another video:
// "Downloaded" on something that was not is worse than no mark at all.

/** What tells the content of a <video> apart from another's. */
export function markOf(video) {
  // currentSrc keeps the last address after the player was emptied.
  const address = video.hasAttribute("src") ? video.src : video.networkState ? video.currentSrc : "";
  return {
    stream: video.srcObject || address || null,
    poster: /^(data|about):/.test(video.poster) ? null : video.poster || null, // a placeholder is no mark
    duration: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null,
    page: video.ownerDocument.URL,
  };
}

const near = (a, b, by) => a != null && b != null && Math.abs(a - b) <= by;

/** Do two marks stand for the same content? */
export function same(a, b) {
  // One stream is one video, except where a player goes on to the next page's
  // video without starting a new one.
  if (a.stream && a.stream === b.stream) return a.page === b.page || a.duration == null || near(a.duration, b.duration, 1);
  // A new stream of the same post: scrolled away and back, another quality.
  // Its length alone would not do: thousands of clips last exactly 15 seconds.
  return !!a.poster && a.poster === b.poster && near(a.duration, b.duration, 0.1);
}

const saves = []; // oldest first

const newId = () => Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(36)).join("");

/** @param id of a save that was started before the page was loaded again */
export function addSave(video, id = newId()) {
  const mark = markOf(video);
  for (const old of [...saves]) if (old.state === "failed" && covers(old, video, mark)) forget(old); // this is the next try
  const save = {
    id,
    video: new WeakRef(video), // where it was clicked
    marks: [mark],
    source: null, // the site's own id for this video, once its script has answered
    length: null, // … and how long it says the video is
    // What the worker last said, see docs/on-video-button.md.
    state: "preparing",
    progress: null,
    reason: null,
    text: null,
    heard: performance.now(), // … and when that was
    known: false, // has the worker said that it has it?
    ended: 0,
  };
  saves.push(save);
  if (saves.length > 200) saves.shift();
  // Embedded players often load nothing before they are started. What such a
  // one loads first is what was clicked; from then on the stream tells.
  if (!mark.stream) video.addEventListener("loadstart", () => isUntouched(mark, markOf(video)) && (mark.stream = markOf(video).stream), { once: true });
  return save;
}

/** Has a player that was empty at the click been given to another video since? */
const isUntouched = (clicked, now) => clicked.page === now.page && clicked.poster === now.poster;

/** Is this what the save is of? */
function covers(save, video, mark) {
  const own = save.marks.find((m) => same(m, mark));
  if (own?.page === mark.page) own.duration ??= mark.duration; // clicked before it was known
  if (own) return true;
  if (save.video.deref() !== video) return false;
  if (save.marks.some((m) => !m.stream && isUntouched(m, mark))) return true;
  // Adverts play in the same element: the video itself starts after the click, or
  // goes on later. Its length alone would not do, because the posts of a feed take
  // turns in one element, too, and many are of one length. So something else must
  // have been playing at the click, or the page's address must name the video.
  const [clicked] = save.marks;
  const id = save.source?.split(":")[1];
  const wasAdvert = clicked.duration != null && !near(clicked.duration, save.length, 1);
  const isItsPage = !!id && mark.page.split(/[^\w-]+/).includes(id);
  return (wasAdvert || isItsPage) && near(save.length, mark.duration, 1) && clicked.page === mark.page;
}

/** The latest save of what this element plays now, if any. */
export function saveOf(video) {
  if (!saves.length) return null;
  const mark = markOf(video);
  return saves.findLast((save) => covers(save, video, mark)) ?? null;
}

export const running = (save) => /^(preparing|downloading|recording)$/.test(save?.state);
export const saveById = (id) => saves.find((save) => save.id === id);
export const latestSaves = () => [...saves].reverse();

export function forget(save) {
  const at = saves.indexOf(save);
  if (at >= 0) saves.splice(at, 1);
}

/**
 * The site has said which video this is. When that very video is already on
 * its way (the feed drew the post anew, so the button could not know), the new
 * save is dropped and its element shows the one that is running.
 * @returns the save to go on with, or null when there is nothing left to do
 */
export function named(save, source) {
  save.source = typeof source?.id === "string" ? source.id : null;
  save.length = Number(source?.duration) || null;
  const twin = save.source && saves.find((other) => other !== save && other.source === save.source && running(other));
  if (!twin) return save;
  twin.marks.push(...save.marks);
  twin.video = save.video;
  forget(save);
  return null;
}
