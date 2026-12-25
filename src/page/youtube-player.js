// Which video is a YouTube player showing, and what is it called?
//
// The answer comes from the player element around the clicked <video>, never
// from "the page's player": a page holds several (the feed's, the small one,
// hover previews), and one <video> element shows many Shorts in turn. The
// page's address only confirms it, where it is about that player at all. On a
// swipe it changes a moment before or after the picture does.

// "/embed/videoseries?list=…" and "/embed/live_stream?channel=…" have the
// length of an id without being one.
const ID = /^(?!videoseries$|live_stream$)[\w-]{11}$/;

export const watchUrl = (id) => `https://www.youtube.com/watch?v=${id}`;

/** The nearest element around `video` that has YouTube's player functions. */
export function playerOf(video) {
  for (let el = video.parentElement; el; el = el.parentElement) if (typeof el.getVideoData === "function") return el;
  return null;
}

/** The video a YouTube address names, or null. */
export function idFromAddress(href) {
  const u = new URL(href);
  const id = u.pathname === "/watch" ? u.searchParams.get("v") : u.pathname.match(/^\/(?:shorts|live|embed|v)\/([^/]+)/)?.[1];
  return ID.test(id ?? "") ? id : null;
}

/**
 * The video the page's address says this player shows, or null when it says
 * nothing about it: for previews, for the small player while another page is
 * open, and in an embed, whose address keeps naming the first video when the
 * site around it plays another.
 */
function addressOf(player, href) {
  const { pathname } = new URL(href);
  if (pathname.startsWith("/embed/")) return null;
  const shorts = pathname.startsWith("/shorts/");
  return player.id === (shorts ? "shorts-player" : "movie_player") ? idFromAddress(href) : null;
}

function ask(player, name) {
  try {
    return player[name]?.() ?? null;
  } catch {
    return null;
  }
}

/** Everything the player says about itself at one moment. */
export function look(player, href) {
  const playing = ask(player, "getVideoData") ?? {};
  const loaded = ask(player, "getPlayerResponse")?.videoDetails ?? {};
  const valid = (id) => (ID.test(id ?? "") ? id : null);
  return {
    playing: valid(playing.video_id),
    loaded: valid(loaded.videoId),
    address: addressOf(player, href),
    advert: !!player.classList?.contains("ad-showing") || ask(player, "getAdState") === 1 || ask(player, "getPresentingPlayerType") === 2,
    short: player.id === "shorts-player" || new URL(href).pathname.startsWith("/shorts/"),
    title: loaded.title || playing.title || "",
    author: loaded.author || playing.author || "",
    seconds: Number(loaded.lengthSeconds) || 0,
  };
}

/**
 * The id of the video on screen: { id, sure }. `sure` is false while the
 * player and the address disagree (the middle of a swipe or a page change):
 * worth asking again in a moment. id is null when nothing can be said.
 */
export function decide({ playing, loaded, address, advert }) {
  if (advert) {
    // The advert is a video of its own. What it plays in front of is what the
    // page has loaded, and what the address names.
    const id = loaded ?? address;
    return { id, sure: !!id && (!address || address === id) };
  }
  const id = playing ?? loaded;
  return { id, sure: !!id && (!loaded || loaded === id) && (!address || address === id) };
}

// Hashtags and mentions say nothing about what is in the video.
const TAGS = /[#@][\p{L}\p{N}\p{M}_.-]+/gu;
const ENOUGH = 20;

/**
 * The name to save a video under: its title. Shorts are often called "😂😂" or
 * "#fyp #funny"; those get the channel in front.
 */
export function nameOf({ title, author, short }) {
  const words = title.replace(TAGS, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  if (short && author && words.length < ENOUGH && !title.toLowerCase().includes(author.toLowerCase())) return [author, title].filter(Boolean).join(" - ");
  return title || author || null;
}

/** The length to expect of the file: the element's own, unless that is an advert's. */
export function lengthOf(video, { seconds }) {
  const own = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
  return (own && (!seconds || Math.abs(own - seconds) <= 1.5) ? own : seconds) || null;
}
