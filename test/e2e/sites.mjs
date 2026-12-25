// Runs the extension, as built, on the real sites in test/sites.json and
// prints one line per site.
//
//   node test/e2e/sites.mjs                    every site
//   node test/e2e/sites.mjs vimeo news         only these: a name, or part of a name, address or tag
//   node test/e2e/sites.mjs --failed           only those that failed last time
//   node test/e2e/sites.mjs --again            judge the last run once more, without loading anything
//     --jobs 3       browsers at once (default 1; the machine's limit is kept by kit.mjs)
//     --loads 3      page loads allowed per site in 24 hours (default 3): go easy on them
//     --keep         keep the saved files
//     --file x.json  another list
//     --out dir      another place for the evidence (default .test/sites)
//
// Each site gets its own browser with an empty profile: a save that hangs, a
// live recording or a cookie of one site must not spoil the next. What each
// visit saw is in .test/sites/<name>/: result.json, before.jpg, button.jpg (the
// pointer on the video), after.jpg (after the click), pair.jpg (left the
// page, right the file), the manifests the page loaded, all that once more for
// the visit before (before/), and one line per visit (history.jsonl).

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../kit.mjs";
import { judge, line } from "./judge.mjs";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name) && !!args.splice(args.indexOf(name), 1);
const value = (name, otherwise) => (args.includes(name) ? args.splice(args.indexOf(name), 2)[1] : otherwise);
const jobs = Number(value("--jobs", 1));
const allowed = Number(value("--loads", 3));
const list = path.resolve(value("--file", path.join(ROOT, "test", "sites.json")));
const out = path.resolve(value("--out", path.join(ROOT, ".test", "sites")));
const [failed, again, keep] = ["--failed", "--again", "--keep"].map(flag);

const read = (file, otherwise) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return otherwise;
  }
};
const resultOf = (site) => read(path.join(out, site.name, "result.json"), null);

let sites = JSON.parse(fs.readFileSync(list, "utf8"));
if (args.length) {
  const said = (s, word) => (sites.some((o) => o.name === word) ? s.name === word : `${s.name} ${s.url} ${s.tags ?? ""}`.toLowerCase().includes(word.toLowerCase()));
  sites = sites.filter((s) => args.some((word) => said(s, word)));
}
if (failed) sites = sites.filter((s) => ((r) => !r || !judge(s, r).ok)(resultOf(s)));

/** Counts the loads of a site; false when it had its share for today. */
function mayLoad(site) {
  const file = path.join(out, site.name, "loads.json");
  const loads = read(file, []);
  const today = loads.filter((l) => Date.now() - Date.parse(l) < 24 * 3600_000);
  if (today.length >= allowed) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify([...loads, new Date().toISOString()]));
  return true;
}

/** A visit in a process of its own: if it hangs, ending it also ends its browser. */
function visit(site) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(import.meta.dirname, "visit.mjs"), site.name, "--file", list, "--out", out, ...(keep ? ["--keep"] : [])], { stdio: ["ignore", "pipe", "pipe"] });
    let said = "";
    let timer = null;
    const hear = (data) => {
      said += data;
      // Waiting for a free browser does not count.
      if (!timer && /^started/m.test(said)) timer = setTimeout(() => child.kill(), ((site.wait ?? 75) + (site.timeout ?? 120) + 150) * 1000);
    };
    child.stdout.on("data", hear);
    child.stderr.on("data", hear);
    child.on("close", () => {
      clearTimeout(timer);
      resolve(said.replace(/^(started|\(waiting for a free browser slot\))\n/gm, "").trim());
    });
  });
}

const rows = [];
const todo = [...sites];
async function work() {
  for (let site; (site = todo.shift()); ) {
    const last = resultOf(site);
    if (!again) {
      if (!mayLoad(site)) {
        console.log(`---- ${site.name.padEnd(16)} had its ${allowed} page loads for today (--loads allows more)`);
        continue;
      }
      const said = await visit(site);
      if (said) console.log(`     ${site.name}: ${said.split("\n").slice(0, 3).join(" / ").slice(0, 300)}`);
    }
    const r = resultOf(site);
    if (!r || (!again && r.date === last?.date)) {
      if (!again) console.log(`FAIL ${site.name.padEnd(16)} the visit gave no result (hung or crashed)`);
      continue;
    }
    const j = judge(site, r);
    const then = last && !again ? judge(site, last) : null;
    const change = then && then.ok !== j.ok ? (j.ok ? "  << failed last time" : "  << was ok last time") : "";
    rows.push({ site, r, j });
    const text = line(site, r, j);
    console.log(text + change);
    if (!again) fs.appendFileSync(path.join(out, site.name, "history.jsonl"), `${JSON.stringify({ date: r.date, ok: j.ok, skip: !!j.skip, line: text })}\n`);
  }
}
await Promise.all(Array.from({ length: Math.max(1, jobs) }, work));

const tried = rows.filter((x) => !x.j.skip);
const good = tried.filter((x) => x.j.ok);
console.log(`\n${good.length} of ${tried.length} ok${rows.length > tried.length ? `, ${rows.length - tried.length} skipped (the site turned the test away)` : ""}`);
const causes = Map.groupBy(tried.filter((x) => !x.j.ok), (x) => x.j.cause ?? x.j.problems[0]);
for (const [cause, hit] of [...causes].sort((a, b) => b[1].length - a[1].length)) console.log(`  ${String(hit.length).padStart(2)}  ${cause}: ${hit.map((x) => x.site.name).join(", ")}`);
// The remarks that turn up again and again, without the names in them.
const remarks = Map.groupBy(tried.flatMap((x) => x.j.notes.map((note) => ({ site: x.site.name, note: note.replace(/^(covers|codecs|site script:|our error in the console:).*/, "$1 …") }))), (x) => x.note);
for (const [note, hit] of [...remarks].sort((a, b) => b[1].length - a[1].length)) if (hit.length > 1) console.log(`  ${String(hit.length).padStart(2)}  (${note}): ${hit.map((x) => x.site).join(", ")}`);
process.exitCode = good.length === tried.length ? 0 : 1;
