import assert from "node:assert/strict";
import { test } from "node:test";
import { plainName, sanitize } from "../../extension/names.js";

const ZWJ = "\u200d";
const ZWNJ = "\u200c";
const check = (cases) => {
  for (const [text, name] of cases) assert.equal(sanitize(text), name, JSON.stringify(text));
};

// What Edge 159 refuses or spoils (measured), as one rule every name must pass.
const REFUSED = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Noncharacter_Code_Point}\ufffd"*/:<>?\\|~]|^[\s.]|[\s.]$|^(con|prn|aux|nul|clock\$|com\d|lpt\d)(\.|$)/iu;
const acceptable = (name) => {
  assert.doesNotMatch(name, REFUSED);
  assert.ok(name.length > 0 && name.length <= 101, `${name.length} long: ${name}`);
  assert.ok(new TextEncoder().encode(name).length <= 201, `too many bytes: ${name}`);
};

test("ordinary titles stay as they are", () => {
  check([
    ["NBA - Steph from the logo", "NBA - Steph from the logo"],
    ["Bun (@bunjavascript) • Reel", "Bun (@bunjavascript) • Reel"],
    ["C++ in 100 Seconds", "C++ in 100 Seconds"],
    ["18+", "18+"],
    ["He said 'hello'", "He said 'hello'"],
    ["Wow!!! #cats #funny", "Wow!!! #cats #funny"],
    ["50€ & more; really", "50€ & more; really"],
    ["日本語のタイトル：テスト", "日本語のタイトル：テスト"],
  ]);
});

test("characters Windows does not allow are replaced so that the name still reads well", () => {
  check([
    ['She said "hello"', "She said 'hello'"],
    ["Part one: the start", "Part one - the start"],
    ["Live at 10:30", "Live at 10.30"],
    ["and/or", "and-or"],
    ["24/7 | News", "24-7 - News"],
    ["a \\ b", "a - b"],
    ["a // b", "a - b"],
    ["Who? What? *Where*", "Who What Where"],
    ["I <3 you", "I ♥ you"],
    ["A -> B", "A - B"],
    ["10~20 min", "10-20 min"],
    ["so cute~ look", "so cute look"],
    ["~hi~", "hi"],
    ["re:zero", "re-zero"],
    ["Title:", "Title"],
    ["done :)", "done )"],
  ]);
});

test("links are left out", () => {
  check([
    ["Steph from the logo https://t.co/AbC123", "Steph from the logo"],
    ["Look http://example.com/a?b=c now", "Look now"],
    ["https://t.co/AbC123", "video"],
  ]);
});

test("no folder and no way out of the folder", () => {
  check([
    ["../../Startup/evil", "Startup-evil"],
    ["..\\..\\evil", "evil"],
    ["C:\\Windows\\System32\\x", "C - Windows-System32-x"],
    ["/etc/passwd", "etc-passwd"],
    ["a/b/c.mp4", "a-b-c"],
  ]);
  for (const text of ["a/../b", "./x", "..", "/", "\\\\server\\share\\x"]) acceptable(sanitize(text));
});

test("spaces and dots at the ends, line breaks, every kind of space", () => {
  check([
    ["  wait for it...  ", "wait for it"],
    [".hidden", "hidden"],
    ["first line\nsecond\t\tline\r\n", "first line second line"],
    ["a\u00a0b\u3000c\u2028d\u0085e", "a b c d e"],
    ["a \u200b b", "a b"],
  ]);
});

test("nothing left: a name all the same", () => {
  for (const text of ["", " ", "...", null, undefined, "???", "\u202e\u202c", "/", "~", "\u3164", "\u2800\u2800", "\ud83d", "#"]) assert.equal(sanitize(text), "video", JSON.stringify(text));
});

test("names of devices", () => {
  check([
    ["CON", "_CON"],
    ["con", "_con"],
    ["nul", "_nul"],
    ["Aux.live.set", "_Aux.live.set"],
    ["COM1", "_COM1"],
    ["LPT9.x", "_LPT9.x"],
    ["Con Air", "Con Air"],
    ["Console", "Console"],
    ["Nullify", "Nullify"],
  ]);
});

test("the extension comes from the file, not from the title", () => {
  check([
    ["holiday.mp4", "holiday"],
    ["holiday.MOV", "holiday"],
    ["setup.exe", "setup exe"],
    ["clip.mp4.exe", "clip.mp4 exe"],
    ["Version 2.5", "Version 2.5"],
    ["by example.com", "by example.com"],
  ]);
});

test("invisible characters go, emoji stay whole", () => {
  check([
    ["a\u200eb\u200fc\u202ad\u202be\u202cf\u202dg\u202eh\u2066i\u2069j", "abcdefghij"],
    ["a\u2060b\ufeffc\u00add", "abcd"],
    [`❤️${ZWJ}🩹 healing`, "❤️🩹 healing"],
    [`family 👨${ZWJ}👩${ZWJ}👧`, "family 👨👩👧"],
    ["👍🏽 ok 🇵🇰", "👍🏽 ok 🇵🇰"],
    ["England \u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}", "England 🏴"],
    ["half \ud83d", "half"],
    ["\ude00 other half", "other half"],
    ["apple \uf8ff logo", "apple logo"],
    ["x\ufffcy\ufdd0z\uffff", "xyz"],
  ]);
});

