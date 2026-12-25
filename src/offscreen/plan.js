// From a stream's address to a plan: which segments make up the picture and
// the sound. The plan of a finished stream is
//
//   { picture, sound, together, skipped, promised }
//
//   picture, sound   lists of segments (see hls.js), or null
//   together         the sound is inside the picture's segments
//   skipped          parts left out as adverts
//   promised         true: the manifest says there is sound; false: it says
//                    there is none; null: it does not say
//
// or, when picture and sound are one whole file each, { files: { picture,
// sound }, promised } with addresses. Live streams give { live: { picture,
// sound } } with the addresses of the playlists, or { live: { mpd } }, for
// Mediabunny to follow. `next`, if there, is the `skip` that gives the next
// best version.

import { codecsOf, isSoundOnly, linesOf, sortSounds, sortVersions } from "./choose.js";
import { isMpd, planDash } from "./dash.js";
import { isHls, lockedWith, parseHls } from "./hls.js";
import { HttpError } from "./net.js";
import { UserError } from "./errors.js";

const VERSIONS_TRIED = 3;

/**
 * Reads a manifest: { url, text }. Anything else is read only far enough to
 * see that it is none; then `text` is null, and `type` what the server calls it.
 */
export async function readManifest(net, address) {
  const decoder = new TextDecoder();
  let text = "";
  const isOne = () => isHls(text) || isMpd(text);
  const known = net.known(address);
  if (known) {
    ({ text } = known);
    if (!isOne()) throw new UserError("errNotVideo");
    return known;
  }
  const none = new Error("not a manifest");
  let answer;
  try {
    await net.read(address, {
      opened: (a) => (answer = a),
      write(chunk, at) {
        if (at === 0) text = "";
        text += decoder.decode(chunk, { stream: true });
        if (text.length >= 4096 && !isOne()) throw none;
      },
    });
  } catch (e) {
    if (e !== none) throw e;
  }
  return { ...answer, text: isOne() ? text : null };
}

/**
 * `quality` is what the person asked for: { maxLines, audioOnly }. `skip`: how
 * many of the best versions to leave out.
 */
export function makePlan(net, { url, text }, quality = {}, skip = 0) {
  return (isMpd(text) ? planDash : planHls)(net, url, text, quality, skip);
}

async function planHls(net, url, text, quality, skip) {
  const top = parseHls(text, url);
  if (top.segments) return finished({ list: top, url }, null, null);

  const pictures = top.variants.filter((v) => !isSoundOnly(v));
  const soundOf = (version) => sortSounds(top.sounds.get(version?.sound) ?? [])[0] ?? null;
  const follow = async (address) => {
    const { url: from, text: playlist } = await net.text(address);
    if (!isHls(playlist)) throw new UserError("errNotVideo");
    const list = parseHls(playlist, from, top.variables);
    if (!list.segments) throw new UserError("errNoTracks");
    return { list, url: from };
  };

  if (quality.audioOnly) {
    const version = forSound(top.variants, soundOf);
    const sound = soundOf(version);
    return finished(await follow(sound?.url ?? version.url), null, true);
  }

  // The same picture often stands there twice, on two servers.
  const versions = pictures.length ? sortVersions(pictures, quality) : [...top.variants].sort((a, b) => b.bandwidth - a.bandwidth);
  if (!versions.length) throw new UserError("errNoTracks");
  for (let i = skip; ; i++) {
    const version = versions[i];
    const next = i + 1 < Math.min(versions.length, VERSIONS_TRIED) ? i + 1 : null;
    const sound = soundOf(version);
    const apart = sound?.url && sound.url !== version.url;
    try {
      const [picture, own] = await Promise.all([follow(version.url), apart ? follow(sound.url) : null]);
      const { video, audio } = codecsOf(version.codecs);
      return { ...finished(picture, own, sound || audio ? true : video ? false : null), next };
    } catch (e) {
      if (!(e instanceof HttpError) || next == null) throw e;
    }
  }
}

// Where the sound costs the least picture: a playlist of its own, a version
// without picture, or else the smallest version that is not a mere preview.
function forSound(variants, soundOf) {
  const best = [...variants].sort((a, b) => b.bandwidth - a.bandwidth);
  const small = best.filter((v) => linesOf(v) >= 360).at(-1);
  const version = best.find((v) => soundOf(v)?.url) ?? best.find(isSoundOnly) ?? small ?? best[0];
  if (!version) throw new UserError("errNoTracks");
  return version;
}

function finished(picture, sound, promised) {
  const lists = [picture, sound].filter(Boolean);
  for (const { list } of lists) refuseLocked(list.segments);
  if (picture.list.live) return { live: { picture: picture.url, sound: sound?.url ?? null } };
  if (!picture.list.segments.length) throw new UserError("errNoData");
  return {
    picture: picture.list.segments,
    sound: sound?.list.segments ?? null,
    together: !sound,
    skipped: picture.list.skipped,
    promised,
  };
}

function refuseLocked(segments) {
  const key = lockedWith(segments);
  if (!key) return;
  // Apple's, Google's and Microsoft's systems, or keys a player has to ask for.
  if (key.method !== "AES-128" && !key.format) throw new UserError("errEncrypted", key.method);
  throw new UserError("errDrm");
}
