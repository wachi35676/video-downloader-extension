// One click, one file.
//
// A save is what follows a click on a video's own button (src/button), or on
// "Download" in the toolbar popup. It has options, best first: what the site's
// own script answered (src/page/sites); without such an answer, what the tab
// was seen loading (seen.js).
// They are tried in turn until one gives a real video (attempt.js). Only when
// none did, the button says "failed".
//
// Everything in a click's message comes from a page and is not trusted: it is
// an address and a name, nothing more (address.js, names.js, look.js).
//
// Edge may stop this worker at any moment, and starts it again with the next
// event. A save is therefore kept outside the worker (store.js), and run()
// goes on from whatever step it finds there. The button asks how its save is
// going when it has heard nothing for a while, which starts the worker, too.
//
//   key         "s12", ours
//   asked       the buttons that wait for it: { id, tabId, documentId }
//   same        tells whether another click means the same video
//   title       from the site's own script, or the popup
//   otherTitle  a good guess, for when there is no title
//   sourceId, duration, tabId, frameId
//   documentUrl  of the frame the video is in; null when it has none of its own
//   pageUrl      of the page in the tab
//   video       what the button can say about its player, until that was searched
//   sure        the site's own script knew the video
//   canRecord   the button could offer to record it; record: that is what was clicked
//   takes       … and about how many seconds that takes
//   options     still to be tried
//   mute        an option that is right but has no sound: used when nothing better comes;
//   noSound     … and then it was
//   searched    … and what was found is in the options
//   failures    { reason, text } of the options tried
//   given       what the site's own script offered, and siteError; tried: { option, reason, detail } for report.js
//   losses      … and how often the offscreen document was lost with one
//   now         the attempt that is running (attempt.js)
//   ids         downloads it has had
//   trash       … that are to be taken back
//   show        what the button shows (tell.js)
//   ended       when it did

import { isWeb, mayAsk } from "./address.js";
import { addressOf, anotherLength, attempt, claim, dropLate, nameFor } from "./attempt.js";
import { takes, typedIn } from "./capture.js";
import { checkDownloads, drop, dropBroken, giveUp, isOurs, noteNaming, settled } from "./downloads.js";
import { Cancelled, Failure } from "./failure.js";
import { checkJobs, close, keepJobs, revokeJob, stopJob, sweep } from "./jobs.js";
import { clean, hostOf, optionOf, pageOf, remember, tidy } from "./report.js";
import { dropRule, keepRules } from "./rules.js";
import { ownFile, seen } from "./seen.js";
import { all, keep, loaded, number, running, store } from "./store.js";
import { BUILD } from "./dist/build.js";
import { announce, announceRecording, showBadge, tell, verdict, view } from "./tell.js";

// Every other option would end the same way.
const FINAL = ["offline", "diskFull", "disk", "blocked"];

// --- A click --------------------------------------------------------------------------

const KINDS = [
  "file",
  "stream",
  // #if youtube
  "youtube", // a video's page; youtubei.js in the offscreen document finds the rest
  // #endif
];

const seconds = (n) => (Number.isFinite(n) && n > 0 ? n : undefined);
const text = (value, longest) => (typeof value === "string" ? value.slice(0, longest).trim() : "");

/** An option as a page may give it, or null. */
function readOption(option, documentUrl) {
  const { kind, url, candidates, duration, silent, lesser, referrer } = option ?? {};
  const isLines = Number.isInteger(lesser) && lesser > 0 && lesser < 10_000;
  const rest = { duration: seconds(duration), ...(silent === true && { silent }), ...(isLines && { lesser }) };
  if (kind === "media") {
    // Picture and sound, just these two: nothing is to be chosen by guessing.
    const good = Array.isArray(candidates) && candidates.length > 0 && candidates.length <= 8 && candidates.every((c) => mayAsk(c, documentUrl));
    return good ? { kind, url: candidates[0], candidates, exact: true, ...rest } : null;
  }
  if (!KINDS.includes(kind) || !mayAsk(url, documentUrl)) return null;
  // The Referer is always the page's own; the option only says that it is needed.
  return { kind, url, ...(referrer && { referrer: true }), ...rest };
}

