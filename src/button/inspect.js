// What an element can say about its own video, without help from the site.

const clean = (text) => text?.replace(/\s+/g, " ").trim().slice(0, 150) || null;

/** @returns {VideoInfo} see docs/on-video-button.md */
export function inspect(video) {
  const sources = [...video.querySelectorAll("source[src]")];
  const r = video.getBoundingClientRect();
  return {
    // A MediaSource given as srcObject (Facebook) leaves no address at all.
    src: video.currentSrc || video.src || sources[0]?.src || (video.srcObject ? "blob:srcObject" : ""),
    sources: sources.map((s) => ({ url: s.src, type: s.type })),
    poster: video.poster || null,
    title: clean(video.title) || clean(video.getAttribute("aria-label")) || null,
    pageTitle: clean(document.title),
    duration: Number.isFinite(video.duration) ? video.duration : null,
    live: video.duration === Infinity,
    width: video.videoWidth,
    height: video.videoHeight,
    rect: { x: r.left, y: r.top, w: r.width, h: r.height },
    index: [...document.querySelectorAll("video")].indexOf(video),
    count: document.querySelectorAll("video").length,
    frameUrl: location.href,
  };
}
