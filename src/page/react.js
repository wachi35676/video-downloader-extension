// Sites built with React keep the data of what they drew next to the elements.
// These read it; nothing is changed.
//
// React holds two copies of its tree: the one on the page, and the one from
// before the latest change (`alternate`). An element's own key goes on pointing
// at the copy it was made in, so after every other change it leads to the
// previous one: a player reused for the next post would still name the post
// before it. Only the root knows which copy is on the page, so the way up from
// an element is always checked against the way down from the root.
//
// Some React builds put no key on the elements at all (Meta's sites have been
// trying this since 2026: `enableInternalInstanceMap`). The root's container
// keeps its key, and the element is then looked for from there.

const own = (element, ...prefixes) => {
  for (const key of Object.keys(element)) if (prefixes.some((p) => key.startsWith(p))) return element[key];
  return null;
};

const keyOf = (element) => own(element, "__reactFiber$", "__reactInternalInstance$");

/** The roots of the page's React trees, the one around `element` first. */
function rootsAround(element) {
  const roots = new Set();
  const add = (node) => {
    const container = own(node, "__reactContainer$") ?? node._reactRootContainer?._internalRoot?.current;
    if (container?.stateNode?.current) roots.add(container.stateNode);
  };
  for (let node = element; node; node = node.parentNode ?? node.host) add(node);
  for (const node of document.querySelectorAll("*")) add(node); // drawn from elsewhere (a dialog, a portal)
  return roots;
}

/** Without keys: the fiber of `element`, or of the closest element around it that has one. */
function search(element) {
  const wanted = new Map();
  for (let node = element; node; node = node.parentElement) wanted.set(node, wanted.size);
  let found = null;
  let distance = Infinity;
  for (const root of rootsAround(element)) {
    const stack = [root.current];
    while (stack.length) {
      const fiber = stack.pop();
      const d = wanted.get(fiber.stateNode);
      if (d < distance) [found, distance] = [fiber, d];
      if (distance === 0) return found;
      if (fiber.sibling) stack.push(fiber.sibling);
      if (fiber.child) stack.push(fiber.child);
    }
  }
  return found;
}

/**
 * `fiber` and everything above it, innermost first, in the copy that is on the
 * page. Empty when it is no longer there.
 */
function onPage(fiber) {
  const up = [];
  for (let f = fiber; f; f = f.return) up.push(f);
  const path = [up.pop()?.stateNode?.current];
  if (!path[0]) return [];
  while (up.length) {
    const wanted = up.pop();
    let child = path.at(-1).child;
    while (child && child !== wanted && child !== wanted.alternate) child = child.sibling;
    if (!child) return [];
    path.push(child);
  }
  return path.reverse();
}

export const fiberOf = (element) => {
  const [fiber] = onPage(keyOf(element) ?? search(element));
  return fiber?.stateNode === element ? fiber : null;
};
export const propsOf = (element) => own(element, "__reactProps$") ?? fiberOf(element)?.memoizedProps ?? null;

/**
 * Walks up from `element` through the React components that drew it and returns
 * the first non-null `pick(props, fiber)`.
 */
export function fromReact(element, pick, limit = 80) {
  let fiber = null;
  for (let node = element; node && !fiber; node = node.parentElement) fiber = keyOf(node);
  for (const f of onPage(fiber ?? search(element)).slice(0, limit)) {
    const props = f.memoizedProps;
    if (!props || typeof props !== "object") continue;
    const found = pick(props, f);
    if (found != null) return found;
  }
  return null;
}
