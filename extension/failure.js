// Why an attempt gave no file.

/**
 * `reason` decides what comes next, and is what the button goes by:
 *   offline, network (broken off, too slow, HTTP 5xx), refused (HTTP 401, 403…),
 *   gone (404, 410), notVideo, protected (DRM), wrong (another video's length),
 *   silent (no sound, though it should have some), disk, diskFull,
 *   blocked (the browser or Windows stopped the file), notFound, other
 * `text`: what the offscreen document says about it, for the person.
 */
export class Failure extends Error {
  constructor(reason, detail = "", text = null) {
    super(detail ? `${reason}: ${detail}` : reason);
    Object.assign(this, { reason, text });
  }
}

/** The person stopped it, here or in the browser's own list. Not a failure. */
export class Cancelled extends Error {}
