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
// sound }, promised } with addresses. Live streams give { live }, for live.js
// to follow: { picture, sound, variables } with playlists as { url, text,
// segments }, or { mpd } with a DASH manifest as { url, text, date, at }. `next`,
// if there, is the `skip` that gives the next best version, and `lesser` how many
// lines this one has, if the best could not be had.

import { codecsOf, isSoundOnly, linesOf, sortSounds, sortVersions } from "./choose.js";
import { isMpd, planDash } from "./dash.js";
import { isHls, lockedWith, parseHls } from "./hls.js";
import { HttpError, MOST_BYTES } from "./net.js";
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
  let sure = false;
  try {
    await net.read(address, {
      opened: (a) => (answer = a),
      write(chunk, at) {
        if (at === 0) text = "";
        text += decoder.decode(chunk, { stream: true });
        sure ||= text.length >= 4096 && isOne(); // looked at once: that is not for nothing when it is long
        if (text.length >= 4096 && !sure) throw none;
        if (text.length > MOST_BYTES) throw new UserError("errDamaged");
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
export async function makePlan(net, manifest, quality = {}, skip = 0) {
  const plan = await (isMpd(manifest.text) ? planDash : planHls)(net, manifest, quality, skip);
  // Sound that is wanted alone, but lies in the picture's segments.
  if (quality.audioOnly && plan.together) return { ...plan, picture: null, sound: plan.picture, together: false };
  return plan;
}

async function planHls(net, { url, text }, quality, skip) {
  net.manifest(url);
  const top = parseHls(text, url);
  const planOf = (picture, sound, promised) => finished(net, picture, sound, { promised, variables: top.variables });
  if (top.segments) return planOf(await read(net, url, { url, text }), null, null);

  const pictures = top.variants.filter((v) => !isSoundOnly(v));
  const soundOf = (version) => sortSounds(top.sounds.get(version?.sound) ?? [])[0] ?? null;
  const follow = (address) => read(net, address, null, top.variables);

  if (quality.audioOnly) {
    const version = forSound(top.variants, soundOf);
    const sound = soundOf(version);
    return planOf(await follow(sound?.url ?? version.url), null, true);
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
      const lesser = linesOf(version) < linesOf(versions[0]) ? linesOf(version) : null;
      return { ...(await planOf(picture, own, sound || audio ? true : video ? false : null)), next, lesser };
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

// A media playlist: { list, url, text, age }. `given`: its text, if it is there already.
async function read(net, address, given, variables) {
  const { url, text, date, modified } = given ?? (await net.text(address));
  if (!isHls(text)) throw new UserError("errNotVideo");
  net.manifest(url);
  const list = parseHls(text, url, variables);
  if (!list.segments) throw new UserError("errNoTracks");
  return { list, url, text, age: date && modified ? (date - modified) / 1000 : null };
}

// Some servers forget to say that a playlist is complete. A live one that still
// has its first segment would grow with every segment that is through.
async function isComplete(net, { list: { all }, url, age }, variables) {
  if (!all.length || all[0].sequence > 1) return false;
  const longest = Math.min(15, Math.max(...all.map((s) => s.duration)));
  if (age != null) return age > Math.max(60, 4 * longest);
  for (const until = Date.now() + 1500 * longest; Date.now() < until; ) {
    await net.sleep(Math.min(2000, 500 * longest));
    const now = parseHls((await net.text(url, { fresh: true })).text, url, variables);
    if (!now.live) return true;
    if (now.all.length !== all.length || now.all[0]?.sequence !== all[0].sequence) return false;
  }
  return true;
}

async function finished(net, picture, sound, { promised, variables }) {
  const lists = [picture, sound].filter(Boolean);
  for (const { list } of lists) refuseLocked(list.segments);
  if (picture.list.live && !(await isComplete(net, picture, variables))) {
    const playlist = (p) => p && { url: p.url, text: p.text, segments: p.list.all };
    return { live: { picture: playlist(picture), sound: playlist(sound), variables } };
  }
  if (!picture.list.segments.length) throw new UserError("errNoData");
  // A playlist around one whole file. It may be long, so it is read like one.
  if (lists.every(({ list }) => isWholeFile(list.segments))) {
    return { files: { picture: picture.list.segments[0].url, sound: sound?.list.segments[0].url ?? null }, promised };
  }
  return {
    picture: picture.list.segments,
    sound: sound?.list.segments ?? null,
    together: !sound,
    skipped: picture.list.skipped,
    promised,
  };
}

const isWholeFile = ([segment, ...more]) => !more.length && segment.duration > 60 && segment.length == null && !segment.map && !segment.key;

function refuseLocked(segments) {
  const key = lockedWith(segments);
  if (!key) return;
  // Apple's, Google's and Microsoft's systems, or keys a player has to ask for.
  if (key.method !== "AES-128" && !key.format) throw new UserError("errEncrypted", key.method);
  throw new UserError("errDrm");
}
