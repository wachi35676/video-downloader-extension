// Everything at once, by chance: random clips on random servers, clicked at
// random moments, while the person interferes, Edge puts tabs to sleep, asks
// where to save, and stops the worker over and over (browser.mjs). Whatever
// happens, what is claimed at the end of story() must be true.
//
//   node test/unit/save-soak.mjs [first story] [how many] [for how many seconds]
//   node test/unit/save-soak.mjs 228 1        one story, told step by step
//
// Not a part of `npm test`: about three stories a second. What it finds becomes
// a test of its own in save-worker.test.mjs.

import { Browser, deadly, guarded, page, refused, silence, status, sticky, video } from "./browser.mjs";

const [first = 1, many = 300, seconds = 100] = process.argv.slice(2).map(Number);
const SITE = "https://www.site.example/";
const MINUTE = 60_000;

/** The same numbers for the same seed. */
function dice(seed) {
  let a = seed * 2654435761;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { chance: (p) => next() < p, pick: (list) => list[Math.floor(next() * list.length)], between: (x, y) => x + next() * (y - x) };
}

async function story(seed) {
  const { chance, pick, between } = dice(seed);
  const servers = {};
  const edge = new Browser(servers);
  const start = edge.clock.now;
  const time = () => edge.clock.now - start;
  const log = [];
  const say = (text) => log.push(`${(time() / 1000).toFixed(2)} ${text}`);
  const wrong = [];
  const claim = (ok, text) => ok || wrong.push(text);

  // --- What there is to save -----------------------------------------------------------

  const nasty = chance(0.25); // files that crash the offscreen document, or keep it busy for good
  let n = 0;
  const address = () => `https://cdn.example/${++n}.mp4`;

  function good() {
    const url = address();
    const size = Math.round(between(50_000, 20e6));
    const answer = video(size, { speed: Math.round(between(300_000, 20e6)), delay: Math.round(between(20, chance(0.1) ? 5000 : 400)) });
    const what = pick(["plain", "plain", "guarded", "only look", "stream", "media", "unknown size", "mute"]);
    if (what === "stream") return { what, size, servers: { [url]: answer }, option: { kind: "stream", url } };
    if (what === "media") return { what, size, servers: { [url]: answer, [`${url}?sound`]: answer }, option: { kind: "media", url, candidates: [url, `${url}?sound`] } };
    const not = pick([status(403), page(), video(999)]);
    const server = { "plain": answer, "guarded": guarded(SITE, answer), "only look": ({ by }) => (by === "download" ? not : answer), "unknown size": { ...answer, noRanges: true }, "mute": video(size, { silent: true }) }[what];
    return { what, size, servers: { [url]: server }, option: { kind: "file", url, ...(chance(0.2) && { referrer: "x" }) } };
  }

  const BAD = {
    "403": status(403),
    "404": status(404),
    "500": status(500),
    "a page": page(),
    refused,
    silence,
    "another length": video(1e6, { duration: 25 }),
    "cut": video(4e6, { cut: 2e6, speed: 1e6 }),
    "cut at once": video(4e6, { cut: 0 }),
    "stands still": video(4e6, { stop: 2e6, speed: 1e6 }),
    "empty": { ...video(0), body: Buffer.alloc(0) },
  };
  const FILES_ONLY = ["another length", "cut", "cut at once", "stands still", "empty"];
  function bad() {
    const url = address();
    const what = pick(Object.keys(BAD));
    const kind = !FILES_ONLY.includes(what) && chance(0.3) ? "stream" : "file";
    return { what: `${what}${kind === "stream" ? " stream" : ""}`, servers: { [url]: BAD[what] }, option: { kind, url } };
  }
  function evil() {
    const url = address();
    return { what: "evil", servers: { [url]: pick([sticky, deadly]) }, option: { kind: "stream", url } };
  }
  function live() {
    const url = address();
    return { what: "live", size: 1_000_000, servers: { [url]: video(1e6, { live: true }) }, option: { kind: "stream", url } };
  }

  const clips = Array.from({ length: Math.ceil(between(0, 9)) }, (_, i) => {
    const options = [];
    const hopeless = chance(0.2);
    const isLive = !hopeless && !nasty && chance(0.1);
    while (options.length < 3 && chance(0.4)) options.push(nasty && chance(0.3) ? evil() : bad());
    if (!hopeless) options.push(isLive ? live() : good());
    else if (!options.length) options.push(bad());
    if (chance(0.2)) options.push(bad());
    for (const option of options) Object.assign(servers, option.servers);
    return { title: `Clip ${i}`, hopeless, isLive, options, clicks: [], stopped: false, kept: false };
  });
  for (const { title, options } of clips) say(`${title}: ${options.map(({ what }) => what).join(", ")}`);

  // --- What happens, and when --------------------------------------------------------------

  const tabs = Array.from({ length: Math.ceil(between(0, 3)) }, (_, i) => edge.button({ tabId: i + 1, url: `${SITE}${i}`, visible: chance(0.7) }));
  const at = (ms, what, fn) => edge.clock.set(() => (what && say(what), fn()), ms);
  if (chance(0.3)) edge.answersLate = Math.round(between(0, 3000));

  for (const clip of clips) {
    const { title } = clip;
    const tab = pick(tabs);
    const when = between(0, chance(0.5) ? 300 : 20_000);
    const click = (id) => () => {
      if (tab.closed) return;
      tab.click({ id, source: { id: title, title, duration: 10, options: clip.options.map(({ option }) => option) } });
      if (!clip.clicks.some((c) => c.id === id)) clip.clicks.push({ tab, id });
    };
    const again = `${title} again`;
    at(when, `click ${title}`, click(title));
    if (chance(0.2)) at(when + between(0, 80), `the same click ${title}`, click(title));
    if (chance(0.2)) at(when + between(0, 80), `click ${again}`, click(again));

    const stop = () => {
      clip.stopped ||= !clip.isLive;
      for (const { id } of clip.clicks) tab.ask({ type: "save-stop", id }).catch(() => {});
    };
    if (clip.isLive) {
      const again = () => (stop(), at(5 * MINUTE, null, again)); // that one may have been lost with the worker
      at(when + between(0, 2 * MINUTE), `stop ${title}`, again);
      continue;
    }
    if (chance(0.7)) continue;
    const what = pick(["cancel", "erase", "pause", "pause", "stop"]);
    at(when + between(0, 4000), `${what} ${title}`, () => {
      if (what === "stop") return stop();
      const item = [...edge.downloads.values()].find((d) => d.state === "in_progress" && d.name?.startsWith(title));
      if (!item) return say("  … nothing there yet");
      if (what === "pause") {
        edge.pause(true, item);
        return at(between(100, chance(0.3) ? 3 * MINUTE : 5000), `  ${title} goes on`, () => edge.downloads.get(item.id)?.state === "in_progress" && edge.pause(false, item));
      }
      clip.stopped = true;
      clip.kept = what === "cancel";
      edge[what](item.id);
    });
  }

  // Edge stops the worker: now and then, or in the middle of its calls.
  const until = between(0, MINUTE);
  let harsh = false;
  if (chance(0.7)) for (let ms = between(0, 5000), gap = pick([200, 2000, 15_000]); ms < until; ms += between(5, gap)) at(ms, null, () => edge.kill());
  if (chance(0.5)) {
    const p = pick([0.002, 0.01, 0.05]);
    harsh = p > 0.01;
    edge.stopAt = () => (time() < until && chance(p) ? pick(["before", "after"]) : undefined);
  }
  // … asks something about a file, and the person takes their time.
  if (chance(0.2))
    for (let i = 0; i < 3; i++) {
      const ms = between(0, 20_000);
      const [what, item, answer] = pick([
        ["asks where to save the next one", { asks: true }, (d) => typeof d.asks === "function" && d.asks()],
        ["finds the next one dangerous", { danger: "uncommon" }, (d) => (d.danger = "accepted")],
      ]);
      const answers = () => {
        [...edge.downloads.values()].filter((d) => d.state === "in_progress").forEach(answer);
        at(wait, null, answers);
      };
      const wait = between(1000, MINUTE);
      at(ms, `Edge ${what}`, () => ((edge.nextItem = item), answers()));
    }
  for (const tab of tabs) {
    const { id } = tab.sender.tab;
    const ms = between(0, 20_000);
    if (chance(0.2)) {
      at(ms, `tab ${id} asleep`, () => (tab.asleep = true));
      at(ms + between(0, 5 * MINUTE), `tab ${id} awake`, () => tab.wake());
    }
    if (chance(0.1)) at(ms, `tab ${id} closed`, () => ((tab.closed = true), tab.close()));
  }
  const offline = chance(0.1);
  if (offline) {
    const ms = between(0, 20_000);
    at(ms, "offline", () => (edge.online = false));
    at(ms + between(0, 2 * MINUTE), "online", () => (edge.online = true));
  }
  const nap = chance(0.1) && between(0, 30_000);
  if (chance(0.15)) at(between(0, MINUTE), "a new build in the extension's folder", () => (edge.folder = "build 2"));

  // --- Telling it -----------------------------------------------------------------------------

  const { push } = edge.warnings;
  edge.warnings.push = (text) => (say(`  worker: ${text}`), push.call(edge.warnings, text));
  if (many === 1) {
    const [begin, kill, reload] = [edge.start, edge.kill, edge.reload].map((fn) => fn.bind(edge));
    edge.start = () => (say("  (worker starts)"), begin());
    edge.kill = () => (edge.worker && say("  (worker stopped)"), kill());
    edge.reload = () => (say("  (the extension is loaded again)"), reload());
  }

  if (nap) {
    await edge.run(nap);
    say("the PC sleeps for two hours");
    edge.clock.now += 120 * MINUTE;
  }
  await edge.run(25 * MINUTE);
  if (!edge.worker) edge.start(); // a page is opened somewhere
  await edge.run(MINUTE);
  const { calls } = edge;
  await edge.run(5 * MINUTE);

  // --- What must be true now ---------------------------------------------------------------------

  claim(!edge.problems.length, `problems: ${edge.problems.slice(0, 3).join(" | ")}`);
  claim(edge.calls - calls < 60, `${edge.calls - calls} calls in five quiet minutes`);
  claim(edge.badge === "", `the icon says ${edge.badge}`);
  const open = Object.values(edge.storage.saves ?? {}).filter((save) => !save.ended || !save.told);
  claim(!open.length, `not put away: ${JSON.stringify(open)}`);
  // In the list: whole files, and what the person cancelled there.
  const items = [...edge.downloads.values()];
  claim(!edge.remains.some((what) => !/^download \d+ interrupted$/.test(what)), `left behind: ${edge.remains}`);
  claim(items.every((d) => d.state === "complete" || d.error === "USER_CANCELED"), `the list: ${edge.list}`);
  claim(items.filter((d) => d.state !== "complete").length <= clips.filter((clip) => clip.kept).length, `cancelled, but not by the person: ${edge.list}`);

  for (const { title, options, hopeless, isLive, clicks, stopped } of clips) {
    if (!clicks.length) continue;
    const what = `${title} (${options.map((option) => option.what).join(", ")})`;
    const files = items.filter((d) => d.state === "complete" && (d.name.startsWith(`${title}.`) || d.name.startsWith(`${title} (`)));
    const ends = clicks.filter(({ tab }) => !tab.closed).map(({ tab, id }) => tab.about(id));
    const states = ends.map(({ state }) => state);
    claim(states.every((state) => ["done", "failed", "cancelled"].includes(state)), `${what} hangs: ${states}`);
    claim(files.length <= (edge.starts > 1 ? clicks.length : 1), `${what}: ${files.length} files`);
    claim(files.every((d) => options.some((option) => option.size === d.total)), `${what} has the file of another one`);
    // The button heard no answer to its click, three times: the worker was stopped each time.
    const unheard = ends.some(({ reason }) => reason === "no answer");
    claim(!unheard || harsh || edge.reloads, `${what}: no answer`);
    if (states.includes("done")) claim(files.length, `${what} says done, and there is no file`);
    if (states.length && !states.includes("done") && !unheard) claim(!files.length, `${what} says ${states}, and there is a file`);
    // Files that crash the document twice, in two options, end the save, whatever comes after them.
    if (stopped || offline || unheard || !ends.length || options.filter((option) => option.what === "evil").length > 1) continue;
    const wanted = hopeless ? ["failed"] : isLive ? ["done", "cancelled"] : ["done"];
    claim(wanted.includes(states[0]), `${what} ended ${states} ${ends[0].reason ?? ""}`);
  }
  return { wrong, log, list: edge.list, clips: clips.length, starts: edge.starts };
}

const began = Date.now();
const sum = { stories: 0, clips: 0, starts: 0, bad: 0 };
for (let seed = first; seed < first + many && Date.now() - began < seconds * 1000 && sum.bad < 12; seed++) {
  const { wrong, log, list, clips, starts } = await story(seed);
  sum.stories++;
  sum.clips += clips;
  sum.starts += starts;
  if (wrong.length) console.log(`story ${seed}: ${wrong.join("\n     ")}`);
  if (many === 1 || (wrong.length && !sum.bad)) console.log(`${log.map((line) => `       ${line}`).join("\n")}\n       ${list.join("; ")}`);
  if (wrong.length) sum.bad++;
}
console.log(`${sum.stories} stories, ${sum.clips} clips, ${sum.starts} starts of the worker, ${sum.bad} stories with something wrong, ${((Date.now() - began) / 1000).toFixed(0)} s`);
process.exitCode = sum.bad ? 1 : 0;
