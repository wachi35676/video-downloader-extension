// Why YouTube won't play a video, said so that a person knows what to do.
// The player reply is asked for in English (hl: en), whatever the page's
// language, so its reasons can be recognised.

import { UserError } from "./errors.js";

/** YouTube's own answer: there is no other way to this video, so none is tried. */
export class Unplayable extends UserError {}

/** YouTube wants a person to prove they are one. That is for the person, and nothing else may be tried after it. */
export class BotCheck extends Unplayable {
  constructor() {
    super("yt_errBotCheck");
  }
}

/** `status`: youtubei.js's playability_status. null when the video can be played. */
export function problemOf(status) {
  if (status?.status === "OK") return null;
  const screen = status?.error_screen;
  // "Video unavailable" is often all the reason says; the screen has the rest.
  const said = [status?.reason, screen?.subreason, screen?.offer_description].map((s) => s?.toString() ?? "").filter(Boolean);
  const text = said.join(" ");
  const login = /^(LOGIN_REQUIRED|AGE_VERIFICATION_REQUIRED|AGE_CHECK_REQUIRED)$/.test(status?.status);

  if (/\bbot\b|unusual traffic/i.test(text) || screen?.type === "PlayerCaptchaView") return new BotCheck();
  if (status?.status === "LIVE_STREAM_OFFLINE") return new Unplayable("yt_errNotStarted");
  if (/private/i.test(text)) return new Unplayable("yt_errPrivate");
  if (login && (/\bage\b|inappropriate/i.test(text) || status.status !== "LOGIN_REQUIRED")) return new Unplayable("yt_errAge");
  if (/premium|payment|purchase|\bbuy\b|\brent/i.test(text)) return new Unplayable("yt_errPaid");
  if (/\bmembers\b|join this channel/i.test(text)) return new Unplayable("yt_errMembers");
  if (/\b(country|region|location)\b/i.test(text)) return new Unplayable("yt_errCountry");
  if (login) return new Unplayable("yt_errSignIn");
  return new Unplayable("yt_errUnplayable", said.join(": ") || status?.status || "?");
}

/** A person who is signed in may be allowed to see these. */
export const needsSignIn = (problem) => ["yt_errPrivate", "yt_errAge", "yt_errMembers", "yt_errPaid", "yt_errSignIn"].includes(problem?.key);
