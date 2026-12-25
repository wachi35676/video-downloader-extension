// X keeps the data its pages are drawn from in one place (a Relay store), as
// small records that point at each other. It has what the replies had, also
// when the extension came to a page that was already open.

import { fromReact } from "../react.js";
import { keyOf } from "./addresses.js";

const DEPTH = 5; // from a post to its author's name, or to the text of a card

/** The store of the page this element is in, or null. */
export function storeAround(element) {
  return fromReact(
    element,
    (props) => {
      const environment = props.environment ?? props.value?.environment;
      return typeof environment?.getStore === "function" ? environment.getStore().getSource() : null;
    },
    Infinity // it is at the very top
  );
}

/** A record with those it points at put back in their places, as in the reply it came from. */
function whole(store, record, depth = DEPTH) {
  const at = (id) => (depth > 0 ? whole(store, store.get(id), depth - 1) : null);
  const out = {};
  for (const [name, value] of Object.entries(record ?? {})) {
    // Relay's own notes. Some hold the query of the whole page, which written out is a million objects.
    if (name.startsWith("__")) continue;
    // A field that was asked for with arguments has them in its name: "text(short:true)".
    const field = name.split("(")[0];
    if (value?.__ref) out[field] = at(value.__ref);
    else if (value?.__refs) out[field] = value.__refs.map(at);
    else if (typeof value !== "object" || Array.isArray(value)) out[field] = value;
  }
  return out;
}

/** What the store has about one video and one post, for library.add(). */
export function fromStore(store, key, post) {
  // Only what stands in a video's own list counts. A record with a fitting `url`
  // can also be a link that somebody has written.
  const isAbout = (ids) => ids?.some((id) => keyOf(store.get(id)?.url) === key);
  const found = [];
  for (const id of store.getRecordIDs()) {
    const record = store.get(id);
    if (!record) continue;
    const isPost = post && record.rest_id === post && (record.details || record.legacy);
    if (isPost || record.key === "unified_card" || isAbout(record.variants?.__refs)) found.push(whole(store, record));
  }
  return found;
}

/**
 * Who is signed in still gets X's app of before, which keeps its posts in a
 * Redux store: flat, with the number of the author in place of the author.
 * Every post in it, for library.add(); empty when this page has no such store.
 */
export function postsFromState(element) {
  const entities = fromReact(
    element,
    (props) => {
      const store = props.store ?? props.value?.store;
      return typeof store?.getState === "function" ? store.getState()?.entities : null;
    },
    Infinity
  );
  const users = entities?.users?.entities;
  return Object.values(entities?.tweets?.entities ?? {}).map((post) => post && { ...post, user: users?.[post.user] ?? post.user });
}
