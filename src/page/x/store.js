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
function whole(store, value, depth = DEPTH) {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => whole(store, v, depth));
  const at = (id) => (depth > 0 ? whole(store, store.get(id), depth - 1) : null);
  if (value.__ref) return at(value.__ref);
  if (value.__refs) return value.__refs.map(at);
  // A field that was asked for with arguments has them in its name: "text(short:true)".
  return Object.fromEntries(Object.entries(value).map(([name, v]) => [name.split("(")[0], whole(store, v, depth)]));
}

/** What the store has about one video and one post, for library.add(). */
export function fromStore(store, key, post) {
  const variants = [];
  const found = [{ variants }];
  for (const id of store.getRecordIDs()) {
    const record = store.get(id);
    if (!record) continue;
    if (typeof record.url === "string" && keyOf(record.url) === key) variants.push(record);
    else if (typeof record.string_value === "string" && record.string_value.includes(key)) found.push(record.string_value); // a card
    else if (post && record.rest_id === post && (record.details || record.legacy)) found.push(whole(store, record));
  }
  return found;
}