function fromButton(message, sender) {
  const { source, canRecord, record, look, quick } = message;
  const video = { src: "", ...message.video };
  // about:blank and srcdoc have the origin of whoever made them, a sandboxed frame has none.
  const documentUrl = [sender.url, sender.origin].find(isWeb) ?? null;
  const pageUrl = isWeb(sender.tab.url) ? sender.tab.url : documentUrl;
  const src = text(video.src, 16_000);
  // By the site's own number for the video, or else by what the player plays.
  // A blob: address can go on to the next video, which has another length.
  const same = source?.id ? `${sender.origin} ${text(source.id, 200)}` : src ? [sender.tab.id, sender.documentId, src, isWeb(src) ? "" : `${sender.tab.url} ${Math.round(video.duration)}`].join(" ") : null;
  const silent = source?.silent === true;
  const options = (Array.isArray(source?.options) ? source.options : []).slice(0, 20).map((option) => readOption(option, documentUrl)).filter(Boolean);
  const sure = source?.options?.length > 0;
  // All that ownFile() wants to know; the rest can be a megabyte.
  if (sure) Object.assign(video, { addresses: [], requests: Array.isArray(video.requests) ? video.requests.filter((r) => r?.url === src) : [] });
  return {
    by: "button",
    asked: [{ id: idOf(message), tabId: sender.tab.id, documentId: sender.documentId }],
    same,
    title: text(source?.title, 2000),
    otherTitle: text(video.title, 2000) || text(video.pageTitle, 2000),
    sourceId: text(source?.id, 200),
    sure,
    duration: seconds(source?.duration),
    documentUrl,
    pageUrl,
    tabId: sender.tab.id,
    frameId: sender.frameId,
    given: options.map(optionOf),
    siteError: clean(message.siteError ?? ""),
    video,
    // When everything else has failed, the person can have the page loaded
    // again and its video recorded: that is another click, with this one option.
    takes: takes(video.duration),
    ...(record === true
      ? { record, searched: true, options: look ? [{ kind: "capture", url: documentUrl ?? pageUrl, look, quick }] : [] }
      : { canRecord: canRecord === true, options: options.map((option) => (silent ? { ...option, silent } : option)) }),
  };
}

/** The popup's entries come from the extension itself, one address each. */
function fromPopup({ kind, url, title, documentUrl, pageUrl, sourceTabId, frameId, ext, texts, candidates, duration, liveFrom, quality }) {
  const option = { kind: kind === "direct" ? "file" : kind, url, ext, texts, candidates, duration, liveFrom, quality, silent: true };
  if (isWeb(url) && !mayAsk(url, documentUrl)) option.own = true;
  // Audio from a plain file: the offscreen document takes it out.
  if (kind === "file" && quality?.audioOnly) Object.assign(option, { kind: "stream", plain: true });
  return { by: "popup", asked: [], title, documentUrl, pageUrl, tabId: sourceTabId, frameId, options: [option], searched: true };
}

async function begin(save) {
  save.key = `s${number()}`;
  store.saves[save.key] = { failures: [], tried: [], trash: [], show: { state: "preparing" }, startedAt: Date.now(), ...save };
  await keep();
  run(store.saves[save.key]);
}

const idOf = (message) => text(message.id, 100);
const byClick = (message) => all().find((save) => save.asked.some((who) => who.id === idOf(message)));

async function click(message, sender) {
  await loaded;
  if (message.siteError) console.warn(message.siteError);
  const known = byClick(message); // the button had no answer and sent it again
  if (known) return void tell(known);
  const save = fromButton(message, sender);
  // Something was typed after the button had made its offer: it has to say first that this gets lost.
  if (save.record && message.typed !== true && (await typedIn(save))) Object.assign(save, { options: [], canRecord: true });
  const twin = save.same && running().find((other) => other.same === save.same);
  if (!twin) return begin(save);
  twin.asked.push(...save.asked);
  await keep();
  tell(twin);
}

