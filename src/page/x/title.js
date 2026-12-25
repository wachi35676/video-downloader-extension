// The name of the file: who, then what they wrote.

const LONGEST = 100;

const ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };

// Edge refuses a whole download over one of these in its name (tried in Edge
// 159): control characters, invisible ones such as the joiner inside many
// emoji, direction marks, flags made of letters. A lone half of an emoji would
// become "\uFFFD".
const REFUSED = /[\p{Cc}\p{Cf}\p{Cs}\p{Noncharacter_Code_Point}]/gu;

function tidy(text) {
  return (
    text
      .replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => ENTITIES[entity])
      .replace(/https?:\/\/[\x21-\x7e]+/g, " ") // up to the first letter that is not in addresses: Japanese goes on without a space
      .replace(/\s+/g, " ")
      .replace(/\u200D[\u2640\u2642]\uFE0F?/gu, "") // a joined emoji without its joiner: keep the person, drop the sign
      .replace(REFUSED, "")
      // What Windows does not allow, said another way.
      .replace(/(\d):(?=\d)/g, "$1.")
      .replace(/\s*[:|]\s*/g, " - ")
      .replace(/"/g, "'")
      .replace(/[\\/]/g, "-")
      .replace(/[?*<>]/g, "")
      .replace(/\s+/g, " ")
      .replace(/^[\s.~-]+|[\s.,;~-]+$/g, "")
      .replace(/^(con|prn|aux|nul|com\d|lpt\d)\s*\./i, "$1 ") // "Con.Artist" would be the console, for Windows
  );
}

// Between two words if that leaves enough, else between two letters; never
// through the middle of an emoji.
function shorten(text, longest) {
  if (text.length <= longest) return text;
  const fill = (granularity) => {
    let kept = "";
    for (const { segment } of new Intl.Segmenter(undefined, { granularity }).segment(text)) {
      if (kept.length + segment.length > longest) break;
      kept += segment;
    }
    return tidy(kept);
  };
  const words = fill("word");
  return words.length > longest / 2 ? words : fill("grapheme");
}

/** The day a post or video was made: X's numbers count from its own start, in milliseconds. */
export function dayOf(id) {
  if (!/^\d{12,19}$/.test(id)) return null;
  const made = new Date(Number((BigInt(id) >> 22n) + 1288834974657n));
  return made.toLocaleDateString("sv"); // 2026-12-25
}

/** @param {{ name?: string, text?: string, id?: string }} about */
export function titleFrom({ name, text, id }) {
  const who = tidy(name ?? "") || "X";
  const what = tidy(text ?? "") || dayOf(id) || id;
  return shorten(what ? `${who} - ${what}` : who, LONGEST);
}
