// What went wrong, for a person who wants to tell us: the last few failures,
// kept on this PC, and the text that the popup's "Copy details" makes of them.
//
// Nothing here is ever sent anywhere. Addresses can be keys to private videos,
// so of a file only its host is kept, and of a page only what leads there.

export const MOST = 5;
export const WEEK = 7 * 24 * 3_600_000;
const KEY = "failures";

const parse = (address) => {
  try {
    return new URL(address);
  } catch {
    return null;
  }
};

// Letters and digits in one long run: a key, not a word. (Facebook's names for posts look like one.)
const isKey = (run) => run.length >= 24 && /\d/.test(run) && /[a-z]/i.test(run) && !run.startsWith("pfbid");
const withoutKeys = (text) => text.replace(/[\w%=+.~-]+/g, (part) => (part.split(/[-.]/).some(isKey) ? "…" : part));

// The parts of an address after "?" that name a video or a post. All others go.
const NAMES = ["v", "story_fbid", "fbid"];

/** A page's address without anything that could let somebody in. */
export function pageOf(address) {
  const url = parse(address);
  if (!url || !/^https?:$/.test(url.protocol)) return url ? url.protocol : "";
  const named = NAMES.filter((name) => /^[\w-]{1,80}$/.test(url.searchParams.get(name) ?? "")).map((name) => `${name}=${url.searchParams.get(name)}`);
  return `${url.origin}${withoutKeys(url.pathname)}${named.length ? `?${named.join("&")}` : ""}`.slice(0, 300);
}

export const hostOf = (address) => {
  const url = parse(address);
  return !url ? "" : /^https?:$/.test(url.protocol) ? url.host : url.protocol;
};

/** An inner message, without the addresses and keys that may be in it. */
export const clean = (text) =>
  withoutKeys(String(text ?? "").replace(/\b(?:blob:)?(?:https?|wss?|data|chrome-extension):[^\s"'<>)]+/gi, (address) => hostOf(address.replace(/^blob:/i, "")) || "…"))
    .replace(/\?[^\s"']{8,}/g, "?…")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);

/** Those that are young enough, the newest first. */
export const recent = (list, now) => (Array.isArray(list) ? list : []).filter((one) => one && now - one.at < WEEK && one.at <= now + 60_000).slice(0, MOST);

export async function failures(now = Date.now()) {
  return recent((await chrome.storage.local.get(KEY))[KEY], now);
}

// One after the other: two saves may fail in the same moment.
let last = Promise.resolve();
const change = (fn) => (last = last.then(fn).catch((e) => console.warn("no report", e)));

/** Keeps a failure: { page, frame, by, given, siteError, tried, reason, why, build, id }. */
export const remember = (failure, now = Date.now()) =>
  change(async () => {
    const others = (await failures(now)).filter((one) => one.id !== failure.id); // noted before the worker was stopped
    await chrome.storage.local.set({ [KEY]: [{ at: now, ...failure }, ...others].slice(0, MOST) });
  });

/** What is older than a week goes, whether or not anybody looks. */
export const tidy = (now = Date.now()) =>
  change(async () => {
    const { [KEY]: list } = await chrome.storage.local.get(KEY);
    if (!list) return;
    const left = recent(list, now);
    if (left.length < list.length) await chrome.storage.local.set({ [KEY]: left });
  });

export const optionOf = ({ kind, url }) => [kind, hostOf(url)].filter(Boolean).join(" ");

const count = (options) => [...Map.groupBy(options, (one) => one)].map(([one, all]) => (all.length > 1 ? `${one} ×${all.length}` : one)).join(", ");

// "refused: refused (HTTP 403)" says the reason twice more.
function why(reason, detail = "") {
  let said = detail.startsWith(`${reason}: `) ? detail.slice(reason.length + 2) : detail;
  if (said.startsWith(`${reason} (`)) said = said.slice(reason.length + 2, -1);
  return said && said !== reason ? ` (${said})` : "";
}

/**
 * The text to copy. In English, whatever the browser speaks: it is for us.
 * @param about    { version, build, edge }
 * @param failures of remember()
 * @param nothing  a page without a video that can be saved: { page, frames, videos, streams }
 */
export function reportText({ version, build, edge }, failures, nothing = null, now = Date.now()) {
  const time = (at) => new Date(at).toISOString().replace(/\.\d+Z$/, "Z");
  const lines = [`Video Downloader ${version}, build ${build}`, `Edge ${edge}`, `Copied ${time(now)}`];
  if (nothing) {
    const { page, frames, videos, streams } = nothing;
    lines.push("", "No video found", `Page: ${page}`);
    if (frames.length) lines.push(`Frames: ${count(frames)}`);
    lines.push(`Players: ${videos.length ? count(videos) : "none"}`, `Loaded by the tab: ${streams.length ? count(streams) : "nothing"}`);
  }
  for (const one of failures) {
    lines.push("", `Failed ${time(one.at)}${one.by === "popup" ? ", from the popup" : ""}`, `Page: ${one.page}`);
    if (one.frame) lines.push(`Frame: ${one.frame}`);
    if (one.build && one.build !== build) lines.push(`Build then: ${one.build}`);
    if (one.by !== "popup") lines.push(`The site's script: ${one.given?.length ? count(one.given) : "nothing"}${one.siteError ? ` (${one.siteError})` : ""}`);
    lines.push("Tried:", ...(one.tried?.length ? one.tried.map(({ option, reason, detail }, i) => `  ${i + 1}. ${option}: ${reason}${why(reason, detail)}`) : ["  nothing"]));
    lines.push(`Reason: ${[one.reason, one.why].filter(Boolean).join(", ")}`);
  }
  return `${lines.join("\n")}\n`;
}
