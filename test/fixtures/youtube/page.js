// The stand-in's pages: a player element with YouTube's functions on it, and
// the requests that player makes. `SITE` comes from site.mjs.
//
// Address options: late=<ms>   when the player's real token is ready (from the page's start; default 1200)
//                  never       it never is
//                  paused      the video stands still at its first picture
//                  advert=<ms> an advert plays in front that long
//                  small       the small player, while the address is another page's
//                  build       the page runs another build of the player script than base.js (read in site.mjs)

const started = Date.now();
const { kind, options, videos, advert } = SITE;
const realAt = "never" in options ? Infinity : Number(options.late ?? 1200);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const bytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

// As seen on the real site (25 December 2026): the first answer holds 20
// seconds, and the player asks for more when less than 15 are left. It sends
// the token it has at that moment, so the real one appears after 5 seconds of
// play, and never for a video that is over within the first 20.
const FIRST = 20;
const RESERVE = 15;
const loaded = new Map(); // video id -> how many seconds of it were asked for

function send(v) {
  const token = Date.now() - started >= realAt ? "real" : "cold";
  const address = v.address ?? `https://rr1---sn-stand-in.googlevideo.com/videoplayback?expire=4102444800&id=o-${v.id}&sabr=1&c=WEB`;
  fetch(`${address}&rn=${Math.random()}`, { method: "POST", body: bytes(v.requests[token]) }).catch(() => {});
}
function load(v) {
  if (loaded.has(v.id)) return;
  loaded.set(v.id, Math.min(FIRST, v.seconds));
  send(v);
}

function makePlayer(id) {
  const el = document.createElement("div");
  el.id = id;
  el.className = "html5-video-player";
  el.innerHTML = '<div class="html5-video-container"><video class="video-stream html5-main-video" loop muted autoplay playsinline></video></div>';
  const video = el.querySelector("video");
  let shown = null; // what the player says it is playing
  let wanted = null; // the video the page asked for
  let media = null; // { source, buffer } behind the <video>
  async function feed(v, part) {
    const { source, buffer } = media;
    const data = await (await fetch(`https://www.youtube.com/play/${v.id}?part=${part}`)).arrayBuffer();
    if (media?.source !== source) return;
    if (data.byteLength) buffer.appendBuffer(data), await new Promise((r) => buffer.addEventListener("updateend", r, { once: true }));
    if (loaded.get(v.id) >= v.seconds && !v.live && source.readyState === "open") source.endOfStream();
  }
  video.addEventListener("timeupdate", () => {
    const has = loaded.get(shown?.id);
    if (!has || has >= shown.seconds || has - video.currentTime >= RESERVE) return;
    loaded.set(shown.id, shown.seconds);
    send(shown);
    feed(shown, 2);
  });
  Object.assign(el, {
    getVideoData: () => ({ video_id: shown?.id, title: shown?.title, author: shown?.author, isLive: !!shown?.live }),
    getPlayerResponse: () => wanted?.response ?? null,
    getAdState: () => (shown === advert ? 1 : -1),
    getPresentingPlayerType: () => (shown === advert ? 2 : 1),
    getAvailableQualityData: () => [{ qualityLabel: "1080p" }, { qualityLabel: "720p" }],
    async show(v, front) {
      wanted = v;
      shown = front ?? v;
      load(shown);
      el.classList.toggle("ad-showing", !!front);
      const now = shown;
      const source = new MediaSource();
      media = { source };
      video.src = URL.createObjectURL(source);
      await new Promise((r) => source.addEventListener("sourceopen", r, { once: true }));
      if (media.source !== source) return;
      media.buffer = source.addSourceBuffer('video/mp4; codecs="avc1.42c01e, mp4a.40.2"');
      source.duration = now.live ? Infinity : now.seconds;
      if ("paused" in options) video.autoplay = false;
      else video.play().catch(() => {});
      // Seen before: the player kept what it had of it.
      await feed(now, 1);
      if (loaded.get(now.id) > FIRST && media.source === source) await feed(now, 2);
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
    for (const next of videos.slice(at + 1, at + 3)) load(next);
    if (!first) await wait(120), at === to && address();
  };
  addEventListener("keydown", (e) => (e.key === "ArrowDown" ? go(at + 1) : e.key === "ArrowUp" ? go(at - 1) : null));
  player.show(videos[at]);
  for (const next of videos.slice(at + 1, at + 3)) load(next);
} else {
  const [v] = videos;
  const player = makePlayer(kind === "home" ? "inline-preview-player" : "movie_player");
  if (options.advert) {
    player.show(v, advert);
    setTimeout(() => player.show(v), Number(options.advert));
  } else player.show(v);
  if ("small" in options) {
    document.body.classList.add("small");
    history.pushState({}, "", "/feed/trending");
  }
}
