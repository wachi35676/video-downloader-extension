// Finished videos: from an address, or several, to one MP4.

import { ALL_FORMATS, Input } from "mediabunny";
import { sortVersions } from "./choose.js";
import { UserError, damaged } from "./errors.js";
import { mostFrom } from "./guard.js";
import { joinSegments, joinTracks } from "./join.js";
import { record } from "./live.js";
import { liveSource } from "./live-source.js";
import { HttpError, StalledError } from "./net.js";
import { newVideo } from "./output.js";
import { makePlan, readManifest } from "./plan.js";
import { RemoteFile } from "./remote.js";
import { Segments } from "./segments.js";

/**
 * Writes one MP4. `join(writer, { ready })` does the work, joinSegments() or
 * joinTracks(). `promised`: there ought to be sound; `silent`: the site says
 * that none is right.
 */
export async function writeVideo(job, { quality = {}, promised, silent }, join) {
  const { audioOnly } = quality;
  const video = await newVideo(job);
  let found;
  const ready = (tracks) => {
    found = tracks;
    if (audioOnly && !found.sound) throw new UserError("errNoAudio");
    if (!found.picture && !found.sound) throw new UserError("errNoTracks");
    if (!found.sound && promised && !silent) throw new UserError("errNoSound");
  };
  try {
    await join(video.writer, { ready });
    return await video.finish(found);
  } catch (e) {
    await video.writer.cancel();
    throw e;
  }
}

// `writer`, for what comes in through `net` alone.
const bounded = (writer, net) => Object.assign(writer, { limit: () => mostFrom(net.received) });

/** A stream by its manifest's address; `plain`: a file rather than a manifest. */
export async function saveStream(job, url, options = {}) {
  const { quality = {}, plain = false } = options;
  const asFile = () => saveMedia(job, { ...options, candidates: [url], exact: true, promised: false });
  if (plain) return asFile();
  const manifest = await readManifest(job.net, url);
  if (!manifest.text) {
    if (/^text\/|json/.test(manifest.type)) throw new UserError("errNotVideo");
    return asFile();
  }
  let silent = null; // { error, server } of an attempt that ended in silence
  for (let skip = 0; ; ) {
    const net = job.net.branch();
    const plan = await makePlan(net, manifest, quality, skip);
    if (silent && serverOf(plan) === silent.server) throw silent.error;
    if (plan.live) return record(job, liveSource(job.net, plan.live, quality), options);
    const { promised, files, lesser } = plan;
    if (files) return { ...(await saveMedia(job, { ...options, candidates: [files.picture, files.sound].filter(Boolean), exact: true, promised })), lesser };
    const segments = new Segments(net, [plan.picture, plan.sound].filter(Boolean));
    job.progress = () => segments.progress;
    try {
      const video = await writeVideo(job, { ...options, promised }, (writer, hooks) => joinSegments(plan, segments, bounded(writer, net), hooks));
      return { ...video, lesser };
    } catch (e) {
      // What is missing in one version may be there in the next.
      const lost = e instanceof HttpError || e instanceof StalledError;
      if (!lost || plan.next == null) throw e;
      if (e instanceof StalledError) silent = { error: e, server: serverOf(plan) };
      console.warn("trying another version of the stream", e);
      skip = plan.next;
    } finally {
      net.abort(new Error("done"));
    }
  }
}

const serverOf = ({ picture, sound }) => (picture ?? sound)?.[0] && new URL((picture ?? sound)[0].url).origin;

/**
 * Plain files. `exact`: `candidates` are the picture and the sound of this
 * very video. Otherwise they are media files the page fetched, newest first,
 * for a player without a manifest: those as long as the player's `duration`
 * count, others are preloaded neighbours or adverts, and none is better than
 * one of these. Either way there ought to be sound: where there is none, its
 * file may just not have been loaded yet.
 */
