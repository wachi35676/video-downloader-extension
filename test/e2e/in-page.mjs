// Functions the site run hands to a page, a frame or the extension's worker.
// Each one is sent over as text, so it can use nothing from outside itself.

/**
 * Every <video> of a frame, open shadow roots included, in a fixed order.
 * With a number: that element itself, to keep hold of it. With an element:
 * only that one, or nothing when it has left the page.
 */
export function videosHere(wanted) {
  const found = [];
  const visit = (root, host) => {
    for (const e of root.querySelectorAll("*")) {
      if (e.shadowRoot) visit(e.shadowRoot, e.localName);
      if (e.localName === "video") found.push({ e, host });
    }
  };
  visit(document, null);
  if (typeof wanted === "number") return found[wanted]?.e ?? null;

  const up = (e) => e.parentElement ?? e.getRootNode().host ?? null;
  // What is left of the element inside every ancestor that cuts its content off.
  const visible = (e) => {
    const r = e.getBoundingClientRect();
    let [left, top, right, bottom] = [r.left, r.top, r.right, r.bottom];
    for (let p = up(e); p && p !== document.body && p !== document.documentElement; p = up(p)) {
      const s = getComputedStyle(p);
      if (s.overflowX === "visible" && s.overflowY === "visible") continue;
      const c = p.getBoundingClientRect();
      [left, top, right, bottom] = [Math.max(left, c.left), Math.max(top, c.top), Math.min(right, c.right), Math.min(bottom, c.bottom)];
    }
    return { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
  };
  return found.flatMap(({ e, host }, n) => {
    if (wanted && e !== wanted) return [];
    const r = e.getBoundingClientRect();
    const style = getComputedStyle(e);
    return {
      n,
      shadow: host,
      src: e.currentSrc || e.src || (e.srcObject ? "srcObject" : ""),
      sources: [...e.querySelectorAll("source")].slice(0, 6).map((s) => `${s.type} ${s.src}`.trim()),
      poster: e.poster,
      duration: Number.isFinite(e.duration) ? +e.duration.toFixed(2) : e.duration === Infinity ? "live" : null,
      time: +e.currentTime.toFixed(2),
      size: `${e.videoWidth}x${e.videoHeight}`,
      ready: e.readyState,
      paused: e.paused,
      ended: e.ended,
      muted: e.muted || e.volume === 0,
      loop: e.loop,
      autoplay: e.autoplay,
      controls: e.controls,
      protected: !!e.mediaKeys,
      error: e.error ? `${e.error.code} ${e.error.message}`.trim().slice(0, 120) : null,
      name: [e.id && `#${e.id}`, ...String(e.className).split(/\s+/).filter(Boolean).slice(0, 4).map((c) => `.${c}`)].filter(Boolean).join(""),
      shown: e.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true }),
      fit: style.objectFit,
      rect: { x: r.x, y: r.y, width: r.width, height: r.height },
      visible: visible(e),
    };
  });
}

/** Which player software is on this frame? Names, most telling first. */
export function playersHere() {
  const g = window;
  const q = (s) => document.querySelector(s);
  const tests = {
    "JW Player": () => (typeof g.jwplayer === "function" && g.jwplayer.version ? `JW Player ${String(g.jwplayer.version).split("+")[0]}` : q(".jwplayer")),
    Brightcove: () => q("video-js[data-account], .video-js[data-account], [data-video-id][data-account]") || (g.bc && g.videojs),
    "Video.js": () => (g.videojs?.VERSION ? `Video.js ${g.videojs.VERSION}` : q(".video-js, .vjs-tech")),
    Kaltura: () => g.KalturaPlayer || g.kWidget || q(".playkit-player, .kaltura-player-container"),
    Wistia: () => g.Wistia || q(".wistia_embed, wistia-player"),
    Vidyard: () => g.vidyardEmbed || g.Vidyard || q(".vidyard-player-container, .vidyard-player-embed"),
    "Mux Player": () => q("mux-player, mux-video"),
    "Media Chrome": () => q("media-controller"),
    Vidstack: () => q("media-player[data-media-player], media-provider"),
    Plyr: () => q(".plyr"),
    Shaka: () => g.shaka?.Player?.version || q(".shaka-video-container"),
    "dash.js": () => g.dashjs,
    "hls.js": () => g.Hls && `hls.js ${g.Hls.version ?? ""}`.trim(),
    THEOplayer: () => g.THEOplayer || q(".theoplayer-container"),
    Bitmovin: () => g.bitmovin || q(".bitmovinplayer-container"),
    Flowplayer: () => g.flowplayer || q(".flowplayer"),
    "MediaElement.js": () => g.MediaElementPlayer || q(".mejs__container"),
    Clappr: () => g.Clappr || q("[data-player].clappr-player"),
    "Radiant Media Player": () => g.RadiantMP || q(".rmp-container"),
    Akamai: () => g.akamai?.amp || q(".amp-player, .akamai-amp"),
    ArtPlayer: () => g.Artplayer || q(".art-video-player"),
    YouTube: () => q("#movie_player.html5-video-player"),
    Vimeo: () => /(^|\.)vimeo\.com$/.test(location.hostname) && q(".player, .vp-video, video"),
    Dailymotion: () => /(^|\.)dailymotion\.com$/.test(location.hostname),
    "Google IMA adverts": () => g.google?.ima,
  };
  return Object.entries(tests).flatMap(([name, test]) => {
    try {
      const hit = test();
      return hit ? [typeof hit === "string" && hit.toLowerCase().startsWith(name.toLowerCase()) ? hit : name] : [];
    } catch {
      return [];
    }
  });
}

