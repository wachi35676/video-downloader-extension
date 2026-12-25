// The installed Edge the way a person has it: the extension was added once, with
// "Load unpacked", and Edge remembers it. (test/kit.mjs adds it with a switch at
// every start, as Playwright does.) Off screen, a profile of its own, one of the
// PC's browser slots.
//
//   const b = await launch(home, { first: true });
//   const id = await b.loadUnpacked(folder);
//   await b.settle(id);
//   const page = await b.open(url);
//   await page.save();
//   await b.close();

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const LOCKS = path.join(os.tmpdir(), "vdl-browser-slots");

export const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Asks until there is an answer. `limit`: this PC can be very busy. */
export async function until(what, test, limit = 60_000) {
  for (const end = Date.now() + limit; ; await wait(50)) {
    const value = await test();
    if (value) return value;
    if (Date.now() > end) throw new Error(`waited ${limit / 1000} s for: ${what}`);
  }
}

// The same as in test/kit.mjs, which keeps it to itself.
async function takeSlot() {
  const limit = () => {
    try {
      return parseInt(fs.readFileSync(path.join(LOCKS, "limit"), "utf8"), 10);
    } catch {
      return 2;
    }
  };
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  fs.mkdirSync(LOCKS, { recursive: true });
  for (let said = false; ; await wait(1000)) {
    for (let i = 0; i < limit(); i++) {
      const file = path.join(LOCKS, `slot-${i}`);
      const holder = () => fs.readFileSync(file, "utf8");
      try {
        fs.writeFileSync(file, String(process.pid), { flag: "wx" });
        const free = () => {
          try {
            if (holder() === String(process.pid)) fs.rmSync(file, { force: true });
          } catch {}
        };
        process.on("exit", free);
        return free;
      } catch {
        try {
          if (!alive(Number(holder()))) fs.rmSync(file, { force: true });
        } catch {}
      }
    }
    if (!said) console.log("(waiting for a free browser slot)");
    said = true;
  }
}

function newProfile(profile, downloads) {
  fs.mkdirSync(path.join(profile, "Default"), { recursive: true });
  // As in test/kit.mjs: no copy of the history Windows keeps, no bubbles on the real monitor.
  fs.writeFileSync(path.join(profile, "Local State"), JSON.stringify({ ie_react: { has_done_one_time_ie_import: true } }));
  const inTenYears = String((BigInt(Date.now()) + 11644473600000n + 315360000000n) * 1000n);
  fs.writeFileSync(
    path.join(profile, "Default", "Preferences"),
    JSON.stringify({
      download: { default_directory: downloads, prompt_for_download: false, directory_upgrade: true },
      browser: { show_hub_popup_on_download_start: false, show_hub_popup_on_downloads_completed: false },
      extensions: { ui: { dev_mode_warning_snooze_end_time: inTenYears } },
    })
  );
}

