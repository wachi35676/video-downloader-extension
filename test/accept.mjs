// The last word before anyone says "it works": goes through real feeds the way
// a person does, clicks the button on what is on screen, and checks that the
// file is that very video, whole, with picture and sound.
//
//   node test/accept.mjs x|instagram|shorts|facebook [how many]
//   VDL_EXT=build/full   test the packaged version

import path from "node:path";
import { start, ROOT } from "./kit.mjs";
import { compare, frameNow } from "./match.mjs";

const [site = "x", count = "10"] = process.argv.slice(2);
const N = Number(count);

const closePopup = async (page) => {
  for (const s of ['div[role="dialog"] svg[aria-label="Close"]', 'svg[aria-label="Close"]', 'div[aria-label="Close"][role="button"]']) {
    const l = page.locator(s).first();
    if (await l.count().catch(() => 0)) await l.click({ timeout: 2500, force: true }).catch(() => {});
  }
};

const SITES = {
  x: {
    open: async (t) => t.open(process.env.VDL_START ?? "https://x.com/NBA", 7000),
    // The next post with a video that has not been saved yet, scrolled to the middle.
    next: async (t, done) => {
      for (let i = 0; i < 40; i++) {
        const found = await t.page.evaluate((done) => {
          for (const a of document.querySelectorAll("article")) {
            const v = a.querySelector("video");
            const link = [...a.querySelectorAll('a[href*="/status/"]')].map((x) => x.href.match(/\/status\/(\d+)$/)?.[1]).find(Boolean);
            if (v && link && !done.includes(link) && !/^\s*LIVE/.test(a.innerText)) {
              v.scrollIntoView({ block: "center" });
              return link;
            }
          }
          return null;
        }, done);
        if (found) return t.wait(2500), found;
        await t.page.mouse.wheel(0, 800);
        await t.wait(1000);
      }
      return null;
    },
  },
  instagram: {
    open: async (t) => {
      await t.open(process.env.VDL_START ?? "https://www.instagram.com/reels/", 7000);
      await closePopup(t.page);
    },
    next: async (t, done) => {
      if (done.length) {
        const v = (await t.videos())[0];
        await t.page.mouse.move(v.x + v.width / 2, Math.min(v.y + v.height / 2, 600));
        await t.page.mouse.wheel(0, 700);
        await t.wait(3000);
      }
      await closePopup(t.page);
      return t.page.url();
    },
  },
  shorts: {
    open: async (t) => t.open(process.env.VDL_START ?? "https://www.youtube.com/shorts/jg7YcEzMg9k", 6000),
    next: async (t, done) => {
      if (done.length) {
        await t.page.keyboard.press("ArrowDown");
        await t.wait(Number(process.env.VDL_PAUSE ?? 3000));
      }
      return t.page.url();
    },
  },
  facebook: {
    open: async (t) => {
      await t.open(process.env.VDL_START ?? "https://www.facebook.com/reel/1182078910952515", 7000);
      await closePopup(t.page);
    },
    next: async (t, done) => {
      if (done.length) {
        // Signed out, the arrow keys do not move the reels here.
        await t.page.locator('[aria-label="Next card"]').first().click({ timeout: 8000 }).catch(() => {});
        await t.wait(3500);
      }
      await closePopup(t.page);
      return done.includes(t.page.url()) ? null : t.page.url();
    },
  },
};

const t = await start(`accept-${site}`, { extension: path.resolve(ROOT, process.env.VDL_EXT ?? "extension"), fresh: true });
const rows = [];
try {
  await SITES[site].open(t);
  const done = [];
  for (let i = 0; i < N; i++) {
    const id = await SITES[site].next(t, done);
    if (!id) break;
    done.push(id);
    const video = (await t.videos())[0];
    if (!video) {
      rows.push({ id, ok: false, why: "no video on screen" });
      console.log("FAIL", JSON.stringify(rows.at(-1)));
      continue;
    }
    const seen = await frameNow(t, video);
    // Some originals are silent, or were muted by the site: the player then has no sound to decode.
    const sound = await t.sound(video);
    const r = await t.save(video, { timeout: 60_000 }).catch((e) => ({ error: e.message.split("\n")[0] }));
    const like = r.file && !r.file.error ? compare(seen, path.join(t.downloads, r.file.name)) : null;
    const length = r.file?.seconds != null && Number.isFinite(seen?.duration) ? Math.abs(r.file.seconds - seen.duration) < Math.max(0.7, seen.duration * 0.01) : null;
    const why = [r.error, !r.file && `no file (${r.state})`, r.file?.error, r.file && !r.file.video && "no picture", r.file && !r.file.audio && sound !== false && "no sound", length === false && `length ${r.file.seconds} instead of ${seen.duration.toFixed(1)}`, like != null && like < 0.85 && `picture differs (${like})`].filter(Boolean).join(", ");
    rows.push({ id: String(id).slice(-40), ok: !why, why, took: r.took, like, sound, ...r.file });
    console.log(why ? "FAIL" : "ok  ", JSON.stringify(rows.at(-1)));
    if (why) await t.shot(`fail-${i}`);
    if (why && process.env.VDL_STOP) break; // a site that says no is left alone
  }
} finally {
  const took = rows.filter((r) => r.ok).map((r) => r.took).sort((a, b) => a - b);
  console.log(`${site}: ${rows.filter((r) => r.ok).length} of ${rows.length} right; median ${took[Math.floor(took.length / 2)] ?? "-"} s`);
  if (t.logs.length) console.log(t.logs.slice(-15).join("\n"));
  await t.close();
}
