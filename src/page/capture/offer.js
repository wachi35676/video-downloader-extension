// What the recorded page is told about the browser.

/**
 * The file is for sending to people, and chat apps play H.264 and AAC. Many
 * sites pick VP9, AV1 or HEVC when the browser says that it can play them. So
 * here it says no.
 * @param {(message: object) => void} tell  { type: "codec" } when something was refused: the site might have nothing else
 * @returns {() => void} undoes it
 */
export function offerOnlyH264(tell) {
  let on = true;
  let said = false;
  const refused = (type) => {
    if (!on || !/\b(vp0?[89]\b|vp09|av01|hev1|hvc1|dvh1|dvhe|dvav|dva1|opus|vorbis|flac|ec-3|ac-3|ac-4|mp4a\.a[56])/i.test(String(type))) return false;
    if (!said) tell({ type: "codec" });
    return (said = true);
  };
  const undo = [];
  const instead = (object, name, no) => {
    const own = Object.getOwnPropertyDescriptor(object ?? {}, name);
    if (typeof own?.value !== "function" || !own.configurable) return;
    const ours = new Proxy(own.value, { apply: (target, self, args) => (no(args) ?? Reflect.apply(target, self, args)) });
    Object.defineProperty(object, name, { ...own, value: ours });
    undo.push(() => object[name] === ours && Object.defineProperty(object, name, own));
  };
  instead(MediaSource, "isTypeSupported", ([type]) => (refused(type) ? false : null));
  instead(HTMLMediaElement.prototype, "canPlayType", ([type]) => (refused(type) ? "" : null));
  instead(window.MediaCapabilities?.prototype, "decodingInfo", ([configuration]) => {
    const { video, audio } = configuration ?? {};
    if (!refused(video?.contentType ?? "") && !refused(audio?.contentType ?? "")) return null;
    return Promise.resolve({ supported: false, smooth: false, powerEfficient: false, configuration });
  });
  return () => {
    on = false;
    for (const f of undo.splice(0)) f();
  };
}

/** A player may put its MediaSource into a worker, where nothing of this reaches. Those that do ask first whether they can. */
export function stayInThePage() {
  const own = Object.getOwnPropertyDescriptor(MediaSource, "canConstructInDedicatedWorker");
  if (!own?.configurable) return () => {};
  Object.defineProperty(MediaSource, "canConstructInDedicatedWorker", { configurable: true, enumerable: own.enumerable, get: () => false });
  return () => Object.defineProperty(MediaSource, "canConstructInDedicatedWorker", own);
}
