// The second way to save a YouTube video, for when the first one (youtube.js)
// finds none. It has nothing in common with that: no youtubei.js, no player
// script taken apart, no signatures.
//
//   The page's player has already asked YouTube's media server for this very
//   video. Its newest request (extension/youtube-requests.js) has all it takes
//   to ask: an address that is solved and signed, who is asking, and the token,
//   if the player has one yet. So we ask the same server for the same video,
//   but from its beginning and as H.264 and AAC (youtube-backup/session.js),
//   and join the two files while they arrive.
//
// It also saves Shorts so short that the player gets them whole with its first
// request, before it has a token at all: the server doesn't want one yet.

import { Input, MP4, ReadableStreamSource, WEBM } from "mediabunny";
import { fileName } from "../../extension/youtube-token.js";
import { UserError } from "./errors.js";
import { writeVideo } from "./finished.js";
import { joinTracks } from "./join.js";
import { choose } from "./youtube-backup/formats.js";
import { Pipe, roomIn } from "./youtube-backup/pipe.js";
import { readRequest } from "./youtube-backup/request.js";
import { pause, Session, Track, UNTRUSTED } from "./youtube-backup/session.js";
import { NotThisWay, problemOf, Unplayable } from "./youtube-status.js";

// How long to wait for the player to ask for the video at all (a page that has
// just been opened looks as if it were paused), and for its real token, which
// it shows when it asks for more, after five seconds of play. An advert in
// front takes its own time.
const PATIENCE = { request: 4_000, paused: 1_500, token: 10_000 };
const BUSY = 2_000; // a page that doesn't answer for that long is asked again

const fromBase64 = (base64) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

/** What is known of the video on the page: `player` (readPlayer() in youtube-requests.js) and `asked`, its newest request. */
class Page {
  player = null;
  asked = null;

  constructor({ url, tabId, frameId }, signal) {
    Object.assign(this, { id: new URL(url).searchParams.get("v"), tabId, frameId, signal });
  }

  #ask = (message) => Promise.race([chrome.runtime.sendMessage({ tabId: this.tabId, ...message }), pause(BUSY, this.signal)]).catch(() => null);

  /** Has the player asked again? */
  async refresh() {
    if (this.player) this.asked = (await this.#ask({ type: "youtube-request", ...namesOf(this.player) })) ?? this.asked;
  }

  /** Looks until `done(player, ms)`, at most for `patience` (ms). `player` is null when the page shows something else. */
  async look(patience, done) {
    const from = Date.now();
    for (let until = from + patience; ; await pause(250, this.signal)) {
      this.signal.throwIfAborted();
      const player = await this.#ask({ type: "youtube-player", frameId: this.frameId, id: this.id });
      this.player = player ?? this.player;
      await this.refresh();
      if (done(player, Date.now() - from) || Date.now() > until) return;
      if (player?.advert) until = Date.now() + patience;
    }
  }
}

/** What the player's requests for a video can be known by. */
const namesOf = ({ media, formats }) => ({ playback: URL.parse(media)?.searchParams.get("id"), files: formats.map((f) => fileName(f.itag, f.lastModified)) });

// YouTube gives the Shorts player's videos to a second playback, too. For those
// of the normal player it soon wants proof that its own player is asking: only
// what is over by then is for this way, and nobody is asked for the rest. A
// length that the page doesn't know (0) can be any.
const isForUs = ({ short, seconds }) => short || (seconds > 0 && seconds <= UNTRUSTED);

/**
 * Saves the video of `request` ({ url, tabId, frameId }) as one file and
 * returns it as perform() (jobs.js) wants it: { blob, ext, silent }.
 * `newFile()` gives the handle of a temporary file. `onProgress(done, total)`
 * hears of bytes, and also while there is a reason to wait (an advert, the
 * token), so silence means that something is wrong. A UserError tells the
 * person what to do.
 */
export async function downloadBackup(request, { quality = {}, newFile, onProgress, signal }) {
  const page = new Page(request, signal);
  if (!page.id) throw new UserError("yt_errNoId");
  await page.look(PATIENCE.request, (player, ms) => {
    if (player?.advert) onProgress(0, null);
    return page.asked || (player && (player.status !== "OK" || player.live || !isForUs(player) || (!player.more && ms > PATIENCE.paused)));
  });
  const { player, asked } = page;
  if (!player) throw new NotThisWay("the page's player doesn't know this video");
  const problem = problemOf(player);
  if (problem) throw problem;
  if (player.live) throw new Unplayable("yt_errLive");
  if (!isForUs(player)) throw new NotThisWay("longer than a minute, and not a Short");
  const known = asked && readRequest(fromBase64(asked.body));
  if (!known) throw new NotThisWay("the page's player has not asked for this video");

  const files = choose(player.formats, quality, player.seconds);
  const total = files.reduce((sum, f) => sum + (f.size || (f.bitrate / 8) * player.seconds), 0);
  let done = 0;
  const over = new AbortController(); // the download failing stops the joining, and the other way round
  const both = AbortSignal.any([signal, over.signal]);
  const pipes = files.map(() => new Pipe());
  const session = new Session({
    url: asked.url,
    page: known,
    real: asked.real || player.whole, // no better one will come
    videoId: page.id,
    seconds: player.seconds,
    tracks: files.map((file, i) => new Track({ ...file, out: pipes[i] })),
    signal: both,
    async renew(patient) {
      const enough = (now) => {
        onProgress(done, total); // still at it
        return page.asked.real || !now?.more;
      };
      await (patient ? page.look(PATIENCE.token, enough) : page.refresh());
      return { token: readRequest(fromBase64(page.asked.body))?.token, real: page.asked.real };
    },
    async room() {
      while (!roomIn(pipes)) await pause(20, both);
    },
    onBytes: (n) => onProgress((done += n), Math.max(total, done)),
  });
  const work = [session.run(), join(pipes, { quality, newFile, promised: files.at(-1).kind === "audio" })];
  try {
    const [, file] = await Promise.all(work);
    return file;
  } catch (e) {
    // After a hint that YouTube will ask for proof, nobody goes on in another way.
    over.abort(e instanceof NotThisWay && session.hinted ? new Error(e.message) : e);
    for (const pipe of pipes) pipe.close(both.reason);
    await Promise.allSettled(work); // the temporary file is closed then
    console.warn(`YouTube, by the player's requests: ${both.reason}\n${session.story.join("\n")}`);
    throw both.reason;
  } finally {
    // #if dev
    globalThis.devLog?.(`YouTube, by the player's requests: ${session.tracks.map((t) => t.key).join(" + ")}, ${asked.real ? "real token" : known.token ? "stand-in token" : "no token"} at first, ${over.signal.reason ?? "all there"}\n${session.story.join("\n")}`);
    // #endif
  }
}

/** The files that come out of `pipes`, joined into one while they arrive. */
async function join(pipes, { newFile, ...options }) {
  const inputs = pipes.map((pipe) => new Input({ formats: [MP4, WEBM], source: new ReadableStreamSource(pipe.readable) }));
  try {
    const tracks = (await Promise.all(inputs.map((input) => input.getTracks())).catch((e) => Promise.reject(new NotThisWay(`files that can't be read: ${e.message}`)))).flat();
    const picture = tracks.find((track) => track.isVideoTrack());
    const sound = tracks.find((track) => track.isAudioTrack());
    return await writeVideo({ newFile }, options, (writer, hooks) => joinTracks({ picture, sound }, writer, hooks));
  } finally {
    inputs.forEach((input) => input.dispose());
  }
}
