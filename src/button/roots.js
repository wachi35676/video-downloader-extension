// Into the shadow roots of a page's components, closed ones too.

// Only these can have one; what the browser builds its own controls from is not our business.
const COMPONENT = /-|^(article|aside|blockquote|body|div|footer|h[1-6]|header|main|nav|p|section|span)$/;

export function insides(el) {
  if (!COMPONENT.test(el.localName)) return null;
  try {
    return chrome.dom.openOrClosedShadowRoot(el);
  } catch {
    return el.shadowRoot; // not an HTML element, or the extension was updated under the page
  }
}

/**
 * Everything under a point that takes part in clicks, front first, insides
 * before their hosts. `met` is told about the shadow roots on the way.
 */
export function stackAt(x, y, met = null, scope = document) {
  const stack = [];
  for (const el of scope.elementsFromPoint(x, y)) {
    if (el.getRootNode() !== scope) continue; // of the document around it, which has its own turn
    const root = insides(el);
    if (root) {
      met?.(root);
      stack.push(...stackAt(x, y, met, root));
    }
    stack.push(el);
  }
  return stack;
}
