// What Facebook says about one video, turned into what the button can save.
// Nothing here touches the page: the unit tests run it on saved data.
//
// "Facts" about a video are what records.js and the site script collect:
//   id
//   hd, sd         whole files, picture and sound together
//   xml            the DASH manifest, picture and sound apart
//   streams        addresses of DASH manifests and HLS playlists
//   live, locked   live now; protected by DRM
//   seconds, owner, title, text

const NAME_LIMIT = 100; // the worker cuts file names at 120
const isWeb = (url) => typeof url === "string" && /^https?:\/\//i.test(url);
export const isStream = (url) => /\.(m3u8|mpd)$/i.test(new URL(url).pathname);

/**
 * Facebook's note about an encoding, packed into its address, such as
 * { vencode_tag: "xpv_progressive.FACEBOOK..C3.1280.progressive_h264-…_720p", duration_s: 144 }.
 */
function noteIn(url) {
  try {
    return JSON.parse(atob(new URL(url).searchParams.get("efg").replace(/-/g, "+").replace(/_/g, "/"))) ?? {};
  } catch {
    return {};
  }
}

/** An address that can still be downloaded: they are signed and stop working after a few days (`oe`, in hex). */
export function usable(url, now = Date.now()) {
  if (!isWeb(url) || /\/dash_mpd_debug\.mpd/.test(url)) return false; // a stand-in where the real manifest is given as text
  const until = parseInt(new URL(url).searchParams.get("oe"), 16);
  return !(until * 1000 < now);
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const plain = (xml) => xml.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => (hex || dec ? String.fromCodePoint(parseInt(hex ?? dec, hex ? 16 : 10)) : (ENTITIES[name] ?? all)));
const attributes = (tag) => Object.fromEntries([...tag.matchAll(/([\w:]+)="([^"]*)"/g)].map(([, name, value]) => [name, plain(value)]));

/**
 * The tracks a manifest lists that are one file each. Read as text, because
 * the page may forbid its scripts to parse markup (Trusted Types).
 */
export function tracksIn(xml) {
  const tracks = [];
  for (const [, set, inSet] of (xml ?? "").matchAll(/<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/g)) {
    if (/<ContentProtection\b/.test(inSet)) continue;
    const role = inSet.match(/<Role\b[^>]*\bvalue="([^"]*)"/)?.[1];
    for (const [, own, inside] of inSet.matchAll(/<Representation\b([^>]*)>([\s\S]*?)<\/Representation>/g)) {
      const url = plain(inside.match(/<BaseURL\b[^>]*>([^<]*)</)?.[1].trim() ?? "");
      if (!isWeb(url)) continue;
      const a = { ...attributes(set), ...attributes(own) };
      const type = (a.mimeType ?? a.contentType ?? "").split("/")[0];
      tracks.push({ url, type, codec: a.codecs ?? "", width: +a.width || 0, height: +a.height || 0, bitrate: +a.bandwidth || 0, role });
    }
  }
  return tracks;
}

/** The length a manifest gives, in seconds. */
export function secondsIn(xml) {
  const [, h = 0, m = 0, s = 0] = xml?.match(/\bmediaPresentationDuration="P[^"T]*T(?:([\d.]+)H)?(?:([\d.]+)M)?(?:([\d.]+)S)?"/) ?? [];
  return +h * 3600 + +m * 60 + +s || null;
}

const isH264 = (track) => /^avc[13]/.test(track.codec);
const isAac = (track) => /^mp4a\.40\.(2|5|29)$/.test(track.codec); // not .42 (xHE-AAC), which few players know
const size = (track) => Math.min(track.width, track.height);
const best = (tracks) => tracks.reduce((a, b) => (!a || size(b) > size(a) || (size(b) === size(a) && b.bitrate > a.bitrate) ? b : a), null);

/** Picture and sound as separate files, to be joined. */
function pairOf(tracks) {
  const pictures = tracks.filter((t) => t.type === "video");
  const picture = best(pictures.filter(isH264)) ?? best(pictures);
  if (!picture) return null;
  const all = tracks.filter((t) => t.type === "audio");
  const spoken = all.some((t) => t.role === "main") ? all.filter((t) => t.role === "main") : all; // the others are dubbed
  const sound = best(spoken.filter(isAac)) ?? best(spoken);
  return { picture, sound };
}

/** The start of a text, cut between words. */
export function startOf(text, limit) {
  const letters = [...text.replace(/\s+/g, " ").trim()];
  if (letters.length <= limit) return letters.join("");
  const space = letters.lastIndexOf(" ", limit);
  return letters.slice(0, space > limit / 2 ? space : limit).join("").replace(/[\s,;:.–—-]+$/, "");
}

/** The file's name: the page or person, then the video's title or the start of its text. */
export function nameOf({ id, owner, title, text }) {
  const who = startOf(owner ?? "", 60);
  const what = startOf(title || text || "", NAME_LIMIT - (who ? who.length + 3 : 0)) || (id ?? "");
  return [who || (title || text ? "" : "Facebook"), what].filter(Boolean).join(" - ");
}

/** @returns {object|null} a Source (docs/on-video-button.md); null when there is nothing to save */
export function sourceOf(facts, now = Date.now()) {
  if (facts.locked) throw new Error("this video is protected (DRM)");
  const { id, xml, live } = facts;
  const tracks = tracksIn(xml);
  const seconds = live ? null : (secondsIn(xml) ?? facts.seconds ?? null);
  const whole = [facts.hd, facts.sd].filter((url) => usable(url, now));
  const files = whole.filter((url) => !isStream(url));
  const streams = [...(facts.streams ?? []).filter((url) => usable(url, now)), ...whole.filter(isStream)];

  // Best first: the largest H.264 picture, and of the same size the whole file.
  // That is the same encoding as the separate tracks, sound included, and needs
  // no joining. The separate tracks still go before a smaller whole file, for
  // when there is no HD file or it cannot be had: fbcdn refuses to send whole
  // files of more than about 500 MB, but does send them piece by piece.
  const options = [];
  if (!live) {
    for (const url of files) {
      const width = Number(noteIn(url).vencode_tag?.match(/\.C\d+\.(\d+)\./)?.[1]) || undefined;
      options.push({ kind: "file", url, width, bitrate: Number(new URL(url).searchParams.get("bitrate")) || undefined });
    }
    const pair = pairOf(tracks.filter((t) => usable(t.url, now)));
    if (pair) {
      const { picture, sound } = pair;
      const smaller = (file) => (file.width ? file.width * 1.1 < picture.width : file.url !== facts.hd && size(picture) > 400);
      const at = isH264(picture) ? options.findIndex(smaller) : -1;
      options.splice(at < 0 ? options.length : at, 0, {
        kind: "media",
        url: picture.url,
        candidates: sound ? [picture.url, sound.url] : [picture.url],
        duration: seconds ?? undefined,
        width: picture.width,
        height: picture.height,
        bitrate: picture.bitrate,
        codec: picture.codec,
      });
    }
  }
  options.push(...[...new Set(streams)].map((url) => ({ kind: "stream", url })));
  if (!options.length) return null;

  const silent = tracks.some((t) => t.type === "video") && !tracks.some((t) => t.type === "audio");
  return { id: `facebook:${id ?? ""}`, title: nameOf(facts), duration: seconds ?? undefined, ...(silent && { silent }), options };
}
