// Facebook: reels, watch, posts in the news feed and in groups, stories, and
// videos embedded on other sites.
//
// Which video is it? Every player of the site is the same React component, and
// gets the video's id and addresses as props. So the clicked element itself
// leads to them, whatever kind of page it is on and also when the extension
// was installed after the page was opened. Nothing is hooked and nothing is
// fetched for this; the name for the file comes from the site's own store.

import { fromEmbed, fromPlayer, fromStore, fromTexts, jsonIn, merge } from "../facebook/records.js";
import { sourceOf } from "../facebook/source.js";
import { fromReact } from "../react.js";
import { site } from "../site.js";

const DEPTH = 5000; // the store is given near the root, some 100 to 400 components up
const isId = (value) => typeof value === "string" && /^\d{5,}$/.test(value);

/** What the player that drew `video` was given. */
const playerOf = (video) => fromReact(video, (props) => (Array.isArray(props.implementations) && props.implementations.length ? fromPlayer(props) : null), DEPTH);

/** Only the id, should the player get its addresses in some other way one day. */
const idAround = (video) => fromReact(video, (p) => [p.coreVideoPlayerMetaData?.videoFBID, p.videoFBID, p.videoID, p.videoId, p.video?.id].find(isId) ?? null, DEPTH);

/**
 * The site's own store. A player that is to go on playing in the next view is
 * drawn from one place for the whole site and only shown inside the post
 * (GlobalVideoPorts). Should that place not know the store, then the part of
 * the page does that drew the elements around the player.
 */
function storeOf(video) {
  for (let node = video; node; ) {
    const drawn = new Set([node]);
    const look = (props, fiber) => {
      drawn.add(fiber.stateNode);
      return [props.value?.environment, props.environment].find((e) => typeof e?.getStore === "function") ?? null;
    };
    const environment = fromReact(node, look, DEPTH);
    if (environment) return environment.getStore().getSource();
    while (node && drawn.has(node)) node = node.parentElement;
  }
  return null;
}

const markOf = (video) => video.closest("[data-video-id]")?.dataset.videoId;

/** The video on another site (plugins/video.php) has no React; a script of the page ties it to its data. */
function embedOf(video) {
  for (const script of document.scripts) {
    const facts = video.id && script.text.includes('"videoData"') ? fromEmbed(script.text, video.id) : null;
    if (!facts) continue;
    const links = [...document.links];
    const title = links.find((a) => a.href.includes(facts.id) && a.textContent.trim())?.textContent;
    const owner = links.find((a) => a.title && /[?&]ref=embed_video/.test(a.href) && !a.href.includes(facts.id))?.title;
    return merge(facts, { title, owner });
  }
  return null;
}

const pageTexts = () => [...document.querySelectorAll('script[type="application/json"]')].map((script) => script.textContent);

/** The video's own page, for when this one has no address for it that still works. */
async function ownPage(id) {
  const reply = await fetch(`/watch/?v=${id}`, { headers: { accept: "text/html" } });
  return reply.ok ? jsonIn(await reply.text()) : [];
}

const pathOf = (url) => (/^https?:/.test(url) ? new URL(url).pathname : null);

/**
 * A second sign that the facts are about this very element: it plays one of
 * their files, or it is as long as they say. Exactly as long when there is any
 * doubt: it plays another file (perhaps the same one, signed anew), it is
 * marked with the id of another video, or only an id was found around it,
 * which may be that of the page's main video.
 */
function belongs(video, facts, seconds, ownPlayer) {
  const plays = pathOf(video.currentSrc);
  if (plays && [facts.hd, facts.sd].some((url) => pathOf(url) === plays)) return true;
  const real = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null; // unknown until it loads, endless when live
  const off = real && seconds ? Math.abs(real - seconds) : null;
  const mark = markOf(video);
  if (plays || !ownPlayer || (mark && facts.id && mark !== facts.id)) return off !== null && off < 0.2;
  return off === null || off <= Math.max(2, seconds * 0.03);
}

async function resolve(video) {
  const own = playerOf(video) ?? embedOf(video);
  let facts = own ?? { id: idAround(video) ?? markOf(video) };
  const add = (more) => {
    const { hd, sd, xml, streams, ...rest } = facts;
    facts = merge(sourceOf(facts) ? facts : rest, more); // addresses that no longer work make room for others
  };
  const { id } = facts;
  if (id) {
    const store = storeOf(video);
    if (store) add(fromStore(store, id));
    if (!sourceOf(facts) || !facts.owner || !(facts.title || facts.text)) add(fromTexts(pageTexts(), id));
    if (!sourceOf(facts)) add(fromTexts(await ownPage(id), id));
  }
  const source = sourceOf(facts);
  return source && belongs(video, facts, source.duration, !!own) ? source : null;
}

site({ name: "facebook", resolve });
