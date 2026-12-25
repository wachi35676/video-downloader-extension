// Reads Facebook's records of a video. The same facts sit in several places,
// each with its own names, so they are looked for by shape:
//
//   the player's own props     CoreVideoPlayer { coreVideoPlayerMetaData, implementations }
//   Relay                      the site's store: flat records that point at each other,
//                              field names with arguments: playable_url(quality:"HD")
//   the JSON in the page       the same records, nested
//   the old embedded player    ServerJS { elements, instances: VideoConfig { videoData } }

const FILE = /^(browser_native_(hd|sd)_url|playable_url|playable_url_quality_hd|(hd|sd)_src|progressive_url)$/;
const MANIFEST = /^(dash_manifest_xml_string|dash_manifest|playlist|manifest_xml)$/;
const STREAM = /^(dash_manifest_url|manifest_url|hls_playlist_url)$/;
const DELIVERY = /^(videoDelivery\w+|video_delivery_response|if_viewer_should_use_video_delivery_response|progressive_urls|dash_manifests|dash_manifest_urls|hls_playlist_urls)$/;

const isObject = (value) => !!value && typeof value === "object";
const nameOf = (key) => key.split("(", 1)[0];
const plainJson = { get: () => null };

/** What a field points at, in the store or in place. */
function follow(value, store) {
  if (!isObject(value)) return value;
  if (Array.isArray(value.__refs)) return value.__refs.map((id) => store.get(id)).filter(isObject);
  return value.__ref ? store.get(value.__ref) : value;
}

/** `record.name`, whatever its arguments; the first that is not empty. */
function read(record, name, store) {
  if (!isObject(record)) return null;
  for (const key of Object.keys(record)) {
    if (nameOf(key) !== name) continue;
    const value = follow(record[key], store);
    if (value != null && value !== "") return value;
  }
  return null;
}
const path = (record, names, store) => names.split(".").reduce((r, name) => read(Array.isArray(r) ? r[0] : r, name, store), record);
const textAt = (record, names, store) => {
  const value = path(record, names, store);
  const text = isObject(value) ? read(value, "text", store) : value;
  return typeof text === "string" && text.trim() ? text : undefined;
};

/** Adds what `more` knows and `facts` does not. */
export function merge(facts, more) {
  if (!more) return facts;
  for (const [key, value] of Object.entries(more)) {
    if (key === "streams") facts.streams = [...new Set([...(facts.streams ?? []), ...value])];
    else if (value != null && value !== "") facts[key] ??= value;
  }
  return facts;
}

/** The addresses in a record of a video. */
function addresses(record, store, facts = {}, seen = new Set()) {
  if (!isObject(record) || seen.has(record)) return facts;
  seen.add(record);
  if (Array.isArray(record)) {
    for (const item of record) addresses(item, store, facts, seen);
    return facts;
  }
  for (const [key, value] of Object.entries(record)) {
    const name = nameOf(key);
    if (DELIVERY.test(name)) addresses(follow(value, store), store, facts, seen);
    else if (typeof value !== "string" || !value) continue;
    else if (FILE.test(name)) {
      if (/dash_mpd_debug/.test(value)) continue;
      const quality = name === "progressive_url" ? path(record, "metadata.quality", store) : /hd|"HD"/.test(key) ? "HD" : "SD";
      facts[quality === "HD" ? "hd" : "sd"] ??= value;
    } else if (MANIFEST.test(name) && value.includes("<MPD")) facts.xml ??= value;
    else if (STREAM.test(name)) merge(facts, { streams: [value] });
  }
  return facts;
}

/** `drm_info` is there for every video; only a licence address means that this one is protected. */
function isLocked(info) {
  try {
    const drm = typeof info === "string" ? JSON.parse(info) : info;
    return !!drm?.graph_api_video_license_uri || Object.keys(drm?.video_license_uri_map ?? {}).length > 0;
  } catch {
    return false;
  }
}

const firstText = (record, store, ...paths) => {
  for (const names of paths) {
    const text = textAt(record, names, store);
    if (text) return text;
  }
};
// Reels shared from Instagram belong to an InstagramUserV2, which has a username.
const ownerOf = (record, store) => firstText(record, store, "owner.name", "owner.owner_as_page.name", "video_owner.name", "owner.username", "video_owner.username");
// A post has actors and a message, a comment an author and a body, a day's stories their owner.
const authorOf = (post, store) => ownerOf(read(post, "short_form_video_context", store), store) ?? firstText(post, store, "actors.name", "author.name", "story_bucket_owner.name");
const textOf = (post, store) => firstText(post, store, "message", "comet_sections.message.story.message", "body");
const isPost = (value) => isObject(value.message) || Array.isArray(value.actors) || isObject(value.author) || isObject(value.story_bucket_owner);
const factsOfPost = (post, store) => ({ owner: authorOf(post, store), text: textOf(post, store) });

