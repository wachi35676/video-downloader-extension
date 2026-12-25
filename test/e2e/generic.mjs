// Every way an unknown site can play a video, each on a page of its own: point
// at it, click, and check that the saved file is the clicked film — or that
// the button says for the right reason that there is none.
//
//   node test/e2e/generic.mjs               all cases
//   node test/e2e/generic.mjs twins odd     the cases of some pages
//   node test/e2e/generic.mjs --answer …    only what would be offered, saving nothing (fast)
//   node test/e2e/generic.mjs --serve 8098  only the site, to look at by hand

import fs from "node:fs";
import path from "node:path";
import { probe, start } from "../kit.mjs";
import { CLIPS, compare, openPage, recognise, serve, until } from "./generic-site.mjs";

// page[?variant], the video's selector (in any frame), and what is expected:
//   clip, lines    this film in this size ("film" is the only one with two)
//   name           the file's name
//   why            the message instead of a file
//   kind           what the first option has to be, where that is the point
//   quiet          no request for this path after the click
const CASES = [
  ["sources", "video", { clip: "film", lines: 720, name: "Five minute bread" }],
  ["settings", "#a", { clip: "film", lines: 720 }],
  ["settings", "#b", { clip: "green", name: "Settings in attributes" }],
  ["settings", "#c", { clip: "red" }],
  ["blob", "#a", { clip: "film", kind: "file", quiet: "/m/film" }],
  ["blob", "#b", { clip: "red", kind: "file" }],
  ["blob", "#c", { clip: "green" }],
  ["camera", "video", { why: "seenCamera" }],
  ["handle", "video", { clip: "red" }],

  ["several", "#a", { clip: "film" }],
  ["several", "#b", { clip: "red" }],
  ["several", "#c", { clip: "advert" }],
  ["twins", "#b", { why: "seenUnsure" }],
  ["twins?told", "#a", { clip: "red" }],
  ["twins?told", "#b", { clip: "green" }],
  ["twins?told", "#c", { clip: "blue" }],
  ["twins?turns", "#a", { clip: "red" }],
  ["twins?turns", "#b", { clip: "green" }],
  ["twins?turns", "#c", { clip: "blue" }],
  ["twins?shapes", "#a", { clip: "red" }],
  ["twins?shapes", "#b", { clip: "tall" }],
  ["early", "video", { clip: "film" }],
  ["variant", "video", { clip: "film", lines: 720 }],
  ["advert", "#film", { clip: "film" }],
  ["advert?advert", "#film", { clip: "advert" }],
  ["advert?over", "#advert", { clip: "advert" }],
  ["next", "video", { clip: "green", name: "The green one" }],
  ["next?back", "video", { clip: "red", name: "The red one" }],
  ["frames?other", "#a video", { clip: "red", name: "Kneading by hand" }],
  ["frames?other", "#b video", { clip: "green", name: "Two hours later" }],
  ["parent?other", "iframe video", { clip: "film", name: "Fetched by the page around it" }],
  ["service", "video", { clip: "film" }],
  ["service?file", "video", { clip: "film", kind: "page" }],
  ["service?manifest", "video", { clip: "film" }],
  ["odd?type", "video", { clip: "film" }],
  ["odd?plain", "video", { clip: "film" }],
  ["odd?text", "video", { clip: "film" }],
  ["odd?base64", "video", { clip: "film" }],
  ["odd?dash", "video", { clip: "film" }],
  ["tokens", "video", { clip: "film" }],
  ["tokens?once", "video", { clip: "film" }],
  ["native", "video", { clip: "film", kind: "stream" }],
  ["native?av1", "video", { clip: "film", lines: 720 }],
  ["dash", "video", { clip: "film" }],
  ["live", "#a", { live: "/live/red/master.m3u8" }],
  ["live", "#b", { clip: "film" }],

  ["ranges", "#a", { clip: "film", kind: "media" }],
  ["ranges", "#b", { clip: "red" }],
  ["ranges", "#c", { clip: "green" }],
  ["pieces", "video", { why: "seenPieces" }],

  ["idle", "#a", { clip: "red" }],
  ["idle", "#b", { clip: "film", lines: 720 }],
  ["idle", "#c", { why: "seenNotStarted" }],
  ["previews", "#a", { clip: "tiny", name: "Sunrise in the mountains" }],
  ["previews", "#b", { clip: "advert", name: "Night train to Vienna" }],
  ["previews", "#c", { clip: "film", name: "Our films" }],
  ["locked", "#a", { why: "seenProtected" }],
  ["locked", "#b", { why: "seenProtected" }],
  ["shadow", "bench-player video", { clip: "film" }],
  ["shadow", "#other", { clip: "red" }],
];

// Without a file: do the addresses lead to the right film?
function leads(expected, seen) {
  const wrong = [];
  const { clip, lines, kind, name } = expected;
  const [first] = seen?.options ?? [];
  if (!first) return [`nothing (${seen?.why})`];
  if (kind && first.kind !== kind) wrong.push(`first option: ${first.kind}`);
  const to = (o) => [o.url, ...(o.candidates ?? []), ...Object.values(o.texts ?? {})].join(" ");
  const others = Object.keys(CLIPS).filter((c) => c !== clip);
  const leadsTo = (o, c) => new RegExp(`/${c}([-./]|$)`, "m").test(to(o));
  if (!first.url.startsWith("blob:") && !leadsTo(first, clip)) wrong.push(`leads to ${first.url}`);
  for (const o of seen.options) for (const c of others) if (leadsTo(o, c)) wrong.push(`offers ${c}: ${o.url}`);
  if (lines && (first.lines ?? first.height) !== lines) wrong.push(`${first.lines ?? first.height} lines`);
  if (name && seen.title !== name) wrong.push(`title: ${seen.title}`);
  return wrong;
}

