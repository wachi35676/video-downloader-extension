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
    poster: video.poster || null,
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
    ended: 0,
  };
  saves.push(save);
  if (saves.length > 200) saves.shift();
  return save;
}

/** Is this what the save is of? */
function covers(save, video, mark) {
  if (save.marks.some((m) => same(m, mark))) return true;
  // Clicked during an advert: the video itself starts later in the same place.
  return near(save.length, mark.duration, 1) && save.marks[0].page === mark.page && save.video.deref() === video;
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
  save.source = source?.id ?? null;
  save.length = source?.duration ?? null;
  const twin = save.source && saves.find((other) => other !== save && other.source === save.source && running(other));
  if (!twin) return save;
  twin.marks.push(...save.marks);
  twin.video = save.video;
  forget(save);
  return null;
}