/** What the frame says about its video in plain sight: titles, lengths, addresses. */
export function clues() {
  const meta = (p) => document.querySelector(`meta[property="${p}"], meta[name="${p}"], meta[itemprop="${p}"]`)?.content?.slice(0, 400) || null;
  const seconds = (iso) => {
    const m = String(iso ?? "").match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/);
    return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0) : null;
  };
  const described = [];
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const stack = [JSON.parse(s.textContent)];
      while (stack.length && described.length < 5) {
        const o = stack.pop();
        if (!o || typeof o !== "object") continue;
        if (/VideoObject/.test(String(o["@type"]))) described.push({ name: String(o.name ?? "").slice(0, 120), seconds: seconds(o.duration), contentUrl: o.contentUrl, embedUrl: o.embedUrl });
        stack.push(...Object.values(o));
      }
    } catch {}
  }
  const text = document.documentElement.innerHTML.replaceAll("\\/", "/").replaceAll("\\u002F", "/").replaceAll("\\u0026", "&").replaceAll("&amp;", "&");
  const addresses = [...new Set([...text.matchAll(/https?:\/\/[^\s"'<>\\]+?\.(?:m3u8|mpd|mp4|webm|m4v|mov)(?:\?[^\s"'<>\\]*)?/gi)].map((m) => m[0].slice(0, 400)))];
  return {
    url: location.href,
    title: document.title,
    ogTitle: meta("og:title"),
    ogVideo: meta("og:video:secure_url") || meta("og:video:url") || meta("og:video"),
    ogSeconds: Number(meta("og:video:duration") || meta("video:duration") || meta("duration")) || null,
    described,
    addresses: addresses.slice(0, 25),
    addressCount: addresses.length,
  };
}

/**
 * What the button covers and where it sits, asked in the button's own frame.
 * `video` is the element the pointer is on.
 */
export function underButton(video) {
  const host = document.querySelector("[data-video-button]");
  if (!host?.matches(":popover-open")) return null;
  const b = host.getBoundingClientRect();
  const v = video.getBoundingClientRect();
  const area = v.width * v.height;
  const covered = new Map();
  let onTop = 0;
  const points = [0.1, 0.5, 0.9].flatMap((fx) => [0.15, 0.5, 0.85].map((fy) => [b.x + b.width * fx, b.y + b.height * fy]));
  for (const [x, y] of points) {
    const stack = document.elementsFromPoint(x, y);
    if (stack[0] === host) onTop++;
    for (const e of stack) {
      if (e === host || e === video) continue;
      const control = e.closest?.("button, a[href], input, select, [role=button], [role=link], [role=slider], [role=menuitem], [tabindex='0']");
      if (!control) continue;
      const r = control.getBoundingClientRect();
      if (!r.width || r.width * r.height > area * 0.35) continue; // a layer over the whole picture
      if (!control.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const name = control.getAttribute("aria-label") || control.title || control.innerText?.trim().slice(0, 40) || String(control.className?.baseVal ?? control.className).slice(0, 50) || control.localName;
      covered.set(control, `${control.localName} "${name.replace(/\s+/g, " ")}" ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
  }
  return { onTop: `${onTop}/${points.length}`, covered: [...covered.values()].slice(0, 6), state: host.dataset.state };
}

/** With the pointer elsewhere: is the button really away, or still drawn (and in the way of clicks)? */
export function buttonIsGone() {
  const host = document.querySelector("[data-video-button]");
  if (!host) return true;
  const r = host.getBoundingClientRect();
  return !r.width || !host.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || r.bottom < 0 || r.right < 0 || r.y > innerHeight || r.x > innerWidth;
}

/** Counts the clicks that reach the page although the button took them. */
export function watchClicks() {
  if (window.clicksThatGotThrough) return;
  const seen = (window.clicksThatGotThrough = []);
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) window.addEventListener(type, (e) => e.isTrusted && seen.push(type), true);
}

/** Runs in the extension's worker: keeps a diary of what one click sets off. */
export function watchWorker() {
  if (globalThis.diary) return;
  const diary = (globalThis.diary = []);
  const note = (what, data) => diary.push({ at: Date.now(), what, ...data });
  const send = chrome.tabs.sendMessage;
  chrome.tabs.sendMessage = function (...args) {
    const m = args[1];
    if (m?.type === "save-state") note("state", { state: m.state, progress: m.progress, text: m.text });
    return send.apply(chrome.tabs, args);
  };
  chrome.runtime.onMessage.addListener((m, sender) => {
    if (m.type === "save") note("save", { tabId: sender.tab?.id, frameId: sender.frameId, video: m.video, source: m.source, siteError: m.siteError });
    if (m.type === "stream-failed") note("engine failed", { key: m.key, error: m.error });
    if (m.type === "stream-live") note("live", { key: m.key });
  });
  chrome.storage.session.onChanged.addListener((changes) => {
    const jobs = Object.values(changes.active?.newValue ?? {}).map((e) => e.job);
    for (const j of jobs) {
      if (diary.some((d) => d.what === "try" && d.url === j.url)) continue;
      note("try", { kind: j.kind, url: j.url, candidates: j.candidates, referrer: j.referrer });
    }
  });
  chrome.downloads.onChanged.addListener((d) => note("download", { id: d.id, state: d.state?.current, error: d.error?.current, file: d.filename?.current }));
}

/** Runs in the worker: what it knows about the tab, with the address of every frame. */
export async function workerState() {
  const tabs = await chrome.tabs.query({});
  const tab = tabs.find((t) => t.active && /^http/.test(t.url)) ?? tabs.find((t) => /^http/.test(t.url));
  const { streams = {}, media = {}, queue = [], active = {} } = await chrome.storage.session.get(["streams", "media", "queue", "active"]);
  const late = new Promise((r) => setTimeout(r, 4000, []));
  const frames = tab ? await Promise.race([late, chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: () => location.href }).catch(() => [])]) : [];
  const downloads = await chrome.downloads.search({});
  return {
    frames: frames.map((f) => ({ frameId: f.frameId, url: f.result?.slice(0, 200) })),
    streams: (streams[tab?.id] ?? []).map(({ url, frameId, first }) => ({ frameId, first: Math.round(first), url })),
    media: (media[tab?.id] ?? []).map(({ url, frameId, size, type, first }) => ({ frameId, first: Math.round(first), size, type, url })),
    queue: queue.map((j) => ({ kind: j.kind, url: j.url })),
    active: Object.values(active).map((e) => ({ kind: e.job.kind, url: e.job.url, live: e.live })),
    downloads: downloads.map((d) => ({ url: d.url.slice(0, 300), finalUrl: d.finalUrl === d.url ? undefined : d.finalUrl?.slice(0, 300), state: d.state, error: d.error, mime: d.mime, bytes: d.bytesReceived, total: d.totalBytes, file: d.filename.split(/[\\/]/).at(-1) })),
  };
}

/** Says no to a cookie notice, or picks the least it offers. Never says yes. Returns what was pressed. */
export function declineCookies() {
  const everywhere = [];
  const visit = (root) => {
    everywhere.push(root);
    for (const e of root.querySelectorAll("*")) if (e.shadowRoot) visit(e.shadowRoot);
  };
  visit(document);
  const all = (s) => everywhere.flatMap((root) => [...root.querySelectorAll(s)]);
  const seen = (e) => e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && e.getBoundingClientRect().width > 4;
  const press = (e) => {
    const name = (e.innerText || e.getAttribute("aria-label") || e.id || e.className).toString().replace(/\s+/g, " ").trim().slice(0, 60);
    e.click();
    return name;
  };
  const known = [
    "#onetrust-reject-all-handler", ".ot-pc-refuse-all-handler", "#CybotCookiebotDialogBodyButtonDecline", "#CybotCookiebotDialogBodyLevelButtonLevelOptinDeclineAll",
    "#didomi-notice-disagree-button", ".didomi-continue-without-agreeing", ".fc-cta-do-not-consent", "#truste-consent-required", ".trustarc-declineall-btn", ".osano-cm-denyAll", ".osano-cm-deny",
    ".cky-btn-reject", ".cmplz-deny", "[data-testid='uc-deny-all-button']", "#uc-btn-deny-banner", "[data-cky-tag='reject-button']", ".iubenda-cs-reject-btn", ".cc-deny",
    "button.sp_choice_type_13", "button[title='Reject All' i]", "button[title='Reject all' i]", "#axeptio_btn_dismiss",
    "#wt-cli-reject-btn", "#cookie_action_close_header_reject", ".js-reject-cookies", "[data-action='reject-all']", "[data-cookiebanner='reject_button']",
  ];
  for (const s of known) {
    const e = all(s).find(seen);
    if (e) return press(e);
  }
  const no =
    /^(no,? thanks?,? .*cookies|(reject|decline|refuse|deny|disagree|disallow|opt.?out)( to| of)?( all| cookies| optional| additional| analytics| non.?essential| unnecessary)*( cookies)?|(use |accept |allow |only )*(strictly )?(necessary|essential|required)( cookies)?( only)?|continue without (accepting|agreeing|consent).*|(i )?do not (consent|agree|accept)|tout refuser|refuser( tout)?|continuer sans accepter|(alle(s)? )?ablehnen|nur (notwendige|erforderliche|essenzielle).*|rechazar( todo| todas)?.*|rifiuta( tutto)?.*|continua senza accettare|(alles )?weigeren|recusar( tudo)?|avvisa alla|afvis alle)$/i;
  for (const e of all("button, a, [role=button], input[type=button], input[type=submit]")) {
    const text = (e.innerText || e.value || e.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
    if (text.length > 60 || !no.test(text) || !seen(e)) continue;
    // Only inside something that talks about cookies: other dialogs have a "Decline" too.
    let box = e;
    for (let i = 0; box && i < 8; i++, box = box.parentElement ?? box.getRootNode().host) {
      if (box === document.body) break;
      if (/cookie|consent|gdpr|privacy|partners|tracking/i.test(`${box.id} ${box.className} ${box.innerText ?? ""}`.slice(0, 4000))) return press(e);
    }
  }
  return null;
}

/** The biggest "play" sign in the frame, as { x, y, name }, for players that load nothing before a click. */
export function playSign() {
  const everywhere = [];
  const visit = (root) => {
    everywhere.push(root);
    for (const e of root.querySelectorAll("*")) if (e.shadowRoot) visit(e.shadowRoot);
  };
  visit(document);
  const signs = [
    ".vjs-big-play-button", ".jw-display-icon-display", ".jw-icon-display", ".plyr__control--overlaid", ".ytp-large-play-button", ".shaka-play-button", ".fp-play", ".mejs__overlay-button",
    ".w-big-play-button", ".playkit-pre-playback-play-button", ".bmpui-ui-hugeplaybacktogglebutton", "[data-testid*='play' i]", "button[aria-label*='play' i]", "button[title*='play' i]",
    "[role=button][aria-label*='play' i]", "a[aria-label*='play' i]", "button[class*='play' i]", "[class*='play-button' i]", "[class*='playbutton' i]", "[class*='play_button' i]", "[class*='play-btn' i]", "[class*='btn-play' i]", "[class*='play-icon' i]",
  ];
  const no = /playlist|autoplay|display|replay|next|previous|pause|sound|mute|google play|app store|play store|games?\b/i;
  let best = null;
  for (const root of everywhere) {
    for (const s of signs) {
      for (const e of root.querySelectorAll(s)) {
        const name = `${e.getAttribute("aria-label") ?? ""} ${e.title ?? ""} ${e.dataset?.testid ?? ""}`.trim();
        if (no.test(name) || !e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        const r = e.getBoundingClientRect();
        const x = r.x + r.width / 2;
        const y = r.y + r.height / 2;
        if (r.width < 16 || r.height < 16 || y < 0 || x < 0 || x > innerWidth || y > innerHeight * 1.5) continue;
        // The sign of the main player: in the middle of something big, near the top of the page.
        let around = 0;
        for (let p = e, i = 0; p && i < 6; i++, p = p.parentElement) {
          const c = p.getBoundingClientRect();
          if (c.width >= 200 && c.height >= 110 && c.height <= innerHeight * 1.3) around = Math.max(around, c.width * c.height);
        }
        const score = around - Math.max(0, y - innerHeight) * 200;
        if (around && (!best || score > best.score)) best = { x, y, score, name: name || String(e.className?.baseVal ?? e.className).slice(0, 60) };
      }
    }
  }
  return best;
}

/** Presses "Skip ad" when the advert offers it, as anyone would. */
export function skipAdvert() {
  const e = [...document.querySelectorAll(".videoAdUiSkipButton, .ytp-ad-skip-button-modern, .ytp-ad-skip-button, .ytp-skip-ad-button, [class*='skip' i][class*='ad' i], button[aria-label*='skip ad' i]")].find((x) => {
    const r = x.getBoundingClientRect();
    return r.width > 20 && r.height > 10 && r.width < 400 && x.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && /skip/i.test(`${x.innerText} ${x.getAttribute("aria-label")}`) && !/\bin\b|\d/.test(x.innerText);
  });
  e?.click();
  return e ? (e.innerText || "skip").trim().slice(0, 30) : null;
}
