// Where the button goes: arithmetic on boxes and nothing else, so that it can
// be tested without a browser (test/unit/button-place.test.mjs).
//
// A box is { left, top, right, bottom } in CSS pixels of the window.
// A spot is { right, top }: how far the button's top right corner is from the
// area's. It keeps its meaning when the video moves.

export const wide = (b) => b.right - b.left;
export const high = (b) => b.bottom - b.top;

export const holds = (b, x, y, by = 0) => x >= b.left - by && x <= b.right + by && y >= b.top - by && y <= b.bottom + by;

/** Is `a` within `b`, give or take `by` pixels? */
export const within = (a, b, by = 0) => a.left >= b.left - by && a.top >= b.top - by && a.right <= b.right + by && a.bottom <= b.bottom + by;

/** What two boxes have in common; empty (or inside out) when they do not touch. */
export const overlap = (a, b) => ({
  left: Math.max(a.left, b.left),
  top: Math.max(a.top, b.top),
  right: Math.min(a.right, b.right),
  bottom: Math.min(a.bottom, b.bottom),
});

export const shifted = (b, x, y) => ({ left: b.left + x, top: b.top + y, right: b.right + x, bottom: b.bottom + y });

export const around = (a, b) =>
  a && b
    ? { left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) }
    : (a ?? b);

/**
 * The part of a <video>'s box that shows the picture; the rest is black bars.
 *
 * @param box the element's box
 * @param of  width and height of the picture itself, the computed object-fit
 *            and object-position, and `scale`: screen pixels per CSS pixel
 */
export function picture(box, { width, height, fit = "contain", position = "50% 50%", scale = 1 }) {
  if (!width || !height || fit === "fill" || fit === "cover") return box;
  let size = Math.min(wide(box) / width, high(box) / height);
  if (fit === "none" || (fit === "scale-down" && size > scale)) size = scale;
  const [x, y = "50%"] = position.split(" ");
  const start = (room, at) => (at.endsWith("%") ? (room * parseFloat(at)) / 100 : (parseFloat(at) || 0) * scale);
  const left = box.left + start(wide(box) - width * size, x);
  const top = box.top + start(high(box) - height * size, y);
  return overlap(box, { left, top, right: left + width * size, bottom: top + height * size });
}

/**
 * The distance to keep from the edges of a corner rounded by `radius`, so that
 * the button (its own corners rounded by `own`) stays clear of the curve.
 */
export const inset = (margin, radius, own = 0) => Math.max(margin, 0.3 * (radius - own) + 0.7 * margin);

export const boxAt = (area, spot, size) => {
  const right = area.right - spot.right;
  const top = area.top + spot.top;
  return { left: right - size.width, top, right, bottom: top + size.height };
};

/**
 * The free spot nearest to the area's top right corner. Whatever is in the way
 * is passed below or on its left, whichever is the shorter trip.
 *
 * @param {(box) => box | null} inTheWay the box of what a button there would
 *   cover, null when it covers nothing that matters
 * @param {spot} [known] a spot that was free before: taken without looking
 *   further when it still is, so the button does not hop about
 * @param {number} [depth] how far down it may go, as a part of the height: it
 *   is a button at the top
 * @returns {spot | null} null when there is no room
 */
export function findSpot({ area, size, margin, gap = 8, inTheWay, known = null, depth = 0.6, tries = 12 }) {
  const lowest = Math.min(high(area), Math.max(high(area) * depth, size.height + 2 * margin));
  const fits = (s) => s.right + size.width <= wide(area) - Math.min(margin, 6) && s.top + size.height <= lowest;
  const free = (s) => !inTheWay(boxAt(area, s, size));
  if (known && Math.min(known.right, known.top) > margin - 1 && fits(known) && free(known)) return known;

  const queue = [{ right: margin, top: margin }];
  const seen = new Set();
  // Going down keeps it at the edge, where it is looked for; so it is preferred.
  const trip = (s) => s.top - margin + (s.right - margin) * 1.4;
  while (queue.length && tries-- > 0) {
    queue.sort((a, b) => trip(a) - trip(b));
    const spot = queue.shift();
    const key = `${Math.round(spot.right)},${Math.round(spot.top)}`;
    if (seen.has(key) || !fits(spot)) continue;
    seen.add(key);
    const hit = inTheWay(boxAt(area, spot, size));
    if (!hit) return spot;
    queue.push({ right: spot.right, top: Math.max(spot.top + 1, hit.bottom - area.top + gap) });
    queue.push({ right: Math.max(spot.right + 1, area.right - hit.left + gap), top: spot.top });
  }
  return null;
}
