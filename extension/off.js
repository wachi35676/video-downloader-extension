// Where the person does not want the button on videos. The popup writes it,
// the button (src/button/main.js) reads it; both hear of every change at once.
//
// chrome.storage.local, "off": { everywhere: true, sites: ["example.com"] }.
// Site names only, and only the ones that were switched off by hand.

const KEY = "off";
const NOTHING = { everywhere: false, sites: [] };
const MOST = 500; // sites

/** The name a site goes by: "www.example.com" is "example.com". Empty for what is no site. */
export function siteOf(address) {
  try {
    const { protocol, hostname } = new URL(address);
    return /^https?:$/.test(protocol) ? hostname.replace(/^www\./, "").replace(/\.$/, "") : "";
  } catch {
    return "";
  }
}

const covers = (name, site) => site === name || site.endsWith(`.${name}`);

/** Whatever lies in the storage, as { everywhere, sites }. */
export const read = (value) => ({
  everywhere: value?.everywhere === true,
  sites: Array.isArray(value?.sites) ? value.sites.filter((one) => typeof one === "string" && one) : [],
});

/** Is it off on this site? The rest of a site, "m.example.com", goes with it. */
export const isOffOn = ({ sites }, site) => !!site && sites.some((name) => covers(name, site));
export const isOff = (off, site) => off.everywhere || isOffOn(off, site);

/** The setting with the button on or off on one site. */
export function withSite({ everywhere, sites }, site, on) {
  const others = sites.filter((name) => !covers(name, site) && !(!on && covers(site, name)));
  return { everywhere, sites: on ? others : [...others, site].slice(-MOST) };
}

export const load = async () => read((await chrome.storage.local.get(KEY))[KEY] ?? NOTHING);
export const store = (off) => chrome.storage.local.set({ [KEY]: off });

/** Calls `hear` with the setting whenever it changes. Returns what ends that. */
export function follow(hear) {
  const listener = (changes) => changes[KEY] && hear(read(changes[KEY].newValue));
  chrome.storage.local.onChanged.addListener(listener);
  return () => chrome.storage.local.onChanged.removeListener(listener);
}
