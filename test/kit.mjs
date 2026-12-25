// Test kit: the installed Microsoft Edge, a throwaway profile, this checkout's
// extension/, real downloads into .test/<profile>/downloads.
//
//   import { start } from "../kit.mjs";
//   const t = await start("my-profile");
//   await t.open("https://x.com/NBA/status/…");
//   console.log(await t.save());        // point, click, wait, ffprobe
//   await t.close();
//
// Windows open off screen, so nobody's desktop is disturbed. At most SLOTS
// browsers run at once on the machine; start() waits for a free slot, so
// always close() (also on errors: use try/finally).

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";

export const ROOT = path.resolve(import.meta.dirname, "..");
const SLOTS = Number(process.env.VDL_SLOTS ?? 6);
const LOCKS = path.join(os.tmpdir(), "vdl-browser-slots");
/** The limit for the whole PC; the file "limit" in LOCKS changes it while everyone works. */
const slots = () => {
  try {
    const limit = parseInt(fs.readFileSync(path.join(LOCKS, "limit"), "utf8"), 10);
    return Number.isNaN(limit) ? SLOTS : limit; // No new browser at 0: the PC is short of memory.
  } catch {
    return SLOTS;
  }
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Edge signs a new profile in with the Windows account by itself
// (msImplicitSignin). Tests must not carry anyone's account. A second
// --disable-features replaces the first, so this repeats Playwright's own list.
const OFF =
  "AvoidUnnecessaryBeforeUnloadCheckSync,DestroyProfileOnBrowserClose,HttpsUpgrades,HttpsFirstBalancedModeAutoEnable,LensOverlay,MediaRouter,PaintHolding," +
  "SuppressFullscreenFromUnfocusedView,ThirdPartyStoragePartitioning,AvoidCorsURLLoaderRestartOnRedirect,TcpPortRandomizationWin,OptimizationHints," +
  "NetworkTimeServiceQuerying,AimEnabled,PreconnectToSearch,msForceBrowserSignIn,msEdgeUpdateLaunchServicesPreferredVersion,msImplicitSignin";

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function takeSlot() {
  fs.mkdirSync(LOCKS, { recursive: true });
  for (let said = false; ; await wait(1000)) {
    // One slot apart for short checks while the others are at work.
    const names = process.env.VDL_LEAD ? [process.env.VDL_LEAD === "1" ? "lead" : `lead-${process.env.VDL_LEAD}`] : Array.from({ length: Math.max(0, slots()) }, (_, i) => `slot-${i}`);
    for (const name of names) {
      const file = path.join(LOCKS, name);
      try {
        fs.writeFileSync(file, String(process.pid), { flag: "wx" });
        let held = true;
        const free = () => {
          // Only one's own: by now the slot may belong to another run.
          if (!held) return;
          held = false;
          try {
            if (fs.readFileSync(file, "utf8") === String(process.pid)) fs.rmSync(file, { force: true });
          } catch {}
        };
        process.on("exit", free);
        return free;
      } catch {
        try {
          if (!alive(Number(fs.readFileSync(file, "utf8")))) fs.rmSync(file, { force: true });
        } catch {}
      }
    }
    if (!said) console.log("(waiting for a free browser slot)");
    said = true;
  }
}

export function probe(file) {
  try {
    const j = JSON.parse(
      execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration,size:stream=codec_type,codec_name,width,height,duration", "-of", "json", file], { encoding: "utf8" })
    );
    const s = (type) => j.streams.find((x) => x.codec_type === type);
    const v = s("video");
    const a = s("audio");
    return { name: path.basename(file), seconds: +(+j.format.duration).toFixed(2), mb: +(j.format.size / 1048576).toFixed(2), video: v ? `${v.codec_name} ${v.width}x${v.height}` : null, audio: a?.codec_name ?? null };
  } catch (e) {
    return { name: path.basename(file), error: String(e.message).split("\n")[0].slice(0, 200), head: fs.existsSync(file) ? fs.readFileSync(file).subarray(0, 60).toString("latin1") : null };
  }
}

/** A copy of the extension as it is now, for this run alone. */
function copyOf(extension) {
  const all = path.join(ROOT, ".test");
  fs.mkdirSync(all, { recursive: true });
  for (const name of fs.readdirSync(all)) {
    const pid = Number(/^\.extension-(\d+)-/.exec(name)?.[1]);
    if (pid && !alive(pid)) fs.rmSync(path.join(all, name), { recursive: true, force: true }); // Of a run that was stopped while it waited.
  }
  const copy = path.join(all, `.extension-${process.pid}-${Date.now()}`);
  fs.cpSync(extension, copy, { recursive: true });
  return copy;
}

/** @param {string} profile a name of your own; profiles are not shared. fresh: start with an empty one. */
export async function start(profile = "default", { extension = path.join(ROOT, "extension"), size = "1360,900", visible = false, fresh = false, args = [] } = {}) {
  const home = path.join(ROOT, ".test", profile);
  // Taken now, not after the wait for a slot: the folder may be edited meanwhile.
  const copy = extension && copyOf(extension);
  const freeSlot = await takeSlot();
  if (fresh) fs.rmSync(home, { recursive: true, force: true });
  if (copy) {
    extension = path.join(home, "extension"); // The same place every time: it decides the extension's id.
    fs.rmSync(extension, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    fs.mkdirSync(home, { recursive: true });
    fs.renameSync(copy, extension);
  }
  const downloads = path.join(home, "downloads");
  const shots = path.join(home, "shots");
  for (const d of [downloads, shots]) fs.mkdirSync(d, { recursive: true });
  // A new Edge profile copies the history Windows keeps of links and files
  // opened outside the browser (ie_react), which is private: tell Edge that is
  // done. Profiles from before this start over.
  const clean = path.join(home, "profile", "made-by-kit-2");
  if (!fs.existsSync(clean)) {
    fs.rmSync(path.join(home, "profile"), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    fs.mkdirSync(path.join(home, "profile"), { recursive: true });
    fs.writeFileSync(path.join(home, "profile", "Local State"), JSON.stringify({ ie_react: { has_done_one_time_ie_import: true } }));
    fs.writeFileSync(clean, "");
  }
  const prefsFile = path.join(home, "profile", "Default", "Preferences");
  const prefs = fs.existsSync(prefsFile) ? JSON.parse(fs.readFileSync(prefsFile, "utf8")) : {};
  prefs.download = { ...prefs.download, default_directory: downloads, prompt_for_download: false, directory_upgrade: true };
  // Edge puts its own bubbles ("Downloads", "Turn off extensions in developer
  // mode") on the nearest real monitor, also when the window is off screen.
  prefs.browser = { ...prefs.browser, show_hub_popup_on_download_start: false, show_hub_popup_on_downloads_completed: false };
  const inTenYears = String((BigInt(Date.now()) + 11644473600000n + 315360000000n) * 1000n);
  prefs.extensions = { ...prefs.extensions, ui: { ...prefs.extensions?.ui, dev_mode_warning_snooze_end_time: inTenYears } };
  fs.mkdirSync(path.dirname(prefsFile), { recursive: true });
  fs.writeFileSync(prefsFile, JSON.stringify(prefs));
  const ctx = await chromium
    .launchPersistentContext(path.join(home, "profile"), {
      channel: "msedge",
      headless: false,
      viewport: null,
      ignoreDefaultArgs: ["--disable-extensions", "--enable-automation"],
      args: [
        ...(extension ? [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] : []),
        `--window-size=${size}`,
        `--window-position=${visible ? "80,40" : "-3000,20"}`,
        "--autoplay-policy=no-user-gesture-required",
        "--mute-audio",
        `--disable-features=${OFF}`,
        ...args,
      ],
    })
    .catch((e) => {
      freeSlot();
      throw e;
    });
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  const cdp = await ctx.newCDPSession(page);
  // Hands downloads back to the browser, so files get the names and "(1)"
  // suffixes a person would get (Playwright's own handling gives random names).
  await cdp.send("Browser.setDownloadBehavior", { behavior: "default" });
  let worker = extension ? (ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker", { timeout: 60_000 }).catch(() => null))) : null;
  // A used profile goes on with the worker of its first run, also under a new
  // version number: reloading makes it take the files of now.
  if (worker) {
    const old = worker;
    await old.evaluate(() => chrome.runtime.reload()).catch(() => {});
    worker = null;
    for (const end = Date.now() + 60_000; !worker && Date.now() < end; ) {
      await wait(50);
      worker = ctx.serviceWorkers().find((w) => w !== old) ?? null;
    }
    if (!worker) console.log("kit: the extension did not come back after its reload");
    await wait(1000); // It has to listen before the first page loads.
  }
  const logs = [];
  worker?.on?.("console", (m) => logs.push(`worker ${m.type()}: ${m.text()}`));
  page.on("console", (m) => /video button/.test(m.text()) && logs.push(`page: ${m.text()}`));

  const t = {
    ctx,
    page,
    worker,
    downloads,
    shots,
    logs,
    wait,

    async open(url, settle = 6000) {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 }).catch((e) => console.log("goto:", e.message.split("\n")[0]));
      await wait(settle);
    },

    /** Players in view, biggest first: { x, y, width, height, duration, src, frame }. Looks into frames and open shadow roots. */
    async videos() {
      const all = [];
      for (const frame of page.frames()) {
        const el = frame === page.mainFrame() ? null : await frame.frameElement().catch(() => null);
        const off = el ? await el.boundingBox().catch(() => null) : { x: 0, y: 0 };
        if (!off) continue;
        const found = await frame
          .evaluate(() => {
            const out = [];
            const visit = (root) => {
              for (const e of root.querySelectorAll("*")) {
                if (e.shadowRoot) visit(e.shadowRoot);
                if (e.localName !== "video") continue;
                const r = e.getBoundingClientRect();
                out.push({ x: r.x, y: r.y, width: r.width, height: r.height, duration: e.duration, time: e.currentTime, src: (e.currentSrc || "").slice(0, 120), size: `${e.videoWidth}x${e.videoHeight}` });
              }
            };
            visit(document);
            return out;
          })
          .catch(() => []);
        for (const v of found) all.push({ ...v, x: v.x + off.x, y: v.y + off.y, frame, off: { x: off.x, y: off.y } });
      }
      const h = await page.evaluate(() => innerHeight);
      return all.filter((v) => v.width > 80 && v.height > 60 && v.y < h - 40 && v.y + v.height > 40).sort((a, b) => b.width * b.height - a.width * a.height);
    },
    // Whether that player has any sound to decode: true, false, or null when it has not played enough to tell.
    sound(video) {
      return video.frame
        .evaluate(([x, y]) => {
          let best = null;
          const visit = (root) => {
            for (const e of root.querySelectorAll("*")) {
              if (e.shadowRoot) visit(e.shadowRoot);
              if (e.localName !== "video") continue;
              const r = e.getBoundingClientRect();
              const far = Math.abs(r.x - x) + Math.abs(r.y - y);
              if (!best || far < best.far) best = { far, e };
            }
          };
          visit(document);
          if (!best) return null;
          if (best.e.webkitAudioDecodedByteCount > 0) return true;
          return best.e.webkitVideoDecodedByteCount > 0 && best.e.currentTime > 1 ? false : null;
        }, [video.x - video.off.x, video.y - video.off.y])
        .catch(() => null);
    },

    /** Moves over a player the way a hand does. */
    async point(video) {
      video ??= (await t.videos())[0];
      if (!video) throw new Error("no video in view");
      const h = await page.evaluate(() => innerHeight);
      const top = Math.max(video.y, 0);
      const bottom = Math.min(video.y + video.height, h);
      const x = video.x + video.width / 2;
      const y = (top + bottom) / 2;
      await page.mouse.move(x - 30, y - 20);
      await wait(80);
      await page.mouse.move(x, y, { steps: 5 });
      await wait(400);
      return video;
    },

    /**
     * The button now, in page coordinates: { x, y, width, height, state, covered }
     * or null. `covered`: something else is painted over it. drawn() tells
     * whether one is still painted anywhere, also when it should be hidden.
     */
    async button() {
      for (const frame of page.frames()) {
        const b = await frame
          .evaluate(async () => {
            const host = document.querySelector("[data-video-button]");
            if (!host?.matches(":popover-open")) return null;
            // Only what a person could press counts: really drawn, and on top there.
            const isDrawn = () => host.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && host.getBoundingClientRect().width > 0;
            if (!isDrawn()) return null;
            // It may take no part in hit testing, so elementFromPoint would not find it.
            // The browser says whether anything is painted over it, and says yes to
            // that as long as it fades in.
            const clear = await new Promise((done) => {
              const eye = new IntersectionObserver((entries) => entries.at(-1).isVisible && done(true), { trackVisibility: true, delay: 100 });
              eye.observe(host);
              setTimeout(() => (eye.disconnect(), done(false)), 1000);
            });
            if (!isDrawn()) return null;
            const r = host.getBoundingClientRect();
            return { x: r.x, y: r.y, width: r.width, height: r.height, state: host.dataset.state, covered: !clear };
          })
          .catch(() => null);
        if (!b) continue;
        const el = frame === page.mainFrame() ? null : await frame.frameElement();
        const off = el ? await el.boundingBox() : { x: 0, y: 0 };
        return { ...b, x: b.x + off.x, y: b.y + off.y };
      }
      return null;
    },

    /** Is any button painted, whatever it thinks itself? For "does it go away?". */
    async drawn() {
      for (const frame of page.frames()) {
        const yes = await frame
          .evaluate(() => [...document.querySelectorAll("[data-video-button]")].some((h) => h.getBoundingClientRect().width > 0 && h.checkVisibility({ opacityProperty: true, visibilityProperty: true })))
          .catch(() => false);
        if (yes) return true;
      }
      return false;
    },

    files: () => fs.readdirSync(downloads).filter((f) => !/\.(crdownload|tmp|part)$/i.test(f)),

    /** Point at a video, click its button, wait for the file. */
    async save(video, { timeout = 90_000 } = {}) {
      const v = await t.point(video);
      let b = await t.button();
      for (const end = Date.now() + 3000; !b && Date.now() < end; b = await t.button()) await wait(100); // a busy PC
      if (!b) return { error: "no button", video: { ...v, frame: undefined } };
      if (b.covered) return { error: "button covered", button: b };
      const before = new Set(t.files());
      const from = Date.now();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 4 });
      await page.mouse.down();
      await page.mouse.up();
      let state = b.state;
      let file = null;
      while (Date.now() - from < timeout) {
        await wait(200);
        state = (await t.button())?.state ?? state;
        file = t.files().find((f) => !before.has(f));
        if ((file && state !== "preparing" && state !== "downloading") || state === "failed") break;
      }
      await wait(300);
      return { took: +((Date.now() - from) / 1000).toFixed(1), state, player: +v.duration?.toFixed?.(2) || v.duration, file: file ? probe(path.join(downloads, file)) : null };
    },

    async shot(name) {
      const file = path.join(shots, `${name}.png`);
      await page.screenshot({ path: file });
      return file;
    },

    async close() {
      await ctx.close().catch(() => {});
      freeSlot();
    },
  };
  return t;
}
