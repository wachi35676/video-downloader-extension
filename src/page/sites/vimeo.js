// Vimeo: vimeo.com, and its player on other sites (player.vimeo.com)
//
// What the player loads is a playlist of Vimeo's own making (playlist.json),
// which nothing else reads. But its settings, one piece of JSON, have the same
// video as an ordinary HLS stream, with who made it and what it is called. An
// embedded player has them in its page (window.playerConfig); vimeo.com fetches
// them (player.vimeo.com/video/<id>/config).

import { watchReplies } from "../replies.js";
import { site } from "../site.js";

const given = new Map(); // the settings of every video this page was given, by its id

const keep = (settings) => {
  if (settings?.video?.id && settings.request?.files) given.set(String(settings.video.id), settings);
};

/** The settings for a player of `duration` seconds on the page at `path`, or null. */
export function settingsFor({ path, duration }, all) {
  // They have whole seconds, rounded up.
  const fits = (s) => !Number.isFinite(duration) || !s.video.duration || Math.abs(s.video.duration - duration) < 1.5;
  const named = path.match(/\d{5,}/g)?.map((id) => all.get(id)).find(Boolean);
  if (named) return fits(named) ? named : null;
  const left = [...all.values()].filter(fits);
  return left.length === 1 && Number.isFinite(duration) ? left[0] : null;
}

/** What can be saved: whole MP4s where Vimeo still has them, else the HLS stream. */
export function optionsFrom({ files }) {
  const progressive = (files.progressive ?? []).filter((f) => f.url).sort((a, b) => b.height - a.height);
  const { cdns = {}, default_cdn: first } = files.hls ?? {};
  const streams = [cdns[first], ...Object.values(cdns)].map((cdn) => cdn?.avc_url ?? cdn?.url).filter(Boolean);
  const lines = Math.max(0, ...(files.hls?.streams_avc ?? files.hls?.streams ?? files.dash?.streams_avc ?? []).map((s) => parseInt(s.quality) || 0));
  const whole = progressive.map(({ url, width, height }) => ({ kind: "file", url, width, height, codec: "h264" }));
  const hls = [...new Set(streams)].map((url) => ({ kind: "stream", url }));
  const best = whole[0] && Math.min(whole[0].width, whole[0].height) >= lines;
  return best ? [whole[0], ...hls] : [...hls, ...whole.slice(0, 1)];
}

site({
  name: "vimeo",
  start() {
    watchReplies(
      (url) => /^https:\/\/player\.vimeo\.com\/video\/\d+\/config\?/.test(url),
      (text) => keep(JSON.parse(text))
    );
  },
  resolve(video) {
    keep(window.playerConfig);
    const settings = settingsFor({ path: location.pathname, duration: video.duration }, given);
    if (!settings) return null;
    const { id, title, duration, owner } = settings.video;
    return {
      id: `vimeo:${id}`,
      title: [owner?.name, title].filter(Boolean).join(" - "),
      duration: Number.isFinite(video.duration) ? video.duration : duration,
      // Protected videos: the worker says so when it meets the stream the player loaded.
      options: settings.request.drm ? [] : optionsFrom(settings.request),
    };
  },
});
