// Sites built with React keep each element's data on the element itself. These
// read it; nothing is changed.

const own = (element, prefix) => {
  for (const key in element) if (key.startsWith(prefix)) return element[key];
  return null;
};

export const fiberOf = (element) => own(element, "__reactFiber$") ?? own(element, "__reactInternalInstance$");
export const propsOf = (element) => own(element, "__reactProps$");

/**
 * Walks up from `element` through the React components that drew it and returns
 * the first non-null `pick(props, fiber)`.
 */
export function fromReact(element, pick, limit = 80) {
  let node = element;
  while (node && !fiberOf(node)) node = node.parentElement;
  let fiber = node && fiberOf(node);
  for (let i = 0; fiber && i < limit; i++, fiber = fiber.return) {
    const props = fiber.memoizedProps;
    if (!props || typeof props !== "object") continue;
    const found = pick(props, fiber);
    if (found != null) return found;
  }
  return null;
}