/** `first`: an empty profile, and the extension can be added. */
export async function launch(home, { first = false } = {}) {
  const free = await takeSlot();
  const profile = path.join(home, "profile");
  const downloads = path.join(home, "downloads");
  if (first) {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    fs.rmSync(downloads, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    fs.mkdirSync(downloads, { recursive: true });
    newProfile(profile, downloads);
  }
  const child = spawn(
    EDGE,
    [
      `--user-data-dir=${profile}`,
      "--remote-debugging-pipe",
      // Without it, DevTools refuses to do what "Load unpacked" does.
      ...(first ? ["--enable-unsafe-extension-debugging"] : []),
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-sync",
      "--mute-audio",
      "--autoplay-policy=no-user-gesture-required",
      "--window-size=1360,900",
      "--window-position=-3000,20",
      // A window nobody can see counts as hidden, and its pages stand still.
      "--disable-backgrounding-occluded-windows",
      "--disable-features=msImplicitSignin,msForceBrowserSignIn",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] }
  );

  // DevTools' protocol: one JSON after another, with a zero byte in between.
  const [, , , out, back] = child.stdio;
  const calls = new Map();
  const listeners = new Set();
  let count = 0;
  let rest = "";
  out.on("error", () => {});
  back.on("error", () => {});
  back.setEncoding("utf8").on("data", (text) => {
    const parts = (rest + text).split("\0");
    rest = parts.pop();
    for (const part of parts) {
      const m = JSON.parse(part);
      if (!m.id) {
        for (const listener of listeners) listener(m);
        continue;
      }
      const call = calls.get(m.id);
      calls.delete(m.id);
      m.error ? call?.reject(new Error(m.error.message)) : call?.resolve(m.result);
    }
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      calls.set(++count, { resolve, reject });
      out.write(`${JSON.stringify({ id: count, method, params, sessionId })}\0`);
    });

  /** Runs `code` in a page or a worker. Connected only meanwhile: DevTools keep a worker from being stopped. */
  async function run(targetId, code) {
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    try {
      const { result, exceptionDetails } = await send("Runtime.evaluate", { expression: code, awaitPromise: true, returnByValue: true, userGesture: true }, sessionId);
      if (exceptionDetails) throw new Error((exceptionDetails.exception?.description ?? exceptionDetails.text).split("\n")[0]);
      return result.value;
    } finally {
      await send("Target.detachFromTarget", { sessionId }).catch(() => {});
    }
  }
  const targets = async () => (await send("Target.getTargets")).targetInfos;

  async function open(url) {
    const { targetId } = await send("Target.createTarget", { url });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const mouse = (type, more) => send("Input.dispatchMouseEvent", { type, x: at[0], y: at[1], ...more }, sessionId);
    let at = [5, 5];
    const page = {
      targetId,
      run: (code) => run(targetId, code),
      async moveTo(x, y) {
        const [a, b] = at;
        for (let i = 1; i <= 5; i++) {
          at = [a + ((x - a) * i) / 5, b + ((y - b) * i) / 5];
          await mouse("mouseMoved");
          await wait(16);
        }
      },
      async press() {
        await mouse("mousePressed", { button: "left", buttons: 1, clickCount: 1 });
        await mouse("mouseReleased", { button: "left", clickCount: 1 });
      },
      /** The button that a person can see now, or null: { x, y, state }. */
      button: () =>
        page.run(`(() => {
          const host = document.querySelector("[data-video-button]");
          if (!host?.matches(":popover-open") || !host.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return null;
          const { x, y, width, height } = host.getBoundingClientRect();
          return width ? { x: x + width / 2, y: y + height / 2, state: host.dataset.state } : null;
        })()`),
      /** Puts the pointer on the video, and then on its button. */
      async reach() {
        const [x, y] = await until("a video", () => page.run(`(() => { const v = document.querySelector("video"); const r = v?.getBoundingClientRect(); return v?.readyState > 0 && r.width ? [r.x + r.width / 2, r.y + r.height / 2] : null; })()`));
        await page.moveTo(x - 40, y - 30);
        await page.moveTo(x, y);
        const button = await until("the button", page.button, 30_000);
        await page.moveTo(button.x, button.y);
        await wait(500); // a click right after it came up is not taken for one
        return button;
      },
      leave: () => page.moveTo(5, 5),
      close: () => send("Target.closeTarget", { targetId }),
    };
    return page;
  }

  const b = {
    child,
    downloads,
    send,
    targets,
    run,
    open,
    on: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
    files: () => fs.readdirSync(downloads).filter((name) => !/\.(crdownload|tmp)$/i.test(name)),
    /** Runs `code` in Edge's own page of extensions, which may switch them on and off. */
    async manage(code) {
      const { targetId } = await send("Target.createTarget", { url: "edge://extensions/", background: true });
      try {
        await until("Edge's page of extensions", () => run(targetId, `!!globalThis.chrome?.developerPrivate`).catch(() => false));
        return await run(targetId, code);
      } finally {
        await send("Target.closeTarget", { targetId });
      }
    },
    async loadUnpacked(folder) {
      await b.manage(`chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true })`);
      const { id } = await send("Extensions.loadUnpacked", { path: folder });
      return id;
    },
    /**
     * At its next start, Edge forgets what was added over DevTools. Not so once
     * somebody has pressed "Reload" on its page of extensions: that installs the
     * extension like any other from a folder.
     */
    async settle(id) {
      await b.manage(`chrome.developerPrivate.reload("${id}", { failQuietly: true })`);
      const VIA_DEVTOOLS = 1 << 15; // Chromium: Extension::INSTALLED_VIA_CDP
      await until("Edge to write the extension down", () => {
        try {
          const { extensions } = JSON.parse(fs.readFileSync(path.join(profile, "Default", "Secure Preferences"), "utf8"));
          const { location, creation_flags: flags } = extensions.settings[id];
          return location === 4 && !(flags & VIA_DEVTOOLS); // 4: unpacked
        } catch {
          return false; // not there yet, or being written
        }
      });
    },
    /** The running worker of the extension, or undefined. */
    worker: async (id) => (await targets()).find((x) => x.type === "service_worker" && x.url.startsWith(`chrome-extension://${id}/`)),
    /** Closes the window as a person does, and waits until Edge has written everything down. */
    async close() {
      try {
        send("Browser.close").catch(() => {});
        await until("Edge to close", () => child.exitCode != null, 60_000);
      } catch (e) {
        child.kill();
        throw e;
      } finally {
        free();
      }
    },
  };
  await Promise.race([
    targets(),
    wait(60_000).then(() => {
      child.kill();
      free();
      throw new Error("Edge did not answer");
    }),
  ]);
  return b;
}
