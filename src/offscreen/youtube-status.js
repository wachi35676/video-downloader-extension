// Why YouTube won't play a video, said so that a person knows what to do.
// The player reply is asked for in English (hl: en), whatever the page's
// language, so its reasons can be recognised.

import { UserError } from "./errors.js";

/** YouTube wants a person to prove they are one. Nothing else may be tried after this. */
export class BotCheck extends UserError {
  constructor() {
    super("yt_errBotCheck");
  }
}

/** `status`: youtubei.js's playability_status. null when the video can be played. */
export function problemOf(status) {
  const reason = status?.reason ?? "";
  switch (status?.status) {
    case "OK":
      return null;
    case "LOGIN_REQUIRED":
    case "AGE_VERIFICATION_REQUIRED":
    case "AGE_CHECK_REQUIRED":
      if (/\bbot\b/i.test(reason)) return new BotCheck();
      if (/private/i.test(reason)) return new UserError("yt_errPrivate");
      if (/\bage\b|inappropriate/i.test(reason) || status.status !== "LOGIN_REQUIRED") return new UserError("yt_errAge");
      return new UserError("yt_errSignIn");
    case "LIVE_STREAM_OFFLINE":
      return new UserError("yt_errNotStarted");
  }
  if (/unusual traffic/i.test(reason)) return new BotCheck();
  if (/members|join this channel/i.test(reason)) return new UserError("yt_errMembers");
  if (/payment|purchase|\bbuy\b|\brent/i.test(reason)) return new UserError("yt_errPaid");
  if (/country|region|location/i.test(reason)) return new UserError("yt_errCountry");
  if (/private/i.test(reason)) return new UserError("yt_errPrivate");
  return new UserError("yt_errUnplayable", reason || status?.status || "?");
}