export async function saveMedia(job, { candidates, duration, exact = false, quality = {}, promised = true, silent = false }) {
  const wanted = exact && quality.audioOnly ? candidates.slice(-1) : candidates;
  const opened = await Promise.allSettled(wanted.map((url) => open(job, url)));
  const files = opened.filter((o) => o.status === "fulfilled").map((o) => o.value);
  const failed = opened.find((o) => o.status === "rejected")?.reason;
  try {
    // Of a pair, both are needed.
    if (failed && (exact || !files.length)) throw failed;
    const { picture, sound } = exact ? pair(files) : await pick(files, duration, quality);
    // The file that is missing may be the one that was refused.
    if (failed && (!sound || !(picture || quality.audioOnly))) throw failed;
    if (quality.audioOnly ? !sound : !picture && !sound) throw new UserError(quality.audioOnly ? "errNoAudio" : "errNoTracks");
    const used = files.filter((f) => f === picture?.file || f === sound?.file);
    for (const file of files) if (!used.includes(file)) file.close();
    const size = used.reduce((sum, f) => sum + (f.remote.size ?? NaN), 0);
    job.total = () => size || null;
    job.progress = () => used.reduce((sum, f) => sum + f.remote.got, 0) / size;
    return await writeVideo(job, { quality, silent, promised }, (writer, hooks) =>
      joinTracks({ picture: quality.audioOnly ? null : picture?.track, sound: sound?.track }, bounded(writer, job.net), hooks)
    );
  } catch (e) {
    throw damaged(e);
  } finally {
    for (const file of files) file.close();
  }
}

// A file and what is in it: { pictures, sounds } as { file, track }.
async function open(job, url) {
  const remote = new RemoteFile(job.net, url);
  let input = null;
  const file = {
    remote,
    close() {
      input?.dispose();
      remote.close();
    },
  };
  try {
    input = new Input({ source: await remote.open(job.newFile), formats: ALL_FORMATS });
    file.input = input;
    const tracks = (await input.getTracks().catch((e) => {
      job.net.signal.throwIfAborted();
      throw e instanceof HttpError || e instanceof StalledError ? e : new UserError("errNotVideo");
    })).map((track) => ({ file, track }));
    file.pictures = tracks.filter(({ track }) => track.isVideoTrack());
    file.sounds = tracks.filter(({ track }) => track.isAudioTrack());
    return file;
  } catch (e) {
    file.close();
    throw e;
  }
}

// The picture is in the first file that has one. The sound has its own file,
// or comes with the picture.
function pair(files) {
  const picture = files.flatMap((f) => f.pictures)[0] ?? null;
  const sounds = files.flatMap((f) => f.sounds);
  return { picture, sound: sounds.find((s) => s.file !== picture?.file) ?? sounds[0] ?? null };
}

async function pick(files, duration, quality) {
  // Two clips in a feed are often about as long. The one that fits best sets
  // how close the others have to be. Some sites give their player a rounded
  // length, in whole seconds.
  const known = Number.isFinite(duration);
  const lengths = new Map();
  await Promise.all(
    files.map(async (f) => {
      const length = (await f.input.getDurationFromMetadata().catch(() => null)) ?? (await f.input.computeDuration().catch(() => NaN));
      lengths.set(f, known ? Math.abs(length - duration) : 0);
    })
  );
  const allowed = Number.isInteger(duration) ? 1.1 : Math.max(0.35, duration * 0.003 || 0);
  const closest = Math.min(...[...lengths.values()].filter((d) => d <= allowed));
  const fitting = files.filter((f) => lengths.get(f) <= closest + 0.3);

  const pictures = await Promise.all(
    fitting.flatMap((f) => f.pictures).map(async (p) => ({
      ...p,
      codecs: await p.track.getCodecParameterString(),
      width: await p.track.getDisplayWidth(),
      height: await p.track.getDisplayHeight(),
      bandwidth: p.file.remote.size,
    }))
  );
  const picture = sortVersions(pictures, quality)[0] ?? null;
  // Sound that fits, but only other videos' pictures: the right one is missing.
  if (!picture && !quality.audioOnly && files.some((f) => f.pictures.length)) return { picture: null, sound: null };
  const sounds = fitting.flatMap((f) => f.sounds);
  return { picture, sound: sounds.find((s) => s.file === picture?.file) ?? sounds[0] ?? null };
}
