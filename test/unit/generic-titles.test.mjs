// The name of a saved file comes from the page's title without the site's name.
import assert from "node:assert/strict";
import { test } from "node:test";
import { afterHeadline, siteless, titlesFor } from "../../src/button/titles.js";
import { linesIn, linesInAddress } from "../../src/button/addresses.js";

// [the page's title, what the site calls itself, the name]
const TITLES = [
  ["Capybara Agility Training - 9GAG", ["9gag"], "Capybara Agility Training"],
  ["Ive - Liz - GIF - Imgur", ["imgur"], "Ive - Liz - GIF"],
  ['Watch "Please don\'t eat me!" | Streamable', ["streamable"], "Please don't eat me!"],
  ["Mona “talking” in “english” – @maskofthedragon on Tumblr", ["tumblr"], "Mona “talking” in “english” – @maskofthedragon"],
  ["What Is MathWorks Cloud Center? | MathWorks", ["linkedin"], "What Is MathWorks Cloud Center? | MathWorks"],
  ["A day in the life of xQc - Twitch", ["twitch"], "A day in the life of xQc"],
  ["Post by @nba.com — Bluesky", ["bluesky", "bskyapp"], "Post by @nba.com"],
  ["(12) Kneading by hand - Site", ["site"], "Kneading by hand"],
  ["(3+) Kneading by hand", ["site"], "Kneading by hand"],
  ["Christmas truce takes effect | CNN Politics", ["cnn"], "Christmas truce takes effect"],
  ["Storm hits the coast - BBC News", ["bbc"], "Storm hits the coast"],
  ["Site – Kneading by hand", ["site"], "Kneading by hand"],
  ["Kneading by hand | Baking | Site", ["site"], "Kneading by hand | Baking"],
  ["Site", ["site"], null],
  ["", ["site"], null],
  // A title that only happens to end like one.
  ["How to live on Mars", ["site"], "How to live on Mars"],
  ["AC/DC - Thunderstruck", ["site"], "AC/DC - Thunderstruck"],
  ["Episode 3: The end", ["site"], "Episode 3: The end"],
  ["【料理】パンの作り方_哔哩哔哩_bilibili", ["bilibili"], "【料理】パンの作り方"],
];
for (const [title, names, name] of TITLES) test(`${title || "(empty)"} -> ${name}`, () => assert.equal(siteless(title, names), name));

test("the site's name is what the tab's title has after the page's headline", () => {
  const cases = [
    ["Five minute bread | The Baker's Notebook", ["Five minute bread"], "The Baker's Notebook"],
    ["Storm hits the coast - The New York Times", [null, "Storm hits the coast"], "The New York Times"],
    ["Storm hits the coast", ["Storm hits the coast"], null],
    ["Bread: how to bake it in five minutes and what else you need", ["Bread"], null], // too long for a name
    ["The Baker's Notebook", ["Five minute bread"], null],
    ["", ["Five minute bread"], null],
  ];
  for (const [title, headlines, name] of cases) assert.equal(afterHeadline(title, headlines), name, title);
  assert.equal(siteless("Five minute bread | The Baker's Notebook", ["thebakersnotebook"]), "Five minute bread");
});

test("lines in labels and addresses", () => {
  const labels = { "1080p": 1080, "720p60": 720, "1920x1080": 1080, "1080 × 1920": 1080, HD: 720, "Full HD (fhd)": 1080, "4K": 2160, 480: 480, "Episode 12": 0, "2024": 2024, "": 0 };
  for (const [label, lines] of Object.entries(labels)) assert.equal(linesIn(label), lines, label);
  const addresses = {
    "https://x.example/clip_720p.mp4": 720,
    "https://x.example/1080/clip.mp4": 1080,
    "https://x.example/clip-1280x720.mp4": 720,
    "https://x.example/mp4-360p-30fp-crf28/0/17?e=1080": 360,
    "https://x.example/photo/ae5Ag7B_460sv.mp4": 0,
    "https://x.example/2026/12/clip.mp4": 0,
    "https://x.example/100%/clip_720p.mp4": 720, // a "%" that is no escape
  };
  for (const [url, lines] of Object.entries(addresses)) assert.equal(linesInAddress(url), lines, url);
});

test("the page's name: which of its headline, its og: tags and the tab's title", () => {
  const nameOf = ({ address, title, meta = {}, heads = [] }) => {
    globalThis.location = new URL(address);
    globalThis.document = {
      title,
      querySelector: (selector) => (meta[selector.match(/"([^"]+)"/)?.[1]] ? { content: meta[selector.match(/"([^"]+)"/)[1]] } : null),
      querySelectorAll: () => heads.map((textContent) => ({ textContent })),
    };
    return titlesFor(null).title;
  };
  const cases = {
    // The og: tags name the post without its joke, the headline is the joke.
    "Kneading by hand": { address: "https://site.example/p/1", title: "Kneading by hand | Site", meta: { "og:title": "Kneading by hand" }, heads: ["Kneading by hand"] },
    "Bread that knits itself together": { address: "https://www.pins.example/pin/12/", title: "Bread that knits itself together | Pins", meta: { "og:title": "Bread | Baking, Recipes" }, heads: ["Bread that knits itself together"] },
    "the cat has opinions about bread": { address: "https://www.tumblr.example/baker/77", title: "the cat has opinions about bread – @baker on Tumblr", meta: { "og:title": "Post by @baker", "og:site_name": "Tumblr" } },
    // The og: tags of the page that was here before (Twitch).
    "A day in the life of a baker": { address: "https://site.example/clip/2", title: "A day in the life of a baker - Site", meta: { "og:title": "Something else", "og:url": "https://site.example/clip/1" } },
    // The tab's title is only the site's name.
    "Five minute bread": { address: "https://site.example/p/2", title: "Site", heads: ["Five minute bread"] },
  };
  for (const [name, page] of Object.entries(cases)) assert.ok(nameOf(page).startsWith(name), `${name}: ${nameOf(page)}`);
});
