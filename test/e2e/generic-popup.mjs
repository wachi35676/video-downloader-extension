// The toolbar popup on the pages of generic.mjs: what it lists, and whether a
// press on its button saves that very film.
//
//   node test/e2e/generic-popup.mjs                all pages
//   node test/e2e/generic-popup.mjs twins blob     some

import fs from "node:fs";
import path from "node:path";
import { probe, start } from "../kit.mjs";
import { compare, openPage, recognise, serve, until, wait } from "./generic-site.mjs";

// For each page the entries in the order of the list. Checked is what is given:
//   title, note            as shown
//   tags                   among those shown
//   qualities              the choices, best first
//   buttons                how many; 0: none that can be pressed
//   saves, lines, choose   pressed with this quality, it saves this clip
const PAGES = {
  sources: [{ title: "Five minute bread", tags: ["MP4", "0:16"], qualities: "720p, Audio only", saves: "film", lines: 720 }],
  several: [
    { title: "Three films (1)", tags: ["HLS", "0:16", "Playing"], qualities: "720p, 360p, Audio only", choose: "360", saves: "film", lines: 360 },
    { title: "Three films (2)", tags: ["HLS", "0:10"], saves: "red" },
    { title: "Three films (3)", tags: ["HLS", "0:05"], saves: "advert" },
  ],
  // Nobody can tell which is whose, but there are three to choose from.
  twins: [{ tags: ["HLS", "0:10"] }, { tags: ["HLS", "0:10"] }, { tags: ["HLS", "0:10"] }],
  blob: [{ tags: ["MP4", "0:16"], qualities: "720p", saves: "film", lines: 720 }, { tags: ["MP4", "0:10"] }, { tags: ["MP4", "0:10"] }],
  next: [{ title: "The green one", tags: ["HLS", "0:10"], saves: "green" }],
  "frames?other": [
    { title: "Kneading by hand", tags: ["HLS", "0:10"], saves: "red" },
    { title: "Two hours later", tags: ["HLS", "0:10"], saves: "green" },
  ],
  "service?file": [{ title: "Everything through a service worker", tags: ["0:16"], saves: "film", lines: 720 }],
  "odd?base64": [{ title: "Manifests in disguise", tags: ["HLS", "0:16"], qualities: "720p, 360p, Audio only", saves: "film", lines: 720 }],
  dash: [{ title: "DASH, next to an HLS twin", tags: ["0:16"], saves: "film", lines: 720 }],
  live: [{ tags: ["LIVE"], buttons: 2 }, { tags: ["HLS", "0:16"], buttons: 1 }],
  previews: [{ title: "Our films", tags: ["HLS", "0:16"] }],
  locked: [
    { note: "This video is protected", buttons: 0 },
    { note: "This video is protected", buttons: 0 },
  ],
  camera: [{ note: "This is a camera or a call, not a video", buttons: 0 }],
};

const names = process.argv.slice(2);
const pages = Object.entries(PAGES).filter(([name]) => !names.length || names.some((n) => n === name || n === name.split("?")[0]));
const site = await serve();
const other = await serve();
const t = await start("generic-popup", { size: "1360,1300", fresh: true });
let bad = 0;

// The popup in a tab of its own, behind the page (see ?tabId= in popup.js).
async function popupFor(url) {
  const opened = t.ctx.waitForEvent("page");
  await t.worker.evaluate(async (at) => {
    const [tab] = (await chrome.tabs.query({})).filter((x) => x.url === at);
    await chrome.tabs.create({ url: chrome.runtime.getURL(`popup.html?tabId=${tab.id}`), active: false });
  }, url);
  const popup = await opened;
  popup.on("pageerror", (e) => console.log("       popup:", e.message));
  popup.on("console", (m) => m.type() === "error" && console.log("       popup:", m.text().slice(0, 300)));
  return popup;
}

const read = (popup) =>
  popup.evaluate(() => {
    if (document.querySelector("#videos [data-i18n='loading']")) return null;
    return [...document.querySelectorAll("#videos .item, #videos .empty")].map((item) => ({
      title: item.querySelector(".title")?.value ?? item.textContent,
      tags: [...item.querySelectorAll(".tag")].map((x) => x.textContent),
      qualities: [...item.querySelectorAll("option")].map((x) => x.textContent).join(", "),
      buttons: item.querySelectorAll(".actions button:enabled").length,
      note: item.querySelector(".note")?.textContent ?? "",
    }));
  });

function differences(expected, item) {
  if (!item) return ["not listed"];
  const wrong = [];
  for (const key of ["title", "note", "qualities", "buttons"]) if (expected[key] != null && item[key] !== expected[key]) wrong.push(`${key}: ${item[key]}`);
  for (const tag of expected.tags ?? []) if (!item.tags.some((x) => x.toLowerCase() === tag.toLowerCase())) wrong.push(`no ${tag} (${item.tags.join(", ")})`);
  return wrong;
}

async function press(popup, index, choose) {
  for (const f of fs.readdirSync(t.downloads)) fs.rmSync(path.join(t.downloads, f), { force: true });
  await popup.evaluate(
    ([i, quality]) => {
      const item = document.querySelectorAll("#videos .item")[i];
      if (quality) item.querySelector("select").value = quality;
      item.querySelector(".actions button").click();
    },
    [index, choose]
  );
  const file = await until(() => t.files()[0], 120_000);
  if (!file) return null;
  await wait(300);
  const at = path.join(t.downloads, file);
  return { ...probe(at), ...recognise(at) };
}

try {
  for (const [name, expected] of pages) {
    try {
      await openPage(t, site, other, name);
      const from = Date.now();
      const popup = await popupFor(t.page.url());
      const items = await until(() => read(popup), 60_000);
      const took = ((Date.now() - from) / 1000).toFixed(1);
      const wrong = expected.flatMap((e, i) => differences(e, items?.[i]).map((d) => `${i + 1}. ${d}`));
      if (items && items.length !== expected.length) wrong.push(`${items.length} entries`);
      for (const [i, { saves, lines, choose }] of expected.entries()) {
        if (!saves || !items?.[i]) continue;
        const file = await press(popup, i, choose);
        wrong.push(...(file ? compare(file, saves, lines) : ["no file"]).map((d) => `${i + 1}. ${d}`));
      }
      if (wrong.length) bad++;
      console.log(wrong.length ? "FAIL" : "ok  ", name.padEnd(16), `${took} s`.padStart(7), wrong.join("; ") || items.map((i) => `${i.title} [${i.tags.join(", ")}]`).join(" · "));
      if (wrong.length) console.log("     ", JSON.stringify(items));
      await popup.setViewportSize({ width: 420, height: 580 }).catch(() => {});
      await popup.screenshot({ path: path.join(t.shots, `popup-${name.replace(/\W/g, "-")}.png`), timeout: 15_000 }).catch(() => {});
      await popup.close();
    } catch (e) {
      bad++;
      console.log("FAIL", name, String(e.message).split("\n")[0]);
    }
  }
} finally {
  await t.close();
  await site.close();
  await other.close();
}
console.log(`${pages.length - bad} of ${pages.length} as expected`);
process.exit(bad ? 1 : 0);