async function fromList(job) {
  await loaded;
  const twice = running().some((save) => save.by === "popup" && [save.now?.option, ...save.options].some((option) => option?.url === job.url));
  if (!twice) await begin(fromPopup(job));
  return { added: twice ? 0 : 1 };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const answer = (promise) => {
    promise.then(sendResponse, (e) => {
      console.error(e);
      sendResponse({ ok: false });
    });
    return true;
  };
  if (sender.tab)
    switch (message?.type) {
      case "save":
        return answer(click(message, sender).then(() => ({ ok: true })));
      case "save-check": // nothing heard for a while
        return answer(loaded.then(() => (byClick(message) ? view(byClick(message)) : { state: "cancelled" })));
      case "save-stop":
        return answer(loaded.then(() => stop(byClick(message))).then(() => ({ ok: true })));
    }
  // The popup's messages. A page's script cannot send them: it has another address.
  if (sender.url?.startsWith(chrome.runtime.getURL("")))
    switch (message?.type) {
      case "enqueue-one":
        return answer(fromList(message.job));
      case "stop-live":
        loaded.then(() => stop(running().find((save) => save.now?.job === message.key)));
    }
});

// --- Running ----------------------------------------------------------------------------

const stops = new Map(); // key -> AbortController

async function run(save, again = false) {
  const stopper = new AbortController();
  const { signal } = stopper;
  stops.set(save.key, stopper);
  const stopped = new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Cancelled())));
  stopped.catch(() => {});
  const hear = (show) => shown(save, show);
  stayAwake();
  showBadge();

  while (!save.ended) {
    try {
      if (!save.now) await next(save);
      if (save.ended) return;
      if (!save.now) {
        const why = verdict(save);
        // To be recorded, the page has to be loaded again.
        if (why.record && (await typedIn(save))) why.typed = true;
        return end(save, { state: "failed", ...why });
      }
      if (!save.now.failed) {
        await keep();
        await Promise.race([attempt(save, { hear, signal, again }), stopped]);
        const { file, option } = save.now;
        const silent = !!save.noSound || (file?.silent && !option.silent);
        return end(save, { state: "done", ...(silent && { silent }), lesser: file?.lesser ?? option.lesser });
      }
    } catch (e) {
      if (save.ended) return;
      if (e instanceof Cancelled) return end(save, { state: "cancelled" });
      if (!(e instanceof Failure)) console.error(e);
      save.now ??= { option: {} };
      save.now.failed = e instanceof Failure ? { reason: e.reason, text: e.text, detail: clean(e.message) } : { reason: "other", text: null, detail: clean(e) };
      if (e.reason === "network" && !navigator.onLine) save.now.failed.reason = "offline";
    }
    again = false;
    await onward(save);
  }
}

// The attempt has failed. That is written down before its remains are cleared
// away: taking a download back looks just as if the person had cancelled it.
async function onward(save) {
  const { now } = save;
  const { failed, option } = now;
  console.warn("option failed", failed.reason, option.kind, URL.parse(option.url)?.host); // the rest can be a key to a private video
  if (now.downloadId != null) save.trash.push(now.downloadId);
  await keep();
  await clear(save);
  const { detail, ...failure } = failed;
  save.failures.push(failure);
  if (save.tried.length < 12) save.tried.push({ option: optionOf(option), reason: failure.reason, detail });
  if (failed.reason === "silent") save.mute ??= option;
  // It took the offscreen document down with it, or another one did: once more,
  // with the document to itself (attempt.js). But not for ever.
  if (failed.reason === "lost") {
    save.losses = (save.losses ?? 0) + 1;
    if (!option.lost) save.options.unshift({ ...option, lost: true });
  }
  if (FINAL.includes(failed.reason) || save.losses > 3) Object.assign(save, { options: [], mute: null, searched: true });
  save.now = null;
}

