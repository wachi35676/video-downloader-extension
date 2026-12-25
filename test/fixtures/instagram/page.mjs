// A page just big enough for the resolver: one <video>, the components above
// it, and whatever else a test says is there. The .json files next to this are
// real replies and stores of the site, trimmed (see each test).

import fs from "node:fs";
import path from "node:path";

export const fixture = (name) => JSON.parse(fs.readFileSync(path.join(import.meta.dirname, `${name}.json`), "utf8"));

/** The first object in `json` that has `key`, and its value there. */
export function dig(json, key) {
  if (!json || typeof json !== "object") return undefined;
  if (key in json) return json[key];
  for (const value of Object.values(json)) {
    const found = dig(value, key);
    if (found !== undefined) return found;
  }
  return undefined;
}

export const relay = (records) => ({ getStore: () => ({ getSource: () => ({ get: (id) => records[id], getRecordIDs: () => Object.keys(records) }) }) });
export const redux = (state) => ({ getState: () => state });

/** What Meta's player is given for `media`, on two levels as on the site. */
export function player(media, { oz = true } = {}) {
  const files = { hdSrc: media.video_versions?.[0].url ?? null, hdSrcPreferred: true, mediaStream: null, sdSrc: media.video_versions?.[1].url ?? null };
  const implementations = [
    ...(oz ? [{ typename: "VideoPlayerOzImplementation", data: { manifest: media.video_dash_manifest, manifestUrl: null, minQualityPreference: null } }] : []),
    { typename: "VideoPlayerProgressiveImplementation", data: files },
  ];
  const coreVideoPlayerMetaData = { videoFBID: media.pk, subOrigin: "inline" };
  return [{ coreVideoPlayerMetaData }, { implementation: implementations[0] }, { coreVideoPlayerMetaData, implementations }];
}

/**
 * Puts the page in place and returns its <video>.
 * @param {object} options
 * @param {object[]} [options.above] props of the components above the element, the closest first
 * @param {string} [options.link] where the link around the video goes
 * @param {string[]} [options.article] the links in the article around it
 */
export function page({ address = "https://www.instagram.com/", src = "blob:https://www.instagram.com/1", duration = NaN, above = [], scripts = [], cookie = "", link, article, top = 60 }) {
  const texts = scripts.map((json) => ({ textContent: JSON.stringify(json) }));
  Object.assign(globalThis, {
    location: new URL(address),
    innerHeight: 900,
    document: { cookie, querySelectorAll: (what) => (what.startsWith("script") ? texts : []) },
  });
  const anchors = (article ?? []).map((href) => ({ href: new URL(href, address).href }));
  const video = {
    currentSrc: src,
    duration,
    parentElement: null,
    parentNode: null,
    getBoundingClientRect: () => ({ top, bottom: top + 700 }),
    closest: (what) => (what === "article" ? article && { querySelectorAll: () => anchors } : link && { href: new URL(link, address).href }) ?? null,
  };
  const root = {};
  const fibers = [{ stateNode: video, memoizedProps: {} }, ...above.map((memoizedProps) => ({ stateNode: null, memoizedProps })), { stateNode: root, memoizedProps: null }];
  fibers.forEach((fiber, i) => Object.assign(fiber, { return: fibers[i + 1] ?? null, child: fibers[i - 1] ?? null, sibling: null, alternate: null }));
  root.current = fibers.at(-1);
  video.__reactFiber$x = fibers[0];
  return video;
}
