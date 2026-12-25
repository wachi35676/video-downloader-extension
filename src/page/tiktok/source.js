// From a TikTok post, as TikTok's own JSON describes it, to a Source
// (docs/on-video-button.md).

const REFERRER = "https://www.tiktok.com/";

/** @returns {Source|null} null for a post without a video: photos with music, a live room */
export function toSource(post, duration) {
  const options = filesOf(post.video).slice(0, 3).flatMap(optionsOf);
  if (!options.length) return null;
  const { duration: stated } = post.video; // whole seconds, but from 1000 on they may be an advert's milliseconds
  const length = [duration, stated < 1000 && stated].find((seconds) => seconds > 0 && seconds < Infinity);
  return { id: `tiktok:${post.id}`, title: titleOf(post), duration: length, options };
}

// --- Files -------------------------------------------------------------------

// H.264 plays in every chat app. "bytevc1" and "h265_hvc1" are HEVC, "bytevc2" is VVC.
const rank = (codec) => (/264|avc/i.test(codec) ? 0 : /265|bytevc1|hevc/i.test(codec) ? 1 : 2);

/** The post's whole files, the best one to send to people first. */
export function filesOf(video) {
  const files = new Map();
  const add = (address, codec, bitrate, format) => {
    // "dash" is picture only, "hls" a playlist. downloadAddr is never looked at: that file has
    // TikTok's watermark and an ending of its own. Their own player asks for
    // an http: address with https:, too.
    const urls = [...new Set(address?.UrlList?.map((url) => String(url).replace(/^http:/, "https:")))].filter((url) => /^https:\/\//.test(url));
    if (!urls.length || !/^mp4$/i.test(format || "mp4")) return;
    // The file the player starts with is mostly listed twice, with the same addresses.
    if (!files.has(urls[0])) files.set(urls[0], { urls, width: address.Width, height: address.Height, bitrate, codec: codec ?? "" });
  };
  for (const b of video.bitrateInfo ?? []) add(b.PlayAddr, b.CodecType, b.Bitrate, b.Format);
  // What the player starts with. Mostly one of the above, but for some posts
  // it is the only H.264 file in full size.
  add(video.PlayAddrStruct ?? { UrlList: [video.playAddr].flat(), Width: video.width, Height: video.height }, video.codecType, video.bitrate, video.format);
  const lines = (f) => Math.min(f.width, f.height) || 0;
  return [...files.values()].sort((a, b) => rank(a.codec) - rank(b.codec) || lines(b) - lines(a) || (b.bitrate || 0) - (a.bitrate || 0));
}

// One file has several addresses, on servers that ask for different things
// (measured in December 2026):
//   v19-webapp-prime.tiktok.com/…&tk=tt_chain_token   TikTok's cookie
//   v16-webapp-prime.tiktok.com/…&tk=tt_chain_token   the cookie and a Referer
//   www.tiktok.com/aweme/v1/play/…                    a Referer
//   v16-webapp.tiktok.com/<key>/<time>/…              nothing
// The browser's own download sends the cookie but no Referer, so what works
// without one comes first.
const isOpen = (url) => /^https:\/\/v19-/.test(url) || !/[?&]tk=|\/aweme\/v1\/play\//.test(url);

function optionsOf({ urls, ...file }) {
  const open = urls.filter(isOpen).map((url) => ({ kind: "file", url, ...file }));
  const guarded = urls.filter((url) => !isOpen(url)).map((url) => ({ kind: "file", url, referrer: REFERRER, ...file }));
  return [...open, ...guarded];
}

// --- Title ---------------------------------------------------------------------

/** "user - what they wrote", without the hashtags unless there is nothing else. The worker makes a file name of it. */
export function titleOf({ author, desc, textExtra }) {
  const user = typeof author === "string" ? author : author?.uniqueId;
  const caption = desc ?? "";
  const words = withoutHashtags(caption, textExtra);
  return [user, (/[\p{L}\p{N}]/u.test(words) ? words : caption).trim()].filter(Boolean).join(" - ") || undefined;
}

function withoutHashtags(text, marks) {
  // TikTok marks each hashtag's place. A mark that does not start at a # is not for this text.
  const tags = marks?.filter((m) => m.hashtagName && text[m.start] === "#").sort((a, b) => b.start - a.start);
  if (!tags?.length) return text.replace(/#\S+/g, " ");
  for (const { start, end } of tags) text = `${text.slice(0, start).replace(/#+$/, "")} ${text.slice(end)}`; // "##tag" happens
  return text;
}
