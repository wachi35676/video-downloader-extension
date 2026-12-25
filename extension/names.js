// A page's text -> a file name that Windows, Edge and chat apps take as it is.
//
// chrome.downloads refuses a whole download ("Invalid filename") for things
// that are ordinary in a caption: the invisible joiners inside emoji and inside
// Urdu or Persian words, "~", a dot or space in front, device names like CON.
// Other things it takes and spoils: half an emoji ends up as three "�", and "/"
// makes a folder. All of it measured in Edge 159; test/e2e/save.mjs has the
// installed Edge save a file under each awkward name.

// Long enough to recognise a clip by, short enough for any folder. Phones and
// Linux count bytes and stop at 255: an Urdu letter takes two, an emoji four.
const MAX_LENGTH = 100;
const MAX_BYTES = 200;

const MEDIA_EXTENSION = /\.(mp4|m4v|m4s|m4a|webm|mov|mkv|ogv|avi|wmv|flv|ts|mpe?g|3gp|m3u8|mpd|gif)$/i;
// "clip.exe.mp4" is harmless, but it looks like a trick, and mail and chat
// programs treat it as one.
const PROGRAM_EXTENSION = /\.(?=(exe|scr|bat|cmd|msi|msix|ps1|vbs|vbe|js|jse|wsf|hta|jar|lnk|pif|reg|cpl|url|scf)$)/i;
// Windows keeps these names for devices, whatever follows the first dot.
const DEVICE = /^(con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?=\s*(\.|$))/i;

const LEADING = /^[\s.,;:_|\-–—·•]+/u;
// Also what a cut leaves behind: an open bracket, the "#" of a lost hashtag.
const TRAILING = /([\s.,;:_|\-–—·•([{]|(?<=^|[\s([{])['‘“«#@&])+$/u;

const words = new Intl.Segmenter(undefined, { granularity: "word" });
const characters = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const encoder = new TextEncoder();
const fits = (text) => text.length <= MAX_LENGTH && encoder.encode(text).length <= MAX_BYTES;

function take(segmenter, text) {
  let out = "";
  for (const { segment } of segmenter.segment(text)) {
    if (!fits(out + segment)) break;
    out += segment;
  }
  return out;
}

// Cuts between words, in any script; inside one only when a single word fills
// most of the name. Never through an emoji or a letter with its accents.
function shorten(text) {
  if (fits(text)) return text;
  const whole = take(words, text);
  return whole.length >= MAX_LENGTH / 3 ? whole : take(characters, text);
}

const trim = (text) => text.replace(LEADING, "").replace(TRAILING, "");

/** The name without its extension. Never empty, never too long, never a path. */
export function sanitize(text) {
  let name = String(text ?? "")
    .slice(0, 2000)
    .toWellFormed() // half an emoji becomes U+FFFD, which goes below
    .normalize("NFC")
    .replace(/\bhttps?:\/\/\S+/gi, " ") // links say nothing in a file name
    // The joiner between two Urdu or Persian letters keeps them apart: a space does too.
    .replace(/(?<=\p{Script=Arabic}\p{M}*)\u200c+(?=\p{Script=Arabic})/gu, " ")
    // Invisible characters (text direction, joiners, tags), private ones (icon
    // fonts), and the "something was here" signs.
    .replace(/[\p{Cf}\p{Co}\p{Noncharacter_Code_Point}\ufffc\ufffd]/gu, "")
    // Line breaks, every kind of space, and letters that draw nothing.
    .replace(/[\s\p{Cc}\p{Z}\u115f\u1160\u2800\u3164\uffa0]+/gu, " ")
    .replace(/"/g, "'")
    .replace(/<3/g, "♥")
    .replace(/(?<=\d):(?=\d)/g, ".") // 10:30
    .replace(/:(?= )/g, " -") // Part one: the start
    .replace(/(?<=[\p{L}\p{N}])[\\/|:~](?=[\p{L}\p{N}])/gu, "-") // and/or, 10~20
    .replace(/[\\/|]/g, " - ")
    .replace(/[*?<>:~]/g, "")
    .replace(/ +/g, " ")
    .replace(/( [-–—])+(?= [-–—] )/g, "");
  name = trim(name).replace(MEDIA_EXTENSION, "").replace(PROGRAM_EXTENSION, " ");
  name = trim(shorten(trim(name)));
  if (DEVICE.test(name)) name = `_${name}`;
  return name || "video";
}

const SITES = { x: "X", instagram: "Instagram", threads: "Threads", youtube: "YouTube", facebook: "Facebook", tiktok: "TikTok", reddit: "Reddit" };

/**
 * A name nothing can object to, for when the browser refuses the good one:
 * "X video 2136273221947367699", or "example.com video 2026-12-25 14.30.05".
 */
export function plainName(id, pageUrl, now = new Date()) {
  const [, site, own] = /^([a-z]{1,20}):([\w-]{1,60})$/i.exec(id ?? "") ?? [];
  if (own) return `${SITES[site.toLowerCase()] ?? site} video ${own}`;
  let host = "";
  try {
    host = new URL(pageUrl).hostname.replace(/^www\./, "").replace(/[^a-z0-9.-]/gi, "");
  } catch {}
  const two = (n) => String(n).padStart(2, "0");
  const day = [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate())].join("-");
  const time = [two(now.getHours()), two(now.getMinutes()), two(now.getSeconds())].join(".");
  return `${host ? `${host.slice(0, 60)} ` : ""}video ${day} ${time}`;
}
