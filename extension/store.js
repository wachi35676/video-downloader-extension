// What the worker must still know after Edge has stopped it, which can happen
// at any moment: the saves, and a counter that never starts again, because the
// offscreen document may still be working on number 12. In memory while the
// worker runs; keep() writes a copy, and a step that must not be taken twice
// waits for that copy first.

export const store = { saves: {}, count: 0 };

export const loaded = chrome.storage.session.get(["saves", "count"]).then(({ saves = {}, count = 0 }) => {
  store.saves = saves;
  store.count = count;
});

export const all = () => Object.values(store.saves);
export const running = () => all().filter((save) => !save.ended);
export const number = () => ++store.count;

let last = Promise.resolve();
let next = null;

/** Writes everything down. Resolves when it is safe; changes made together are one write. */
export function keep() {
  next ??= last.then(() => {
    next = null;
    last = chrome.storage.session.set({ ...store, ...forPopup() }).catch((e) => console.warn("not kept", e));
    return last;
  });
  return next;
}

// The toolbar popup lists what is going on from these two.
function forPopup() {
  const queue = [];
  const active = {};
  for (const { key, title, now, waiting, live } of running()) {
    const job = { title: title || "video", url: now?.option.url ?? key };
    if (waiting) queue.push(job);
    else active[now?.job ?? key] = { job, live, downloadId: now?.downloadId ?? undefined };
  }
  return { queue, active };
}
