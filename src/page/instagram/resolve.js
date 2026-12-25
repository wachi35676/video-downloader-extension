// Which video is this <video>, and where are its files?
//
// Everything is read when the button is clicked, from what the page holds at
// that moment. Nothing is hooked or recorded before, so there is nothing for
// the page to notice, and it works just as well when the extension arrives
// long after the page.
//
// 1. The player's own data on this very element: the video's id and addresses.
// 2. If the site no longer says so there: the file the element plays, or the
//    post that the links around it name. The length has to agree.
// The id then leads to the post, which has the name, the caption, whether there
// is sound, and the addresses once more.

import { inJson, inRedux, inRelay, inScripts } from "./find.js";
import { lookAround } from "./player.js";
import { codeOf, filesOf, idOf, partsOf, readPost } from "./post.js";
import { toSource } from "./source.js";

const site = () => (/(^|\.)threads\.(com|net)$/.test(location.hostname) ? "threads" : "instagram");

/** What `read` gives. One store the site has changed must not hide the others. */
function attempt(read) {
  try {
    return read();
  } catch (e) {
    console.debug(`[video button] instagram: ${e}`);
    return [];
  }
}

/** The posts `test` wants, from the closest place to the farthest. `word`: see inScripts. */
function* posts(near, word, test) {
  yield* attempt(() => inJson(near.posts, test));
  for (const environment of near.relay) yield* attempt(() => inRelay(environment.getStore().getSource(), test));
  for (const store of near.redux) yield* attempt(() => inRedux(store.getState(), test));
  yield* attempt(() => inScripts(word, test));
}

/** All that these say about video `id`. One place may know the caption, another the files. */
function describe(id, near) {
  const post = readPost({ id }, null);
  for (const { media, around } of posts(near, id, (m) => idOf(m) === id)) {
    const { files, ...rest } = readPost(media, around);
    for (const key of Object.keys(rest)) post[key] ??= rest[key];
    post.files.push(...files);
    if (post.name && post.caption && post.files.length) break;
  }
  return post;
}

const isWeb = (url) => /^https:/.test(url);
const pathOf = (url) => new URL(url).pathname;
/** Never when one of the two is not known. */
const agrees = (length, video) => Math.abs(length - video.duration) <= Math.max(1, length * 0.02);

/** Does the element play what its player was given? If not, it is just changing, or this reads the site wrongly. */
function inPlay(video, { files, manifest }) {
  if (isWeb(video.currentSrc)) return !files.length || files.some(({ url }) => pathOf(url) === pathOf(video.currentSrc));
  return !manifest?.duration || !Number.isFinite(video.duration) || agrees(manifest.duration, video);
}

function idFromFile(video, near) {
  if (!isWeb(video.currentSrc)) return null;
  const path = pathOf(video.currentSrc);
  const [hit] = posts(near, path.split("/").pop(), (m) => filesOf(m).some(({ url }) => pathOf(url) === path));
  return hit ? idOf(hit.media) : null;
}

/** What an address calls its post: by its code, or a story's item by its number. */
const postIn = (href) => new URL(href, location.href).pathname.match(/\/(?:p|reel|reels|tv|post|stories\/(?!highlights\/)[^/]+)\/([\w-]{5,})/)?.[1] ?? null;

/** The post that the page itself ties to this element: a link around it, the only post its article links to, or the address. */
function postAround(video) {
  const link = video.closest("a[href]");
  const around = video.closest("article")?.querySelectorAll("a[href]") ?? [];
  const linked = new Set([...around].map((a) => postIn(a.href)).filter(Boolean));
  if (link && postIn(link.href)) return postIn(link.href);
  if (linked.size) return linked.size === 1 ? [...linked][0] : null;
  const { top, bottom } = video.getBoundingClientRect();
  return top < innerHeight / 2 && bottom > innerHeight / 2 ? postIn(location.href) : null; // the address goes with the one in the middle
}

function idFromLink(video, near) {
  const name = postAround(video);
  if (!name) return null;
  const ids = new Set();
  for (const { media, around } of posts(near, name, (m) => codeOf(m) === name || idOf(m) === name)) {
    for (const part of partsOf(media) ?? [media]) {
      const { id, duration } = readPost(part, around);
      if (duration !== null && agrees(duration, video)) ids.add(id);
    }
  }
  return ids.size === 1 ? [...ids][0] : null;
}

const expired = ({ url }) => parseInt(new URL(url).searchParams.get("oe"), 16) * 1000 < Date.now();

/** What the site itself asks for when it opens a post. Only signed in: signed out it is refused. */
async function ask(id) {
  if (site() !== "instagram" || !/(^|; )ds_user_id=\d/.test(document.cookie)) return null;
  const app = [...document.querySelectorAll('script[type="application/json"]')].map((s) => s.textContent.match(/"X-IG-App-ID":"(\d+)"/)?.[1]).find(Boolean);
  const reply = await fetch(`/api/v1/media/${id}/info/`, { headers: { "X-IG-App-ID": app ?? "936619743392459" }, signal: AbortSignal.timeout(5000) });
  const [hit] = reply.ok ? inJson(await reply.json(), (m) => idOf(m) === id) : [];
  return hit ? readPost(hit.media, hit.around) : null;
}

/** @returns {Promise<object | null>} a Source, see docs/on-video-button.md */
export async function resolve(video, near = lookAround(video)) {
  const player = inPlay(video, near) ? near : { id: null, files: [], manifest: null, live: null };
  const id = player.id ?? idFromFile(video, near) ?? idFromLink(video, near);
  if (!id && !player.files.length && !player.manifest) return null;

  let post = id ? describe(id, near) : readPost({}, null);
  let files = [...player.files, ...post.files];
  let manifest = player.manifest ?? post.manifest;
  // No address found, or only old ones: they last a day or two, and a tab can be open for longer.
  if (id && !player.live && [...files, ...(manifest?.video ?? [])].every(expired)) {
    const fresh = await ask(id).catch(() => null);
    if (fresh) {
      ({ files, manifest } = fresh);
      post = { ...post, hasSound: fresh.hasSound, name: post.name ?? fresh.name, caption: post.caption ?? fresh.caption };
    }
  }
  return toSource({ site: site(), id, files, manifest, live: player.live, post, video });
}
