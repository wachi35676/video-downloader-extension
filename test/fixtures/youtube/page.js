// The stand-in's pages: a player element with YouTube's functions on it, and
// the requests that player makes. `SITE` comes from site.mjs.
//
// Address options: late=<ms>   when the player has its real token (from the page's start; default 1200)
//                  never       it never gets one
//                  once        a Short loaded ahead is not asked for again when it comes on screen
//                  still       it sends nothing at all (a poster, not started)
//                  advert=<ms> an advert plays in front that long
//                  small       the small player, while the address is another page's
//                  build       the page runs another build of the player script than base.js (read in site.mjs)

const started = Date.now();
const { kind, options, videos, advert } = SITE;
const realAt = "never" in options ? Infinity : Number(options.late ?? 1200);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const bytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

function send(v, real) {
  if ("still" in options) return;
  fetch(`https://rr1---sn-stand-in.googlevideo.com/videoplayback?expire=1&id=o-${v.id}&sabr=1&c=WEB&rn=${Math.random()}`, { method: "POST", body: bytes(v.requests[real ? "real" : "cold"]) }).catch(() => {});
}
const asked = new Map(); // video id -> was that with the real token?
/**
 * A player asks at once with the token it has, and again when its real one is
 * there. Neighbours are asked for once, ahead of time; with `once`, not again
 * when they come on screen.
 */
async function ask(v, onScreen) {
  const real = Date.now() - started >= realAt;
  if (asked.get(v.id) || (asked.has(v.id) && (!onScreen || "once" in options))) return;
  asked.set(v.id, real);
  send(v, real);
  if (real || !onScreen || realAt === Infinity) return;
  await wait(realAt - (Date.now() - started));
  if (!asked.get(v.id)) asked.set(v.id, true), send(v, true);
}

function makePlayer(id) {
  const el = document.createElement("div");
  el.id = id;
  el.className = "html5-video-player";
  el.innerHTML = '<div class="html5-video-container"><video class="video-stream html5-main-video" loop muted autoplay playsinline></video></div>';
  const video = el.querySelector("video");
  let shown = null; // what the player says it is playing
  let loaded = null; // the video the page asked for
  Object.assign(el, {
    getVideoData: () => ({ video_id: shown?.id, title: shown?.title, author: shown?.author, isLive: false }),
    getPlayerResponse: () => loaded?.response ?? null,
    getAdState: () => (shown === advert ? 1 : -1),
    getPresentingPlayerType: () => (shown === advert ? 2 : 1),
    getAvailableQualityData: () => [{ qualityLabel: "1080p" }, { qualityLabel: "720p" }],
    async show(v, front) {
      loaded = v;
      shown = front ?? v;
      el.classList.toggle("ad-showing", !!front);
      const data = await (await fetch(`https://www.youtube.com/play/${shown.id}`)).blob();
      if (loaded !== v) return;
      video.src = URL.createObjectURL(data);
      video.play().catch(() => {});
    },
  });
  video.style.objectFit = "contain";
  document.body.append(el);
  return el;
}

if (kind === "shorts") {
  let { at } = SITE;
  const player = makePlayer("shorts-player");
  const go = async (to) => {
    if (to < 0 || to >= videos.length) return;
    at = to;
    const v = videos[at];
    const address = () => history.pushState({}, "", `/shorts/${v.id}${location.search}`);
    // The address changes a moment before the player on some swipes, after it on others.
    const first = at % 2 === 0;
    if (first) address();
    if (first) await wait(120);
    if (at !== to) return;
    player.show(v);
    ask(v, true);
    for (const next of videos.slice(at + 1, at + 3)) ask(next, false);
    if (!first) await wait(120), at === to && address();
  };
  addEventListener("keydown", (e) => (e.key === "ArrowDown" ? go(at + 1) : e.key === "ArrowUp" ? go(at - 1) : null));
  player.show(videos[at]);
  ask(videos[at], true);
  for (const next of videos.slice(at + 1, at + 3)) ask(next, false);
} else {
  const [v] = videos;
  const player = makePlayer(kind === "home" ? "inline-preview-player" : "movie_player");
  if (options.advert) {
    ask(advert, true);
    player.show(v, advert);
    setTimeout(() => player.show(v), Number(options.advert));
  } else player.show(v);
  ask(v, true);
  if ("small" in options) {
    document.body.classList.add("small");
    history.pushState({}, "", "/feed/trending");
  }
}
