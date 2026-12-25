// The places where the page keeps its posts. Each gives the ones `test` wants
// as { media, around }: the raw post or video, and the carousel or story it is
// part of. Everything here is only read, and only after a click.

import { isPost, partsOf } from "./post.js";

/** In any JSON of the site's: a reply, the data inside the page, a prop. */
export function inJson(json, test) {
  const found = [];
  const seen = new Set();
  const stack = [[json, null]];
  while (stack.length && seen.size < 300_000) {
    const [value, around] = stack.pop();
    if (!value || typeof value !== "object" || seen.has(value)) continue;
    seen.add(value);
    if (isPost(value) && test(value)) found.push({ media: value, around });
    const inside = partsOf(value) ? value : around;
    for (const child of Object.values(value)) stack.push([child, inside]);
  }
  return found;
}

/** In a Relay store. There every object is a record of its own and only names the others. */
export function inRelay(source, test) {
  const follow = (link) => {
    if (link?.__ref) return source.get(link.__ref);
    if (link?.__refs) return link.__refs.map((id) => source.get(id)).filter(Boolean);
    return link;
  };
  const whole = (record) => ({
    ...record,
    user: follow(record.user),
    owner: follow(record.owner),
    caption: follow(record.caption),
    video_versions: follow(record.video_versions),
    carousel_media: follow(record.carousel_media)?.map(whole),
  });
  const records = source.getRecordIDs().map((id) => source.get(id)).filter(Boolean);
  const holds = (record, id) => [record.carousel_media, record.items].some((links) => links?.__refs?.includes(id));
  return records
    .filter((record) => record.code || record.video_versions || record.carousel_media)
    .map(whole)
    .filter((media) => isPost(media) && test(media))
    .map((media) => {
      const around = records.find((record) => holds(record, media.__id));
      return { media, around: around ? whole(around) : null };
    });
}

/** In the older Redux store, which keeps posts and people apart. */
export function inRedux(state, test) {
  const posts = [...(state.posts?.byId?.values?.() ?? [])].map((post) => ({
    ...post,
    owner: state.users?.users?.get?.(String(post.ownerId ?? post.owner?.id)) ?? post.owner,
  }));
  return inJson(posts, test);
}

/** In the data the server put into the page. `word` is something the text must contain, so that most of it need not be read. */
export function inScripts(word, test) {
  return [...document.querySelectorAll('script[type="application/json"]')].flatMap(({ textContent }) =>
    textContent.includes(word) ? inJson(JSON.parse(textContent), test) : []
  );
}
