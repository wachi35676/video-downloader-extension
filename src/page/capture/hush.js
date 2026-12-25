// Turns a player's sound off without its page noticing.
//
// While a video is recorded the playhead jumps, and nobody wants to hear that.
// But a page that is told "muted" shows it, and remembers it for every video to
// come. So for this one element it reads back what it set itself, and gets the
// sound back as it was.

const own = (name) => Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, name);
const later = window.setTimeout.bind(window);

/** @returns {() => void} undoes it */
export function hush(video) {
  const { get, set } = own("muted");
  let believed = get.call(video);
  let ours = 0; // events that are about to come and that the page did not cause
  const turn = (value) => {
    if (get.call(video) === value) return;
    ours++;
    set.call(video, value);
  };
  const hide = (e) => {
    if (e.target !== video || !e.isTrusted || !ours) return;
    ours--;
    e.stopImmediatePropagation();
  };
  addEventListener("volumechange", hide, true);
  Object.defineProperty(video, "muted", {
    configurable: true,
    enumerable: true,
    get: () => believed,
    set(value) {
      if (believed === !!value) return;
      believed = !!value;
      later(() => video.dispatchEvent(new Event("volumechange")), 0);
    },
  });
  turn(true);
  return () => {
    delete video.muted;
    turn(believed);
    later(() => removeEventListener("volumechange", hide, true), 1000);
  };
}
