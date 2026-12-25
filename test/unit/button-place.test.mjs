// Where on a video the button goes: src/button/place.js
import assert from "node:assert/strict";
import { test } from "node:test";
import { boxAt, findSpot, inset, overlap, picture } from "../../src/button/place.js";

const box = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height });
const PILL = { width: 108, height: 34 };
const touching = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
// Things to keep clear of; answers like find.js does, with the box of all that is hit.
const things = (...boxes) => (at) => {
  const hit = boxes.filter((b) => touching(at, b));
  if (!hit.length) return null;
  return { left: Math.min(...hit.map((b) => b.left)), top: Math.min(...hit.map((b) => b.top)), right: Math.max(...hit.map((b) => b.right)), bottom: Math.max(...hit.map((b) => b.bottom)) };
};
const find = (area, inTheWay, more) => findSpot({ area, size: PILL, margin: 12, inTheWay, ...more });

test("the top right corner when nothing is there", () => {
  assert.deepEqual(find(box(0, 0, 640, 360), things()), { right: 12, top: 12 });
});

test("below a menu button in the corner, not on it (YouTube Shorts)", () => {
  const area = box(559, 64, 378, 673);
  const menu = box(873, 80, 48, 48);
  const spot = find(area, things(menu));
  assert.deepEqual(spot, { right: 12, top: 80 + 48 - 64 + 8 });
  assert.ok(!touching(boxAt(area, spot, PILL), menu));
});

test("below a row of buttons across the top (Watch later, Share)", () => {
  const area = box(0, 0, 560, 315);
  const row = [box(400, 0, 70, 58), box(478, 0, 70, 58)];
  const spot = find(area, things(...row));
  assert.deepEqual(spot, { right: 12, top: 66 });
});

test("left of a tall thing at the right edge (a carousel's next button)", () => {
  const area = box(0, 0, 640, 360);
  const spot = find(area, things(box(580, 0, 60, 360)));
  assert.deepEqual(spot, { right: 68, top: 12 });
});

test("a column of buttons is passed on its left when that is nearer", () => {
  const area = box(0, 0, 400, 700);
  const column = [box(350, 10, 40, 40), box(350, 60, 40, 40), box(350, 110, 40, 40), box(350, 160, 40, 40)];
  assert.deepEqual(find(area, things(...column)), { right: 58, top: 12 });
});

test("keeps a spot that is still free, also when the corner became free", () => {
  const area = box(0, 0, 640, 360);
  const known = { right: 12, top: 72 };
  assert.equal(find(area, things(), { known }), known);
});

test("leaves a spot that is no longer free", () => {
  const spot = find(box(0, 0, 640, 360), things(box(560, 60, 80, 40)), { known: { right: 12, top: 72 } });
  assert.deepEqual(spot, { right: 12, top: 12 });
});

test("stays in the upper part, and says so when there is no room", () => {
  const area = box(0, 0, 640, 360);
  const everywhere = things(box(0, 0, 640, 300));
  assert.equal(find(area, everywhere), null);
  assert.deepEqual(find(area, everywhere, { depth: 1 }), { right: 12, top: 308 });
});

test("no room in something smaller than the button", () => {
  assert.equal(find(box(0, 0, 100, 300), things()), null);
});

test("never ends up on top of anything, wherever things are", () => {
  // A small random generator with a fixed seed: the same cases every time.
  let seed = 7;
  const random = (n) => ((seed = (seed * 16807) % 2147483647) % n);
  for (let round = 0; round < 500; round++) {
    const area = box(random(300), random(300), 160 + random(1200), 90 + random(700));
    const all = Array.from({ length: random(7) }, () => box(area.left + random(area.right - area.left), area.top + random(200), 20 + random(120), 20 + random(60)));
    const spot = find(area, things(...all), { depth: 1, tries: 40 });
    if (!spot) continue;
    const at = boxAt(area, spot, PILL);
    assert.ok(!all.some((b) => touching(at, b)), `round ${round}`);
    assert.ok(at.left >= area.left && at.bottom <= area.bottom && at.top >= area.top && at.right <= area.right, `round ${round} outside`);
  }
});

test("the picture inside a wide player: black bars at the sides", () => {
  assert.deepEqual(picture(box(0, 0, 1280, 720), { width: 720, height: 1280 }), { left: 437.5, top: 0, right: 842.5, bottom: 720 });
});

test("the picture inside a tall player: black bars above and below", () => {
  assert.deepEqual(picture(box(0, 0, 400, 800), { width: 1280, height: 720 }), { left: 0, top: 287.5, right: 400, bottom: 512.5 });
});

test("a cropped or stretched picture fills its box", () => {
  const whole = box(10, 10, 300, 300);
  assert.equal(picture(whole, { width: 1280, height: 720, fit: "cover" }), whole);
  assert.equal(picture(whole, { width: 1280, height: 720, fit: "fill" }), whole);
});

test("the picture at the edge its page puts it", () => {
  assert.deepEqual(picture(box(0, 0, 400, 800), { width: 1280, height: 720, position: "50% 0%" }), { left: 0, top: 0, right: 400, bottom: 225 });
  assert.deepEqual(picture(box(0, 0, 1000, 500), { width: 500, height: 500, position: "20px 0px" }), { left: 20, top: 0, right: 520, bottom: 500 });
});

test("a small picture that is not blown up", () => {
  assert.deepEqual(picture(box(0, 0, 800, 600), { width: 400, height: 300, fit: "none" }), { left: 200, top: 150, right: 600, bottom: 450 });
  assert.deepEqual(picture(box(0, 0, 800, 600), { width: 400, height: 300, fit: "scale-down" }), { left: 200, top: 150, right: 600, bottom: 450 });
  // … one screen pixel per picture pixel, on a page scaled to half its size.
  assert.deepEqual(picture(box(0, 0, 400, 300), { width: 400, height: 300, fit: "none", scale: 0.5 }), { left: 100, top: 75, right: 300, bottom: 225 });
});

test("a video that has not loaded yet is all picture", () => {
  const whole = box(0, 0, 640, 360);
  assert.equal(picture(whole, { width: 0, height: 0 }), whole);
});

test("rounded corners: the usual margin until the curve would cut into the button", () => {
  assert.equal(inset(12, 0, 11), 12);
  assert.equal(inset(12, 16, 11), 12);
  // A round video, 300 across: the button's corner has to be inside the circle.
  const m = inset(12, 150, 11);
  assert.ok(Math.hypot(150 - m, 150 - m) < 150);
  assert.ok(m < 60);
});

test("what two boxes have in common", () => {
  assert.deepEqual(overlap(box(0, 0, 100, 100), box(50, 60, 100, 100)), { left: 50, top: 60, right: 100, bottom: 100 });
});
