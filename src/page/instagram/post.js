// One video of a post, however the site wrote it down. It has three ways:
//   snake_case    { pk, code, user, caption: { text }, video_versions, … }    its replies, the Relay store
//   old GraphQL   { id, shortcode, owner, edge_media_to_caption, video_url }  older replies
//   camelCase     { id, code, owner, caption: "…", videoUrl, … }              its own objects: the Redux store, embeds

import { readManifest } from "./manifest.js";

/** "4058698625851894849", also from "4058698625851894849_1067259270" and "POLARIS_4058698625851894849". */
export const idOf = (m) => String(m.pk ?? m.id ?? "").match(/^(?:POLARIS_)?(\d+)(?:_\d+)?$/)?.[1] ?? null;

/** The part of the post's address that names it: instagram.com/p/<code>. */
export const codeOf = (m) => m.code ?? m.shortcode ?? null;

/** The pictures and videos of a carousel, or the items of a story. */
export function partsOf(m) {
  const parts = m.carousel_media ?? m.sidecarChildren ?? m.edge_sidecar_to_children?.edges?.map((edge) => edge.node) ?? m.items;
  return Array.isArray(parts) && parts.length ? parts : null;
}

/** Its whole files, picture and sound together, best first. */
export function filesOf(m) {
  const list = (value) => (Array.isArray(value) ? value : []);
  return [
    ...list(m.video_versions),
    { url: m.video_url ?? m.videoUrl },
    ...list(m.video_resources ?? m.videoResources).map((r) => ({ url: r.src, width: r.config_width ?? r.configWidth, height: r.config_height ?? r.configHeight })),
  ].flatMap(({ url, width, height }) => (/^https:/.test(url) ? [{ url, width, height }] : []));
}

export const isPost = (m) => !!idOf(m) && !!(codeOf(m) || partsOf(m) || filesOf(m).length);

const nameOf = (m) => m?.user?.username ?? m?.owner?.username;
const captionOf = (m) => (typeof m?.caption === "string" ? m.caption : m?.caption?.text ?? m?.edge_media_to_caption?.edges?.[0]?.node?.text);

/**
 * @param {object} media the video itself
 * @param {object | null} around the carousel or story it is part of: that is where the name and the caption are
 */
export function readPost(media, around) {
  const manifest = readManifest(media.video_dash_manifest ?? media.dash_info?.video_dash_manifest ?? media.dashInfo?.videoDashManifest);
  return {
    id: idOf(media),
    code: codeOf(around ?? {}) ?? codeOf(media),
    name: nameOf(media) ?? nameOf(around) ?? null,
    caption: captionOf(media) || captionOf(around) || null,
    duration: manifest?.duration ?? media.video_duration ?? media.videoDuration ?? null,
    // Not the camelCase hasAudio: there the site writes false when it does not know.
    hasSound: typeof media.has_audio === "boolean" ? media.has_audio : null,
    files: filesOf(media),
    manifest,
  };
}

// Letters from the mathematical alphabets, popular for "bold" captions, become
// ordinary ones, so that the file can be searched for. The browser refuses a
// file name with an invisible character in it, even the joiner inside 🤷‍♀️; the
// one that keeps two Urdu or Persian letters apart (U+200C) becomes a space.
const tidy = (text) =>
  (text ?? "")
    .replace(/[\u{1D400}-\u{1D7FF}]/gu, (letter) => letter.normalize("NFKC"))
    .replace(/[\s\p{Cc}\u200C]+/gu, " ")
    .replace(/\u200D[♀♂]\uFE0F?|[\p{Cf}\p{Cs}\p{Noncharacter_Code_Point}]/gu, "")
    .trim();

/** Cut at a word, never inside an emoji. */
function shorten(text, max) {
  if (text.length <= max) return text;
  let cut = "";
  for (const { segment } of new Intl.Segmenter().segment(text)) {
    if (cut.length + segment.length > max) break;
    cut += segment;
  }
  const word = text[cut.length] === " " ? cut.length : cut.lastIndexOf(" ");
  return cut.slice(0, word > max / 2 ? word : cut.length);
}

/** For the file name: who, then what they wrote. */
export function titleOf({ name, caption, code, id }) {
  const what = shorten(tidy(caption), 80).replace(/[\s.~]+$/, "") || code || id;
  return [tidy(name) || "Instagram", what].filter(Boolean).join(" - ");
}