/** Everything a record of a video says. */
export function factsOf(record, store = plainJson) {
  const facts = addresses(record, store);
  const story = read(record, "creation_story", store);
  const owner = ownerOf(record, store) ?? authorOf(story, store);
  // A video's name is its title; it is empty when there is none. The others then
  // give the text of the post, or something made up: "NASA's video".
  const titles = ["video_title", "title", ...(record.__typename === "Video" ? ["name"] : [])];
  const saved = firstText(record, store, "savable_title", "title_with_fallback");
  return merge(facts, {
    live: (read(record, "is_live_streaming", store) ?? read(record, "is_live_stream", store)) || undefined,
    locked: isLocked(read(record, "drm_info", store)) || undefined,
    seconds: read(record, "playable_duration_in_ms", store) / 1000 || read(record, "length_in_second", store) || undefined,
    owner,
    title: firstText(record, store, ...titles) ?? (owner && saved && !saved.includes(owner) ? saved : undefined),
    text: textOf(story, store) ?? textAt(record, "message", store),
  });
}

/** The facts about video `id` in the site's Relay store (`environment.getStore().getSource()`). */
export function fromStore(source, id) {
  const record = source.get(id);
  if (!record) return null;
  const facts = factsOf(record, source);
  if (!facts.text || !facts.owner) {
    // Posts and comments name their video, not always the other way round:
    // client:<post>:attachments:0… { media: { __ref: <id> } }
    for (const key of source.getRecordIDs?.() ?? []) {
      const [, post] = key.match(/^client:(.+?):attachments\b/) ?? [];
      if (post && source.get(key)?.media?.__ref === id) merge(facts, factsOfPost(source.get(post), source));
    }
  }
  return facts;
}

/** The facts about video `id` anywhere in a piece of the page's JSON. */
export function fromJson(json, id) {
  const facts = {};
  const stack = [[json, null]];
  while (stack.length) {
    const [value, around] = stack.pop();
    let post = around;
    if (!Array.isArray(value)) {
      if (isPost(value)) post = value;
      if ([value.id, value.video_id, value.videoId].includes(id)) merge(facts, merge(factsOf(value), post && factsOfPost(post, plainJson)));
    }
    for (const child of Object.values(value)) if (isObject(child)) stack.push([child, post]);
  }
  return Object.keys(facts).length ? facts : null;
}

/** The JSON in a page's markup: <script type="application/json">. */
export function* jsonIn(html) {
  for (const [, text] of html.matchAll(/<script\b[^>]*\btype="application\/json"[^>]*>([\s\S]*?)<\/script>/g)) yield text;
}

/** The facts about video `id` in any of these JSON texts. Those that do not name it are not parsed. */
export function fromTexts(texts, id) {
  let facts = null;
  for (const text of texts) {
    if (!text.includes(id)) continue;
    try {
      const more = fromJson(JSON.parse(text), id);
      if (more) facts = merge(facts ?? {}, more);
    } catch {} // not JSON after all
  }
  return facts;
}

/** What the player around a <video> was given: `props` of the site's CoreVideoPlayer. */
export function fromPlayer(props) {
  const about = props.coreVideoPlayerMetaData ?? props.coreVideoPlayerProps?.coreVideoPlayerMetaData ?? {};
  const facts = {
    id: about.videoFBID ?? props.videoFBID ?? undefined,
    live: about.isLiveStreaming || undefined,
    locked: !!about.graphQLVideoDRMInfo || undefined,
  };
  for (const { data } of props.implementations) {
    if (!isObject(data)) continue;
    merge(facts, { hd: data.hdSrc, sd: data.sdSrc, xml: data.manifest, streams: data.manifestUrl ? [data.manifestUrl] : [] });
  }
  return facts;
}

/** The bracketed value that starts at `at`. */
function bracketed(text, at) {
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    const c = text[i];
    if (c === '"') while (text[++i] !== '"' && i < text.length) if (text[i] === "\\") i++;
    if (c === "{" || c === "[") depth++;
    else if ((c === "}" || c === "]") && --depth === 0) return text.slice(at, i + 1);
  }
  return "";
}

/**
 * The old player, still used on other sites (plugins/video.php). A script of
 * the page hands it everything at once: `elements` give names to the page's
 * elements by id, a VideoPlayerController names its video_element and its
 * VideoConfig, and that holds the addresses.
 */
export function fromEmbed(script, elementId) {
  for (let at = script.indexOf(".handle({"); at >= 0; at = script.indexOf(".handle({", at + 1)) {
    let page;
    try {
      page = JSON.parse(bracketed(script, at + 8));
    } catch {
      continue;
    }
    const element = page.elements?.find(([, id]) => id === elementId)?.[0];
    if (!element) continue;
    const player = page.instances?.find(([, , args]) => args?.some((arg) => arg?.video_element?.__m === element));
    const needs = player?.[1] ?? [];
    for (const [name, , args] of page.instances ?? []) {
      const config = args?.[0];
      if (!needs.includes(name) || !Array.isArray(config?.videoData)) continue;
      const about = config.videoData.find((v) => v.video_id === config.video_id) ?? config.videoData[0];
      if (!about) continue;
      const locked = !!config.graphApiVideoLicenseUri || Object.keys(config.videoLicenseUriMap ?? {}).length > 0;
      return merge({ id: about.video_id, locked: locked || undefined }, factsOf(about));
    }
  }
  return null;
}
