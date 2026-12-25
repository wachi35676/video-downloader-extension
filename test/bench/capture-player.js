// A small MediaSource player with the habits of the real ones: it keeps some
// seconds ahead of the playhead, changes its quality as it goes, throws away
// what lies behind, and says each piece's initialisation only when it changes.

const get = async (url) => {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${answer.status} for ${url}`);
  return answer;
};

/** Ways to a piece: { plain, once, scrambled }. */
export const ways = {
  plain: async (film, piece) => (await get(`/capture/plain/${film}/${piece}`)).arrayBuffer(),
  /** Each address works once, and has to be asked for. */
  once: async (film, piece) => (await get(`/capture/once/${await (await get(`/capture/ticket/${film}/${piece}`)).text()}`)).arrayBuffer(),
  async scrambled(film, piece) {
    const key = await crypto.subtle.importKey("raw", Uint8Array.from({ length: 16 }, (_, i) => i), "AES-CTR", false, ["decrypt"]);
    const counter = { name: "AES-CTR", counter: new Uint8Array(16), length: 64 };
    return crypto.subtle.decrypt(counter, key, await (await get(`/capture/scrambled/${film}/${piece}`)).arrayBuffer());
  },
};

/**
 * @param {HTMLVideoElement} video
 * @param {object} options
 * @param {string} options.film
 * @param {(film: string, piece: string) => Promise<ArrayBuffer>} [options.way]
 * @param {(count: number, n: number) => number} [options.quality]  of the picture; count: pieces fetched so far, n: the one that is next
 * @param {number} [options.ahead]   s kept in hand
 * @param {number} [options.behind]  s kept behind the playhead
 * @param {boolean} [options.sequence]  the browser puts the pieces one behind the other
 * @param {boolean} [options.lumps]  hands them over in parts of odd sizes
 * @returns {Promise<void>} resolves when the video has ended
 */
export async function play(video, { film: name, way = ways.plain, quality = () => 0, ahead = 20, behind = Infinity, sequence = false, lumps = false }) {
  const film = await (await get(`/capture/film/${name}`)).json();
  for (const { type } of [film.video[0], film.audio[0]]) if (!MediaSource.isTypeSupported(type)) throw new Error(`cannot play ${type}`);
  const media = new MediaSource();
  video.src = URL.createObjectURL(media);
  await new Promise((r) => media.addEventListener("sourceopen", r, { once: true }));
  if (video.src !== video.currentSrc) return;
  media.duration = film.seconds;
  const done = (buffer) => new Promise((r) => buffer.addEventListener("updateend", r, { once: true }));
  const over = new Promise((r) => video.addEventListener("ended", r, { once: true }));

  const tracks = ["video", "audio"].map((kind) => ({ kind, choices: film[kind], buffer: media.addSourceBuffer(film[kind][0].type), count: 0, now: null, last: -1 }));
  if (sequence) for (const { buffer } of tracks) buffer.mode = "sequence";
  const has = (buffer, at) => Array.from(buffer.buffered, () => 0) && [...Array(buffer.buffered.length).keys()].some((i) => buffer.buffered.start(i) <= at + 0.3 && buffer.buffered.end(i) >= Math.min(at + 0.6, film.seconds - 0.1));
  const start = (n) => n * film.piece;
  const missing = (buffer) => {
    for (let n = Math.floor(video.currentTime / film.piece); n < film.pieces && start(n) < video.currentTime + ahead; n++) if (!has(buffer, start(n))) return n;
    return -1;
  };
  const append = async (buffer, bytes) => {
    if (!lumps) return buffer.appendBuffer(bytes), done(buffer);
    for (let at = 0, size = 5; at < bytes.byteLength; at += size, size = (size * 7919) % 60_013) {
      buffer.appendBuffer(bytes.slice(at, at + size));
      await done(buffer);
    }
  };

  const feed = async (track) => {
    const { kind, choices, buffer } = track;
    while (media.readyState !== "closed" && video.src === video.currentSrc) {
      const n = missing(buffer);
      if (n < 0) {
        await new Promise((r) => setTimeout(r, 100));
        continue;
      }
      const choice = kind === "video" ? choices[quality(track.count, n)] : choices[0];
      const id = `${choice.id}-${String(n + 1).padStart(4, "0")}`;
      const [init, piece] = [track.now === choice.id ? null : await way(name, `init-${choice.id}`), await way(name, id)];
      if (media.readyState === "closed") return;
      if (init) {
        if (track.now) buffer.changeType(choice.type);
        await append(buffer, init);
        track.now = choice.id;
      }
      if (sequence && track.last !== n - 1) buffer.timestampOffset = start(n);
      await append(buffer, piece);
      track.last = n;
      track.count++;
      if (video.currentTime - behind > 0 && buffer.buffered.length && buffer.buffered.start(0) < video.currentTime - behind) {
        buffer.remove(0, video.currentTime - behind);
        await done(buffer);
      }
      const whole = tracks.every(({ buffer: b }) => !b.updating && b.buffered.length && b.buffered.end(b.buffered.length - 1) > film.seconds - 0.1);
      if (whole && media.readyState === "open" && missing(buffer) < 0) media.endOfStream();
    }
  };
  tracks.forEach(feed);
  await over;
}