// Makes the next option the attempt that is running, if there is one. Other
// saves write this one down, too, at any time: what belongs together is changed
// together, without an `await` in between.
async function next(save) {
  const start = (option) => void (save.now = { n: number(), option });
  if (save.options.length) return start(save.options.shift());
  // The right video without its sound is better than whatever may come now.
  if (save.mute) {
    const option = { ...save.mute, silent: true };
    save.mute = null;
    save.noSound = true;
    return start(option);
  }
  if (save.searched) return;
  // What a tab loaded is matched to the player by what can be observed. When the
  // site's script has said which video it is, that is not good enough: feeds
  // load the next videos ahead, and a wrong one would get this one's name. Then
  // only what the player itself is at counts.
  const { video, tabId, frameId, asked } = save;
  const { options, title, why } = await (save.sure ? ownFile : seen)(video, tabId, frameId, asked[0].documentId).catch((e) => (console.error(e), { options: [] }));
  Object.assign(save, { searched: true, why, video: null }, title && { otherTitle: title });
  for (const option of options) {
    // An advert may be playing where the site's script found the film.
    if (save.sure && anotherLength(option.duration, save.duration)) continue;
    // An address may only be written in the page. Not so the player's own, once
    // it knows its length: the browser let it load. If it has no sound, there is none.
    const isPlayers = option.url === video.src;
    const own = isWeb(option.url) && !mayAsk(option.url, save.documentUrl);
    if (!own || (isPlayers && video.duration > 0)) save.options.push({ ...option, ...(isPlayers && { silent: true }), ...(own && { own }) });
  }
  return next(save);
}

/** Lets go of everything the attempt holds, and takes back what must not stay. */
async function clear(save) {
  const { now, trash } = save;
  if (now?.job) await revokeJob(now.job);
  if (now?.n) await dropRule(now.n);
  for (const id of trash) await drop(id);
  save.trash = [];
}

async function end(save, show) {
  if (save.ended) return;
  // What failed is taken back. What the person cancelled stays in the browser's
  // list, to be started again there; not so a copy, whose source goes now.
  const { downloadId, file } = save.now ?? {};
  if (downloadId != null && (show.state === "failed" || (show.state === "cancelled" && file))) save.trash.push(downloadId);
  Object.assign(save, { ended: Date.now(), show, live: false, waiting: false, video: null, options: [] });
  stops.get(save.key)?.abort();
  stops.delete(save.key);
  await keep(); // from here on it has ended, whatever happens to the worker
  showBadge();
  await finish(save);
}

// What is left to do once a save has ended; done again if the worker was stopped in between.
async function finish(save) {
  await clear(save);
  if (save.show.state === "failed") await note(save);
  await announce(save);
  await dropLate(save);
  // The button may still ask how it went, and its download is nobody else's.
  // What it was need not be remembered.
  const { key, asked, show, record, frameId, ids, ended } = save;
  store.saves[key] = { key, asked, show, record, frameId, ids, ended, told: true };
  forget();
  await keep();
}

/** For "Copy details" in the popup. */
function note({ key, startedAt, ended, by, pageUrl, documentUrl, given, siteError, tried, why, show }) {
  const frame = hostOf(documentUrl ?? "");
  return remember({ id: `${key} ${startedAt}`, page: pageOf(pageUrl), ...(frame && frame !== hostOf(pageUrl) && { frame }), by, given, siteError, tried, reason: show.reason, why, build: BUILD }, ended);
}

const HOUR = 3_600_000;
function forget() {
  const finished = all().filter((save) => save.told);
  finished.forEach(({ key, ended }, i) => {
    if (i < finished.length - 30 || Date.now() - ended > HOUR) delete store.saves[key];
  });
}

/** The person has had enough: a recording is saved up to here, anything else is given up. */
async function stop(save) {
  if (!save || save.ended) return;
  if (save.live) return stopJob(save.now.job);
  if (save.now?.downloadId != null) save.trash.push(save.now.downloadId);
  await end(save, { state: "cancelled" });
}

// --- What the button sees meanwhile --------------------------------------------------------

const told = new Map(); // key -> { at, progress }
const STILL_HERE = 4000; // the button expects to hear something now and then

