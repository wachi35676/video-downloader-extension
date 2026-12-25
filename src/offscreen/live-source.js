// What Mediabunny gets to read of a live stream: its playlists, in the version
// that plan.js has chosen, and the segments they name. A live server fails now
// and then, and no recording ends because of that: a playlist that cannot be
// had stays as it was, and a segment that is lost leaves a hole.

import { BufferSource, CustomPathedSource, UrlSource } from "mediabunny";
import { dashPlaylists } from "./dash-live.js";
import { parseHls } from "./hls.js";
import { onOneClock } from "./live-clock.js";
import { HttpError, passing, patiently } from "./net.js";

const MASTER = "https://bvdl.invalid/master.m3u8";
const REQUEST_MS = 60_000; // a live segment that takes longer is lost anyway
const TRIES = 4; // for a segment: some are listed a moment before they are there
const TRIES_AT_FIRST = 6; // without a network; later on, record() decides when to give up

// address -> function for { url, text }, the playlist as it is now. The first
// is the one to begin with.
function hlsPlaylists(net, { picture, sound }, variables) {
  const reader = (list) => {
    let given = list; // what the plan has read already is good for the first time
    return patiently(
      net,
      async () => {
        const { url, text } = given ?? (await net.text(list.url, { fresh: true }));
        given = null;
        net.manifest(url);
        return { url, text, segments: parseHls(text, url, variables).all ?? [] };
      },
      (last) => ({ ...last, text: `${last.text}\n#EXT-X-ENDLIST\n` })
    );
  };
  if (!sound) return new Map([[picture.url, reader(picture)]]);

  const master = [
    "#EXTM3U",
    ...[...variables].map(([name, value]) => `#EXT-X-DEFINE:NAME="${name}",VALUE="${value}"`),
    `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="sound",DEFAULT=YES,AUTOSELECT=YES,URI="${sound.url}"`,
    `#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="sound"`,
    picture.url,
  ].join("\n");
  const onClock = onOneClock(net, { picture, sound });
  const follow = (kind, read) => async () => {
    const list = await read();
    return { url: list.url, text: await onClock(kind, list) };
  };
  return new Map([
    [MASTER, async () => ({ url: MASTER, text: master })],
    [picture.url, follow("picture", reader(picture))],
    [sound.url, follow("sound", reader(sound))],
  ]);
}

// A film without tracks: a reader steps over it to the next segment.
const u32 = (...values) => values.flatMap((n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const letters = (text) => [...text].map((c) => c.charCodeAt(0));
const EMPTY = Uint8Array.from([
  ...[...u32(16), ...letters("ftypisom"), ...u32(0)],
  ...[...u32(116), ...letters("moov"), ...u32(108), ...letters("mvhd"), ...u32(0, 0, 0, 1000), ...Array(84).fill(0)],
]);

/** The Mediabunny source of a live stream, `live` being the plan's (plan.js). */
export function liveSource(net, { picture, sound, variables = new Map(), mpd }, quality) {
  const playlists = mpd ? dashPlaylists(net, mpd, quality) : hlsPlaylists(net, { picture, sound }, variables);
  const needed = new Set(); // keys and beginnings of files: nothing can be read without them
  let came = false; // whether any segment did: a stream that gives none at all is refused
  let lost = 0; // segments in a row

  const ask = async (url, request) => {
    const signal = AbortSignal.any([request?.signal, AbortSignal.timeout(REQUEST_MS)].filter(Boolean));
    const res = await net.fetch(String(url), { ...request, signal });
    if (res.ok || res.status === 416) return res;
    res.body?.cancel().catch(() => {});
    throw Object.assign(new HttpError(res.status), { part: true });
  };

  const askPatiently = async (url, request) => {
    for (let tries = 1; ; tries++) {
      try {
        const res = await ask(url, request);
        if (!needed.has(String(url))) came = true;
        lost = 0;
        return res;
      } catch (e) {
        request?.signal?.throwIfAborted();
        const answered = e instanceof HttpError;
        if (tries >= (answered ? (lost ? 2 : TRIES) : came ? Infinity : TRIES_AT_FIRST)) {
          const from = new Headers(request?.headers).get("range")?.match(/^bytes=(\d+)/)?.[1] ?? 0;
          if (!came || needed.has(String(url)) || Number(from)) throw e;
          lost++;
          return new Response(EMPTY, { status: 206, headers: { "content-range": `bytes 0-${EMPTY.length - 1}/${EMPTY.length}` } });
        }
      }
      await net.sleep(1000 * Math.min(2 ** (tries - 1), 8));
    }
  };

  // Mediabunny asks here when a connection breaks half-way, too.
  const getRetryDelay = (attempts, e) => (net.signal.aborted || (e instanceof HttpError && !passing(e.status)) || attempts > 7 ? null : Math.min(2 ** (attempts - 1), 16));

  return new CustomPathedSource([...playlists.keys()][0], async ({ path }) => {
    const playlist = playlists.get(path);
    if (!playlist) return new UrlSource(path, { fetchFn: askPatiently, getRetryDelay });
    const { url, text } = await playlist();
    for (const [, uri] of text.matchAll(/^#EXT-X-(?:KEY|MAP):.*?URI="([^"]*)"/gm)) if (URL.canParse(uri, url)) needed.add(new URL(uri, url).href);
    const source = new BufferSource(new TextEncoder().encode(text));
    if (url === path) return source;
    // Redirected: what it names lies there.
    playlists.set(url, playlist);
    return new CustomPathedSource(url, () => source);
  });
}