test("Urdu and Persian captions", () => {
  check([
    ["کراچی میں آج موسلادھار بارش، سڑکیں ڈوب گئیں 🌧️", "کراچی میں آج موسلادھار بارش، سڑکیں ڈوب گئیں 🌧️"],
    // The joiner keeps two letters apart that would otherwise join.
    [`خوب${ZWNJ}صورت شام کا منظر`, "خوب صورت شام کا منظر"],
    [`یہ بات بے${ZWNJ}شک سچ ہے`, "یہ بات بے شک سچ ہے"],
    [`می${ZWNJ}خواهم برم خونه 😂`, "می خواهم برم خونه 😂"],
    [`کتاب\u064f${ZWNJ}ها`, "کتاب\u064f ها"], // after a vowel sign
    // Direction marks that X and Facebook put around mixed text.
    ["\u200fوزیراعظم کا قوم سے خطاب\u200e | مکمل ویڈیو", "وزیراعظم کا قوم سے خطاب - مکمل ویڈیو"],
    ["\u2067پاکستان زندہ باد\u2069 🇵🇰 #Pakistan", "پاکستان زندہ باد 🇵🇰 #Pakistan"],
    ["کیا آپ نے یہ دیکھا؟!", "کیا آپ نے یہ دیکھا؟!"],
    ["Geo News: لاہور میں دھند، پروازیں منسوخ۔", "Geo News - لاہور میں دھند، پروازیں منسوخ۔"],
    ["ٹریلر: مولا جٹ (2022)", "ٹریلر - مولا جٹ (2022)"],
  ]);
});

test("a joiner in other scripts simply goes", () => {
  check([
    [`Auf${ZWNJ}lage`, "Auflage"],
    [`x${ZWNJ}`, "x"],
  ]);
});

test("long text is cut between words, in any script", () => {
  const english = "Watch this incredible buzzer beater from half court that nobody in the arena could believe, not even the players on the bench who had already started to leave";
  const cut = sanitize(english);
  assert.ok(cut.length > 80 && cut.length <= 100, cut);
  assert.ok(english.startsWith(cut) && /[\s,]/.test(english[cut.length]), cut);

  const urdu = "آج کی اس ویڈیو میں ہم آپ کو دکھائیں گے کہ گھر پر آسان طریقے سے بریانی کیسے بنائی جاتی ہے، تمام اجزاء کی تفصیل نیچے دی گئی ہے، ویڈیو پسند آئے تو اپنے دوستوں کے ساتھ ضرور شیئر کریں";
  const short = sanitize(urdu);
  assert.ok(short.length > 60, short);
  assert.ok(urdu.startsWith(short) && /[\s،]/.test(urdu[short.length]), short);
  acceptable(short);

  const thai = "วันนี้เราจะมาทำอาหารไทยง่ายๆที่บ้านกันนะคะทุกคนมาดูกันเลยว่าต้องใช้วัตถุดิบอะไรบ้างและมีขั้นตอนอย่างไร".repeat(2);
  acceptable(sanitize(thai));
  assert.ok(thai.startsWith(sanitize(thai)));
});

test("one endless word is cut too, never through a character", () => {
  assert.equal(sanitize("x".repeat(500)), "x".repeat(100));
  assert.equal(sanitize("😀".repeat(200)), "😀".repeat(50)); // 200 bytes
  assert.equal(sanitize("🇵🇰".repeat(200)), "🇵🇰".repeat(25));
  assert.equal(sanitize("e\u0301".repeat(300)), "é".repeat(100));
  assert.equal(sanitize(`${"👨‍👩‍👧".repeat(100)}`), "👨👩👧".repeat(16) + "👨👩");
  const stacked = `a${"\u0335".repeat(400)}`; // one letter under 400 strokes
  assert.equal(sanitize(stacked), "video");
});

test("a cut leaves no loose ends", () => {
  const name = sanitize(`${"word ".repeat(19)}(#football and more words after that`);
  assert.doesNotMatch(name, /[\s(#]$/);
  acceptable(name);
});

test("whatever a page says, the browser can take the name", () => {
  // Random mixtures of the awkward characters, always the same ones.
  let seed = 7;
  const random = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const parts = ["a", "Con", "con", "nul", ".", "..", " ", "/", "\\", ":", "*", "?", '"', "<", ">", "|", "~", "%", "#", "\n", "\0", "\x7f", "\u0085", ZWJ, ZWNJ, "\u202e", "\ufeff", "\u00ad", "\ud83d", "\ude00", "😀", "👨‍👩‍👧", "🇵🇰", "ک", "ا", "،", "漢字", "é", "e\u0301", "\ufdd0", "\uf8ff", "https://t.co/x ", ".mp4", ".exe", "-", "_", "word", "\u3164", "\u{e0067}"];
  for (let i = 0; i < 20_000; i++) {
    const text = Array.from({ length: 1 + random(i % 50 === 0 ? 300 : 12) }, () => parts[random(parts.length)]).join("");
    acceptable(sanitize(text));
  }
});

test("huge text does not take long", () => {
  const from = performance.now();
  sanitize("lorem ipsum ".repeat(1_000_000));
  sanitize("-".repeat(5_000_000));
  sanitize(" - ".repeat(500_000));
  assert.ok(performance.now() - from < 500);
});

test("the plain name", () => {
  assert.equal(plainName("x:2136273221947367699"), "X video 2136273221947367699");
  assert.equal(plainName("instagram:DGXyz_-1a"), "Instagram video DGXyz_-1a");
  assert.equal(plainName("vimeo:12345"), "vimeo video 12345");
  const at = new Date(2026, 11, 25, 14, 3, 5);
  assert.equal(plainName(null, "https://www.example.com/watch?v=1", at), "example.com video 2026-12-25 14.03.05");
  assert.equal(plainName("x:../../evil", "http://[::1]:80/", at), "1 video 2026-12-25 14.03.05");
  assert.equal(plainName(undefined, "about:blank", at), "video 2026-12-25 14.03.05");
  for (const id of ["x:1", "con:1", null]) acceptable(plainName(id, "https://xn--bcher-kva.example/", at));
});
