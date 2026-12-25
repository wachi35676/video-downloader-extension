import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { fiberOf, fromReact, propsOf } from "../../src/page/react.js";

// A stand-in for React's tree. `chain` makes one branch, outermost first, and
// links the fibers both ways the way React does.
const chain = (...fibers) => {
  fibers.forEach((fiber, i) => Object.assign(fiber, { return: fibers[i - 1] ?? null, child: fibers[i + 1] ?? null, sibling: null, alternate: null }));
  return fibers;
};
const twins = (a, b) => a.forEach((fiber, i) => Object.assign(fiber, { alternate: b[i] }) && Object.assign(b[i], { alternate: fiber }));
const element = (parentElement = null) => ({ parentElement, parentNode: parentElement });
const postOf = (el) => fromReact(el, (props) => props.post ?? null);

let elements;
beforeEach(() => {
  elements = [];
  globalThis.document = { querySelectorAll: () => elements };
});
afterEach(() => delete globalThis.document);

/** A <video> inside <Post>, drawn twice: first for "one", then, in the same element, for "two". */
function reused({ keys = true } = {}) {
  const container = element();
  const video = element(container);
  elements = [container, video];
  const root = {};
  const draw = (post) => chain({ stateNode: root, memoizedProps: null }, { stateNode: null, memoizedProps: { post } }, { stateNode: video, memoizedProps: { width: post.length } });
  const [first, second] = [draw("one"), draw("two")];
  twins(first, second);
  container.__reactContainer$x = first[0];
  if (keys) video.__reactFiber$x = first[2]; // set when the element was made, never again
  return { root, video, first, second };
}

test("reads the copy that is on the page, whichever copy the element's key leads to", () => {
  const { root, video, first, second } = reused();
  root.current = first[0];
  assert.equal(postOf(video), "one");
  root.current = second[0];
  assert.equal(postOf(video), "two");
  assert.equal(fiberOf(video), second[2]);
  assert.equal(propsOf(video).width, 3);
});

test("a part both copies share leads to the parents on the page", () => {
  const { root, video, first, second } = reused();
  // <video> had nothing to redraw: the second copy goes on using the first one's fiber
  second[1].child = first[2];
  first[2].alternate = null;
  root.current = second[0];
  assert.equal(first[2].return, first[1]);
  assert.equal(postOf(video), "two");
});

test("without keys on the elements, the element is found from the root", () => {
  const { root, video, second } = reused({ keys: false });
  root.current = second[0];
  assert.equal(postOf(video), "two");
  assert.equal(fiberOf(video), second[2]);
  assert.equal(propsOf(video).width, 3);
});

test("an element made without React belongs to the components around it", () => {
  const { root, video, second } = reused();
  root.current = second[0];
  const inner = element(video);
  assert.equal(postOf(inner), "two");
  assert.equal(fiberOf(inner), null);
  assert.equal(propsOf(inner), null);
});

test("nothing for an element that React has taken off the page, or a page without React", () => {
  const { root, video, second } = reused();
  root.current = second[0];
  second[1].child = null;
  assert.equal(postOf(video), null);
  elements = [element()];
  assert.equal(postOf(elements[0]), null);
  assert.equal(propsOf(elements[0]), null);
});

test("stops at the limit", () => {
  const { root, video, first } = reused();
  root.current = first[0];
  assert.equal(fromReact(video, (props) => props.post ?? null, 1), null);
  assert.equal(fromReact(video, (props) => props.post ?? null, 2), "one");
});
