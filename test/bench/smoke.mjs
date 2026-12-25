// Saves the video of every bench page. node test/bench/smoke.mjs [page…]
import fs from "node:fs";
import path from "node:path";
import { start } from "../kit.mjs";
import { serve } from "./server.mjs";
const site = await serve();
const t = await start("bench");
let bad = 0;
try {
  const names = process.argv.length > 2 ? process.argv.slice(2) : fs.readdirSync(path.join(import.meta.dirname, "pages")).map((f) => f.slice(0, -5)).filter((f) => !/^(generic|button|capture)-/.test(f)); // those have tests of their own in test/e2e
  for (const name of names) {
    await t.open(`${site.url}/pages/${name}.html`, 1800);
    // A post from X in a frame comes from the real site, which takes its time.
    for (let i = 0; i < 20 && !(await t.videos()).some((v) => v.duration); i++) await t.wait(500);
    const r = await t.save(undefined, { timeout: 20_000 }).catch((e) => ({ error: e.message }));
    const ok = r.file?.video && r.file.audio && Math.abs(r.file.seconds - r.player) < 0.6;
    if (!ok) bad++;
    console.log(ok ? "ok  " : "FAIL", name.padEnd(12), JSON.stringify(r));
  }
} finally {
  await t.close();
  await site.close();
}
process.exitCode = bad ? 1 : 0;
