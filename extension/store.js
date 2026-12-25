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

/** What a save calls its video. Empty when nobody knows. */
export const titleOf = (save) => save.title || save.otherTitle || "";

let last = Promise.resolve();
let next = null;

/** Writes everything down. Resolves when it is safe; changes made together are one write. */
export function keep() {
  next ??= last.then(() => {
    next = null;
    last = write(store.saves)
      .catch(() => write(shorter(store.saves)))
      .catch((e) => console.warn("not kept", e));
    return last;
  });
  return next;
}

const write = (saves) => chrome.storage.session.set({ ...store, saves, ...forPopup() });

// Edge keeps 10 MB for the whole extension. What takes up room is only there to
// find a video once more after a stop, or in case an address has expired.
const LONG = ["requests", "addresses", "texts"];
const shorter = (saves) => JSON.parse(JSON.stringify(saves, (name, value) => (LONG.includes(name) ? undefined : value)));

// The toolbar popup lists what is going on from these two.
function forPopup() {
  const queue = [];
  const active = {};
  for (const save of running()) {
    const { key, now, waiting, live } = save;
    const job = { title: titleOf(save) || "video", url: now?.option.url ?? key };
    if (waiting) queue.push(job);
    else active[now?.job ?? key] = { job, live, downloadId: now?.downloadId ?? undefined };
  }
  return { queue, active };
}
