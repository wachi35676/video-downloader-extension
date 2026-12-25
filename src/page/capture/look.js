// Can this <video> be captured, and how will its copy be recognised?
//
// Runs next to the person's player, on a click. It only reads.

import { pictureOf } from "./likeness.js";

/**
 * The cheap answer: null when the last resort could save this video, else why not:
 * "file" (it has an address of its own), "camera", "protected", "live" or "empty" (nothing loaded yet).
 */
export function whyNot(video) {
  if (video.mediaKeys) return "protected";
  if (video.srcObject instanceof MediaStream) return "camera";
  const address = video.currentSrc || video.src;
  if (!address.startsWith("blob:") && !video.srcObject) return address ? "file" : "empty";
  if (video.duration === Infinity) return "live";
  return video.duration > 0 ? null : "empty";
}

/** What the hidden copy needs to know; null when it would be of no use. */
export function lookAt(video) {
  if (whyNot(video)) return null;
  const { x, y, width, height } = video.getBoundingClientRect();
  return {
    duration: video.duration,
    time: video.currentTime,
    picture: pictureOf(video),
    box: { x, y, width, height },
    view: { width: innerWidth, height: innerHeight },
    scroll: { x: scrollX, y: scrollY },
    url: location.href,
    origin: location.origin,
    referrer: document.referrer,
    cookies: document.cookie,
  };
}