function verdict(expected, { file, state, seen }) {
  const wrong = [];
  const { clip, lines, name, why, kind, live } = expected;
  if (why) {
    if (file) wrong.push("a file was saved");
    if (seen?.why !== why) wrong.push(`said ${seen?.why}`);
    if (state && state !== "failed") wrong.push(`button: ${state}`);
    return wrong;
  }
  if (live) {
    const [first] = seen?.options ?? [];
    if (!first?.url.endsWith(live) || !first.live) wrong.push(`offered ${JSON.stringify(first)}`);
    return wrong;
  }
  if (kind && seen?.options[0]?.kind !== kind) wrong.push(`first option: ${seen?.options[0]?.kind}`);
  if (!file) return [...wrong, `no file (${state}, ${seen?.why})`];
  wrong.push(...compare(file, clip, lines));
  if (name && file.name !== `${name}.mp4`) wrong.push(`name: ${file.name}`);
  return wrong;
}

// --- Driving ---------------------------------------------------------------------------

/** A video by selector, in whichever frame; "#a video" also means: the video inside the frame #a. */
async function locate(t, selector) {
  const [outer, inner] = selector.split(" ");
  let frame = t.page.mainFrame();
  let handle = await frame.$(selector);
  if (!handle && inner) {
    frame = await (await frame.$(outer))?.contentFrame();
    handle = await frame?.$(inner);
  }
  if (!handle) return null;
  await handle.scrollIntoViewIfNeeded().catch(() => {});
  const box = await handle.boundingBox();
  return box && { ...box, frame, duration: await handle.evaluate((v) => v.duration) };
}

async function click(t, selector) {
  const video = await locate(t, selector);
  if (!video) return { error: `no ${selector}` };
  const button = await until(async () => (await t.point(video), t.button()), 10_000, 300);
  if (!button) return { error: "no button" };
  for (const f of fs.readdirSync(t.downloads)) fs.rmSync(path.join(t.downloads, f), { force: true });
  await t.worker.evaluate(() => (globalThis.lastSeen = null));
  const from = Date.now();
  await t.page.mouse.move(button.x + button.width / 2, button.y + button.height / 2, { steps: 4 });
  await t.page.mouse.down();
  await t.page.mouse.up();
  const seen = () => t.worker.evaluate(() => globalThis.lastSeen);
  return { from, seen };
}

/** Clicks and waits for the file, or for the button to give up. */
async function save(t, selector, answerOnly) {
  const { error, from, seen } = await click(t, selector);
  if (error) return { error };
  if (answerOnly) return { from, seen: await until(seen, 60_000), took: (Date.now() - from) / 1000 };
  const state = await until(async () => {
    const s = (await t.button())?.state;
    return ["done", "failed"].includes(s) && s;
  }, 120_000);
  const file = state === "done" ? await until(() => t.files()[0], 5000) : t.files()[0];
  const found = file && path.join(t.downloads, file);
  return { from, state, took: (Date.now() - from) / 1000, seen: await seen(), file: found ? { ...probe(found), ...recognise(found) } : null };
}

const args = process.argv.slice(2);
if (args[0] === "--serve") {
  console.log((await serve(Number(args[1]) || 8098)).url);
} else {
  const answer = args[0] === "--answer" && !!args.shift();
  const cases = CASES.filter(([name]) => !args.length || args.some((a) => (a.includes("?") ? name === a : name.split("?")[0] === a)));
  const site = await serve();
  const other = await serve();
  const t = await start("generic", { size: "1360,1300", fresh: true });
  let bad = 0;
  let opened = null;
  try {
    if (answer) {
      await t.worker.evaluate(() => {
        const no = () => Promise.reject(new Error("only the answer is wanted"));
        chrome.downloads.download = no;
        chrome.offscreen.createDocument = no;
      });
    }
    for (const [name, selector, expected] of cases) {
      const label = `${name} ${selector}`.padEnd(30);
      try {
        // Several videos of one page: opened once, as somebody would who saves them all.
        if (opened !== name) await openPage(t, site, other, name);
        opened = name;
        const got = await save(t, selector, answer || expected.live);
        const wrong = got.error ? [got.error] : answer && expected.clip ? leads(expected, got.seen) : verdict(expected, got);
        const again = expected.quiet ? [...site.hits, ...other.hits].filter((h) => h.time >= got.from && h.path.startsWith(expected.quiet)) : [];
        if (again.length) wrong.push(`asked again for ${again[0].path}`);
        if (wrong.length) bad++;
        const first = got.seen?.options?.[0];
        const what = got.file ? `${got.file.name}, ${got.file.seconds} s, ${got.file.video}` : first ? `${first.kind} ${first.url}` : got.seen?.why;
        console.log(wrong.length ? "FAIL" : "ok  ", label, `${(got.took ?? 0).toFixed(1)} s`.padStart(7), wrong.length ? wrong.join("; ") : what);
        if (wrong.length) {
          console.log("     ", JSON.stringify((got.seen?.options ?? []).map(({ texts, ...o }) => ({ ...o, ...(texts && { texts: Object.keys(texts).length }) }))));
          await t.shot(`fail-${name.replace(/\W/g, "-")}`);
        }
        if (expected.live) opened = null;
      } catch (e) {
        bad++;
        opened = null;
        console.log("FAIL", label, String(e.message).split("\n")[0]);
      }
      for (const line of t.logs.splice(0)) if (/error/i.test(line)) console.log("      ", line.slice(0, 300));
    }
  } finally {
    await t.close();
    await site.close();
    await other.close();
  }
  console.log(`${cases.length - bad} of ${cases.length} as expected`);
  process.exit(bad ? 1 : 0);
}
