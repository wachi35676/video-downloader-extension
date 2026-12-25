// The page of measure.mjs: posts drawn in all the ways that make React's two
// copies differ. Each post's box says which post it shows (data-shows), and
// look() compares that with what react.js reads for the player inside.

import React from "react";
import { createPortal } from "react-dom";
import { fromReact } from "../../src/page/react.js";

const h = React.createElement;
const Box = ({ post, name, children }) => h("div", { "data-shows": post.id, "data-case": name }, children);
const Row = ({ post, name, children = h("video") }) => h("section", null, h(Box, { post, name }, children));
const Memo = React.memo(Row);

// The same child every time: nothing in it to redraw, so both copies share it.
const KEPT = h("p", null, h("video"));

// Redraws without its parents.
let drawAlone;
function Alone() {
  const [id, set] = React.useState("1");
  drawAlone = set;
  return h(Row, { post: { id }, name: "alone" });
}

// Not ready the first time it sees a post: Suspense shows the fallback, and keeps the old post hidden.
const ready = new Map();
function Slow({ id }) {
  if (!ready.has(id)) ready.set(id, new Promise((r) => setTimeout(r, 15)).then(() => ready.set(id, true)));
  if (ready.get(id) !== true) throw ready.get(id);
  return h(Row, { post: { id }, name: "slow" });
}

// Drawn in slices (React 18 and later): the next post is in one copy long before it is on the page.
let drawSliced;
let slices = 0;
const Work = () => {
  slices++;
  for (const end = performance.now() + 2; performance.now() < end; );
  return null;
};
function Sliced() {
  const [id, set] = React.useState("1");
  drawSliced = set;
  return h("div", null, h(Row, { post: { id }, name: "sliced" }), Array.from({ length: 25 }, (_, i) => h(Work, { key: i, id })));
}

let draw;
const elsewhere = () => document.querySelector("aside");
export function App() {
  const [n, set] = React.useState(1);
  const [here, setHere] = React.useState(false); // a server draws neither portals nor (React 17) Suspense
  React.useEffect(() => setHere(true), []);
  draw = set;
  const post = { id: `${n}` };
  return h(
    "main",
    null,
    h(Row, { post, name: "plain" }),
    h(Memo, { post, name: "memo" }),
    h(Memo, { post: React.useMemo(() => ({ id: `${n - (n % 3)}` }), [n - (n % 3)]), name: "memo, every third draw" }),
    h(Box, { post, name: "shared" }, KEPT),
    h(Row, { post, name: "new elements", key: n }),
    h(Alone),
    h(Sliced),
    ["left", "right"].map((side) => h(Box, { post: { id: `${n} ${side}` }, name: "moved by hand", key: side }, h("i"))),
    h("ul", null, Array.from({ length: 40 }, (_, i) => (i + n) % 40).map((i) => h("li", { key: i }, h(Row, { post: { id: `${n}/${i}` }, name: "reordered list" })))),
    here && h(React.Suspense, { fallback: h("b") }, h(Slow, { id: post.id })),
    here && createPortal(h(Row, { post, name: "portal" }), elsewhere()),
  );
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (element) => fromReact(element, (props) => props.post?.id ?? null);

export async function measure() {
  const cases = {};
  const wrong = [];
  const check = (name, when, shows, element) => {
    const got = read(element);
    cases[name] = (cases[name] ?? 0) + 1;
    if (got !== shows) wrong.push(`${name}, ${when}: ${shows === null ? "is gone" : `shows ${shows}`}, read ${got}`);
  };
  const look = (when) => {
    for (const box of document.querySelectorAll("[data-shows]")) for (const video of box.querySelectorAll("video")) check(box.dataset.case, when, box.dataset.shows, video);
  };

  // React 18 takes its time: until the element has left the page, look() counts it among the others.
  const checkGone = (when, element) => element.isConnected || check("taken away", when, null, element);

  const player = document.createElement("video"); // the site's own, not React's
  for (let n = 1; n <= 9; n++) {
    const before = document.querySelector('[data-case="new elements"] video');
    if (n > 1) draw(n);
    look(`draw ${n}, same moment`);
    await wait(8);
    look(`draw ${n}, 8 ms later`);
    checkGone(`draw ${n}, 8 ms later`, before);

    document.querySelectorAll('[data-case="moved by hand"] i')[n % 2].append(player);
    look(`draw ${n}, player moved`);
    await wait(60);
    look(`draw ${n}, 60 ms later`);
    checkGone(`draw ${n}, 60 ms later`, before);
    player.remove();
    checkGone(`draw ${n}, player out of the page`, player);

    for (let k = 1; k <= n % 3; k++) {
      drawAlone(`${n}.${k}`);
      await wait(8);
      look(`draw ${n}.${k}`);
    }
    if (!React.startTransition) continue;
    slices = 0;
    React.startTransition(() => drawSliced(`${n + 1}`));
    for (let i = 0; i < 200 && slices < 25; i++) {
      await wait(0);
      if (slices > 0 && slices < 25) check("in the middle of a draw", `draw ${n}, ${slices} of 25`, document.querySelector('[data-case="sliced"]').dataset.shows, document.querySelector('[data-case="sliced"] video'));
    }
    await wait(20);
    look(`draw ${n}, slices done`);
  }
  const keys = Object.keys(document.querySelector("[data-shows]")).filter((key) => key.startsWith("__react"));
  return { version: React.version, keys: keys.length, cases, wrong };
}
