// The headers a page's own requests would have.
//
// Some servers hand a video out only to their own player, and tell it by the
// Referer. The extension may not set that header itself; a session rule adds
// it. Each job has its own rule and is told apart by a tag behind its
// addresses, "#vdl-12": what follows a "#" stays in the browser, so the rule
// sees it, also after a redirect, and the server does not.
//
// The rules reach what this extension fetches (worker and offscreen document),
// but not chrome.downloads (measured in Edge 159).

export const tagOf = (n) => `#vdl-${n}`;

// Above these numbers, other parts of the extension have rules of their own.
const OTHERS = 2_000_000_000;

/** What the browser sends as Referer for a page's media: its default policy, strict-origin-when-cross-origin. */
export function referrerFor(mediaUrl, documentUrl) {
  const doc = URL.parse(documentUrl);
  if (!doc || !/^https?:$/.test(doc.protocol)) return null;
  doc.hash = doc.username = doc.password = "";
  return URL.parse(mediaUrl)?.origin === doc.origin ? doc.href : `${doc.origin}/`;
}

/**
 * The rule of number `n`. `origin`: a player's requests (fetch) carry that
 * header too, a <video>'s do not. `domains`: for requests without the tag.
 */
export function setRule(n, referrer, { origin = false, domains } = {}) {
  const requestHeaders = [{ header: "Referer", operation: "set", value: referrer }];
  if (origin) requestHeaders.push({ header: "Origin", operation: "set", value: new URL(referrer).origin });
  return chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [n],
    addRules: [
      {
        id: n,
        priority: 1,
        action: { type: "modifyHeaders", requestHeaders },
        condition: {
          initiatorDomains: [chrome.runtime.id],
          tabIds: [chrome.tabs.TAB_ID_NONE],
          resourceTypes: ["xmlhttprequest"],
          ...(domains ? { requestDomains: domains } : { urlFilter: `${tagOf(n)}|` }),
        },
      },
    ],
  });
}

export const dropRule = (n) => chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [n] }).catch(() => {});

/** Only the rules of these numbers stay: a stopped worker may have left others. */
export async function keepRules(numbers) {
  const ids = (await chrome.declarativeNetRequest.getSessionRules()).map((rule) => rule.id);
  const removeRuleIds = ids.filter((id) => id < OTHERS && !numbers.includes(id));
  if (removeRuleIds.length) await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds });
}
