// Errors meant for the user. The offscreen document has no chrome.i18n, so
// they carry a message key (see extension/_locales) plus substitutions, and
// the service worker translates them.

import { HttpError, StalledError } from "./net.js";

export class UserError extends Error {
  constructor(key, ...substitutions) {
    super(`${key} ${substitutions.join(" ")}`.trim());
    this.key = key;
    this.substitutions = substitutions;
  }
}

/** For an error of whatever reads the media: unless it says something else, the media is at fault. */
export function damaged(e) {
  if (userError(e).key !== "errDownloadFailed") return e;
  return Object.assign(new UserError("errDamaged"), { cause: e });
}

/** { key, substitutions } for the service worker; substitutions may nest. */
export const errorPayload = (e) => ({ key: e.key, substitutions: e.substitutions.map((s) => (s instanceof UserError ? errorPayload(s) : String(s))) });

// What the worker chooses its next step by: another way to the same video, a
// fresh address, or none.
const REASONS = {
  errRefused: "refused",
  errGone: "gone",
  errPartMissing: "gone",
  errDrm: "protected",
  errEncrypted: "protected",
  errDisk: "disk",
  errNetwork: "network",
  errStalled: "network",
  errServer: "network",
  errNoSound: "silent",
  errAborted: "stopped",
  // #if youtube
  yt_errRefused: "refused",
  yt_errNotSent: "refused",
  yt_errCheck: "refused",
  yt_errReload: "refused",
  yt_errNoToken: "refused",
  yt_errBotCheck: "refused",
  yt_errPrivate: "refused",
  yt_errAge: "refused",
  yt_errSignIn: "refused",
  yt_errMembers: "refused",
  yt_errPaid: "refused",
  yt_errCountry: "refused",
  yt_errNotStarted: "notFound",
  yt_errLive: "notFound",
  yt_errUnplayable: "gone",
  // #endif
};

/** Any error as a UserError. */
export function userError(e) {
  if (e instanceof UserError) return e;
  const message = String(e?.message ?? e);
  if (e instanceof HttpError) {
    const { status } = e;
    if (status === 404 || status === 410 || status === 204) return new UserError(e.part ? "errPartMissing" : "errGone", status);
    return new UserError(status === 408 || status === 429 || status >= 500 ? "errServer" : "errRefused", status);
  }
  if (e instanceof StalledError) return new UserError("errStalled");
  if (e?.name === "QuotaExceededError") return new UserError("errDisk");
  if (e?.name === "TypeError" && /fetch|network/i.test(message)) return new UserError("errNetwork");
  return new UserError(/decrypt|encrypt|\bdrm\b/i.test(message) ? "errEncrypted" : "errDownloadFailed", message);
}

/** What the worker hears of an error: { error, reason }. */
export function failure(e) {
  const error = userError(e);
  return { error: errorPayload(error), reason: REASONS[error.key] ?? "other" };
}
