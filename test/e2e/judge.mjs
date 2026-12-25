// Was a visit (visit.mjs) a success, and if not, what is the likely cause?
// The cause is a guess from the evidence, in one line; the evidence itself is
// in the visit's result.json.

const near = (a, b, slack = Math.max(2, b * 0.03)) => typeof a === "number" && typeof b === "number" && Math.abs(a - b) <= slack;
const host = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return String(url).slice(0, 40);
  }
};
export const clock = (s) => (typeof s === "number" ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}` : s === "live" ? "live" : "?");

/** The site did not let the test in, or has nothing to test: says nothing about the extension. */
function turnedAway(r) {
  if (r.film) return null;
  const title = r.title ?? "";
  if (/just a moment|attention required|access denied|are you a (robot|human)|captcha|verify you are|pardon our interruption|robot or human|security check|unusual traffic/i.test(title) || [401, 403, 429, 503].includes(r.status)) return `the site turned the test browser away (HTTP ${r.status ?? "?"}, "${title.slice(0, 40)}")`;
  if (/\/(log-?in|sign-?in|signup|auth|authwall|checkpoint)\b/i.test(r.landed ?? "")) return `the site wants a login (${host(r.landed)})`;
  if (r.status === 404 || r.status === 410 || /not found|\b404\b|no longer available/i.test(title)) return `the page is gone (HTTP ${r.status})`;
  if (r.problem && !r.landed) return `the page did not load: ${r.problem}`;
  return null;
}

/** Why no button: the pointer was on the video. */
function noButton(r) {
  const v = r.film;
  if (v.shadow) return `player in a shadow root (<${v.shadow}>): videoAt() only looks in the document`;
  if (v.rect.width < 140 || v.rect.height < 100) return `video smaller than 140x100 (${Math.round(v.rect.width)}x${Math.round(v.rect.height)})`;
  if (/^about:|^blob:|^data:/.test(v.frame)) return `the content script does not run in this frame (${v.frame.slice(0, 40)})`;
  return "the pointer never reached the button's script (something on top?)";
}

/** Why no file. */
function noFile(r) {
  const c = r.click;
  if (!c.asked && /failed|done/.test(c.end)) return `the button says "${c.end}"; the test did not see why`;
  if (!c.asked) return r.button.stays === false ? "the button went away on the way to it (the player only plays under the pointer)" : "the click did not start a save";
  const src = c.asked.src;
  const tried = c.tried.at(-1);
  const streams = r.worker?.streams ?? [];
  const here = streams.filter((s) => s.frameId === c.asked.frameId);
  const loaded = (r.network ?? []).filter((n) => n.what === "manifest");
  if (r.film?.protected) return `protected (DRM): ${c.text ?? "no message"}`;
  if (c.end !== "failed") return `still "${c.end}" after ${c.took} s${tried ? ` with ${tried.kind} ${host(tried.url)}` : ""}`;
  if (/^https?:/.test(src)) return `${tried?.kind ?? "nothing"} ${host(src)} refused: ${c.downloads.at(-1) ?? c.text}`;
  if (/^data:/.test(src)) return "the video is a data: address, which is not tried";
  if (!src) return "the <video> has no address yet (not started)";
  if (!c.tried.length) {
    if (streams.length) return `blob: player in frame ${c.asked.frameId}, its manifest was loaded by frame ${[...new Set(streams.map((s) => s.frameId))].join(", ")}`;
    if (loaded.length) return `blob: player, its manifest was not recognised (${loaded[0].type || "no type"}, ${host(loaded[0].url)})`;
    return "blob: player, no manifest and no whole media file seen: the pieces are fetched one by one";
  }
  return `${here.length ? "manifest" : tried.kind} failed: ${c.text ?? "no message"}`;
}

/**
 * @returns {{ ok: boolean, skip: string|null, problems: string[], notes: string[], cause: string|null }}
 *   skip: nothing was learned about the extension; notes: worth knowing, but no failure
 */
export function judge(site, r) {
  const expect = site.expect ?? "file";
  const problems = [];
  const notes = [];
  let cause = null;
  const fail = (what, why) => (problems.push(what), (cause ??= why ?? null));
  const skip = turnedAway(r);
  if (skip) return { ok: false, skip, problems, notes, cause: skip };

  const v = r.film;
  if (!v) {
    if (expect === "none") return { ok: true, skip: null, problems, notes, cause };
    fail("no video", r.problem ?? "no <video> found in the page or its frames");
    return { ok: false, skip: null, problems, notes, cause };
  }
  const b = r.button;
  if (!b?.shown) {
    if (expect === "none") return { ok: true, skip: null, problems, notes, cause };
    fail("no button", noButton(r));
    return { ok: false, skip: null, problems, notes, cause };
  }
  if (expect === "none") notes.push("a button on a decorative video");
  if (b.inWindow < 0.9) fail("button off screen", "placed by the video's box, which reaches outside the window");
  else if (b.inPicture < 0.9) notes.push("button outside the visible picture");
  if (b.left === false) notes.push("the button stays drawn after the pointer left");
  if (b.covered?.length) notes.push(`covers ${b.covered.slice(0, 2).join(", ")}`);

  const c = r.click;
  const f = r.file;
  const wanted = site.seconds ?? (typeof v.duration === "number" ? v.duration : null);
  if (!c) fail("not clicked", r.problem);
  else if (expect === "refused") {
    if (f) fail("saved a file of a protected video");
    else if (c.end !== "failed") fail(`did not refuse: ${c.end}`, noFile(r));
  } else if (expect === "live") {
    if (c.end !== "recording") fail(`live: ${c.end}`, f ? null : noFile(r));
  } else if (!f) fail("no file", noFile(r));
  else if (f.error || !f.video) fail(f.error ? "not a video file" : "no picture", f.error ? `${c.tried.at(-1)?.kind}: the answer was not a video (${f.error})` : null);
  else {
    if (wanted && !near(f.seconds, wanted)) {
      const other = (r.videos ?? []).find((o) => o.n !== v.n && near(o.duration, f.seconds));
      const used = c.tried.at(-1);
      fail(`${clock(f.seconds)} instead of ${clock(wanted)}`, other ? "another video of the page was saved" : used?.kind === "stream" ? `took the wrong manifest (${host(used.url)})` : `wrong ${used?.kind ?? "file"}`);
    }
    if (!f.audio && site.sound !== false) fail("no sound", `${c.tried.at(-1)?.kind}: no sound track found`);
    if (f.audio && f.video.seconds && f.audio.seconds && Math.abs(f.audio.seconds - f.video.seconds) > Math.max(2, f.video.seconds * 0.05)) fail(`sound is ${clock(f.audio.seconds)} long, picture ${clock(f.video.seconds)}`);
    if (typeof r.picture?.score === "number" && r.picture.score < 0.5) fail(`another picture (${r.picture.score})`, "the file does not show what the page showed: look at pair.jpg");
    if (f.decodeErrors) notes.push(`${f.decodeErrors.count} decode errors: ${f.decodeErrors.first}`);
    if (!/^h264$/.test(f.video.codec) || (f.audio && f.audio.codec !== "aac")) notes.push(`codecs ${f.video.codec}${f.audio ? ` + ${f.audio.codec}` : ""}`);
    if (c.files.length > 1) notes.push(`${c.files.length} files`);
  }
  if (c) {
    if (c.pausedIt) fail("the click paused the video");
    if (c.wentElsewhere) fail(`the click opened ${c.wentElsewhere}`);
    if (c.opened?.length) fail(`the click opened a tab: ${c.opened[0]}`);
    if (c.reachedPage?.length) fail(`the page saw the ${c.reachedPage.join(", ")}`);
    if (c.asked?.siteError) notes.push(`site script: ${c.asked.siteError}`);
  }
  if (r.errors?.ours.length) notes.push(`our error in the console: ${r.errors.ours[0].slice(0, 100)}`);
  return { ok: !problems.length, skip: null, problems, notes, cause };
}

/** One line for the terminal. */
export function line(site, r, j) {
  const f = r.file;
  const wanted = site.seconds ?? (typeof r.film?.duration === "number" ? r.film.duration : null);
  const file = f?.video ? `${clock(f.seconds)} ${f.video.codec} ${f.video.width}x${f.video.height} ${f.audio?.codec ?? "no sound"} ${f.mb} MB in ${r.click.took} s "${f.name}"${typeof r.picture?.score === "number" ? ` picture ${r.picture.score}` : ""}` : "";
  const parts = [j.skip ? "skip" : j.ok ? "ok  " : "FAIL", site.name.padEnd(16), (site.expect === "live" ? "live" : clock(wanted)).padStart(6), file];
  if (j.problems.length) parts.push(`| ${j.problems.join("; ")}`);
  if (j.cause) parts.push(`| ${j.cause}`);
  if (j.notes.length) parts.push(`(${j.notes.join("; ")})`);
  return parts.filter(Boolean).join(" ");
}