function shown(save, { asking, ...show }) {
  if (save.ended) return;
  const before = save.show;
  // First the offscreen document (or the page) fetches, then the browser copies the result.
  const { via, file } = save.now ?? {};
  if (show.progress != null && via !== "browser") show.progress = file ? 0.97 + show.progress * 0.03 : show.progress * 0.97;
  save.show = { ...show, ...(asking && { text: chrome.i18n.getMessage(asking === "where" ? "noteWhere" : "noteAsking") }) };
  if (show.live !== undefined && !!save.live !== show.live) {
    save.live = show.live;
    if (show.live) announceRecording(save);
    keep();
  }
  const last = told.get(save.key) ?? { at: 0, progress: 0 };
  const moved = Math.abs((show.progress ?? 0) - (last.progress ?? 0)) >= 0.01;
  // Which player is recorded counts once, when that is known.
  const news = !before.path !== !save.show.path || ["state", "paused", "live", "waiting", "text"].some((name) => before[name] !== save.show[name]);
  if (news || moved || Date.now() - last.at > STILL_HERE) say(save);
}

function say(save) {
  told.set(save.key, { at: Date.now(), progress: save.show.progress });
  tell(save);
  showBadge();
}

// While something is on its way: looks at it twice a second, which also keeps
// Edge from stopping the worker for having nothing to do.
let timer = null;
let lastLook = 0;

function stayAwake() {
  if (timer) return;
  lastLook = Date.now();
  timer = setInterval(() => {
    const saves = running();
    const gap = Date.now() - lastLook;
    const slept = gap > 5000 ? gap : 0; // the PC, not the server
    lastLook = Date.now();
    if (!saves.length) {
      clearInterval(timer);
      timer = null;
      told.clear();
      setTimeout(() => running().length || close(), 20_000);
      return;
    }
    checkDownloads(slept);
    checkJobs(slept);
    for (const save of saves) if (Date.now() - (told.get(save.key)?.at ?? 0) > STILL_HERE) say(save);
  }, 500);
}

// --- File names -----------------------------------------------------------------------------

// The name given to chrome.downloads.download is dropped as soon as anybody
// listens to this event, so it is given again here. It is also the first time
// the browser says what the server really sends: a page or another file is
// taken back before it is in the list.
chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  if (!isOurs(item)) return;
  noteNaming(item.id);
  let save;
  (async () => {
    await loaded;
    await settled(item.url); // its id is known then
    save =
      running().find(({ now }) => now?.downloadId === item.id) ??
      running().find((s) => s.now?.asked && addressOf(s.now) === item.url && claim(s, item.id)); // the worker was stopped in between
    const filename = save && nameFor(save, item);
    if (filename) return { filename, conflictAction: "uniquify" };
    // Not what was looked at, or given up meanwhile.
    if (save) {
      save.now.wrong = true;
      giveUp(item.id, new Failure("notVideo", `the browser got ${item.mime}`));
    }
    await drop(item.id);
  })()
    .catch(console.error)
    .then((name) => {
      suggest(name);
      // From now on, a download without a name is waiting for the person.
      if (name) save.now.named = true;
      return keep();
    })
    .catch(() => {}); // the download is gone
  return true;
});

// --- After a stop ------------------------------------------------------------------------------

loaded.then(async () => {
  tidy();
  forget();
  // Whoever had a place in the offscreen document gets it back before anybody
  // else: who wants it for itself must wait until the others have gone.
  const saves = running().sort((a, b) => !!b.now?.given - !!a.now?.given);
  for (const save of saves) run(save, true);
  for (const save of all()) if (save.ended && !save.told) finish(save);
  if (!store.count) return;
  showBadge(); // it may still show what was going on then
  await keepRules(saves.map(({ now }) => now?.n));
  await keepJobs(saves.map(({ now }) => now?.job));
});

// The browser or the extension itself starts anew: nothing goes on. A plain
// file that broke off stays in the browser's list, where it can be resumed.
async function cleanUp() {
  await dropBroken();
  await sweep();
}
chrome.runtime.onStartup.addListener(() => cleanUp().catch(console.error));
chrome.runtime.onInstalled.addListener(() => cleanUp().catch(console.error));

