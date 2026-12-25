import assert from "node:assert/strict";
import { test } from "node:test";
import { YTNodes } from "youtubei.js/web";
import { BotCheck, problemOf } from "../../src/offscreen/youtube-status.js";

const said = (status, reason, error_screen) => problemOf({ status, reason, error_screen })?.key ?? null;

test("a video that plays", () => assert.equal(said("OK"), null));

test("a bot check is its own kind of refusal", () => {
  for (const mark of ["'", "\u2019"]) assert.ok(problemOf({ status: "LOGIN_REQUIRED", reason: `Sign in to confirm you${mark}re not a bot` }) instanceof BotCheck);
  assert.ok(problemOf({ status: "ERROR", reason: "Our systems have detected unusual traffic" }) instanceof BotCheck);
  assert.ok(!(problemOf({ status: "LOGIN_REQUIRED", reason: "Sign in to confirm your age" }) instanceof BotCheck));
});

test("a CAPTCHA is a bot check too", () => {
  assert.ok(problemOf({ status: "ERROR", reason: "", error_screen: { type: "PlayerCaptchaView" } }) instanceof BotCheck);
});

test("the reason is often only on the error screen", () => {
  const screen = new YTNodes.PlayerErrorMessage({ reason: { simpleText: "Video unavailable" }, subreason: { runs: [{ text: "The uploader has not made this video available in your country" }] } });
  assert.equal(said("UNPLAYABLE", "Video unavailable", screen), "yt_errCountry");
  const gone = new YTNodes.PlayerErrorMessage({ subreason: { simpleText: "This video has been removed by the uploader" } });
  assert.deepEqual(problemOf({ status: "ERROR", reason: "Video unavailable", error_screen: gone }).substitutions, ["Video unavailable: This video has been removed by the uploader"]);
});

test("each reason in words a person can use", () => {
  assert.equal(said("LOGIN_REQUIRED", "This is a private video. Please sign in to verify that you may see it."), "yt_errPrivate");
  assert.equal(said("LOGIN_REQUIRED", "Sign in to confirm your age"), "yt_errAge");
  assert.equal(said("AGE_VERIFICATION_REQUIRED", ""), "yt_errAge");
  assert.equal(said("LOGIN_REQUIRED", "Please sign in"), "yt_errSignIn");
  assert.equal(said("UNPLAYABLE", "Join this channel to get access to members-only content like this video, and other exclusive perks."), "yt_errMembers");
  assert.equal(said("UNPLAYABLE", "This video requires payment to watch"), "yt_errPaid");
  assert.equal(said("UNPLAYABLE", "This video is only available to Music Premium members"), "yt_errPaid");
  assert.equal(said("UNPLAYABLE", "The uploader has not made this video available in your country"), "yt_errCountry");
  assert.equal(said("LIVE_STREAM_OFFLINE", "This live event will begin in 3 hours."), "yt_errNotStarted");
  assert.equal(said("ERROR", "Video unavailable"), "yt_errUnplayable");
  assert.equal(said(undefined, undefined), "yt_errUnplayable");
});

test("a page in another language: what is not recognised is told in YouTube's own words", () => {
  const told = (status, reason) => problemOf({ status, reason });
  const secret = "\u3053\u306e\u52d5\u753b\u306f\u975e\u516c\u958b\u3067\u3059"; // this video is private
  assert.deepEqual([told("LOGIN_REQUIRED", secret).key, told("LOGIN_REQUIRED", secret).substitutions], ["yt_errUnplayable", [secret]]);
  assert.equal(told("LOGIN_REQUIRED", "").key, "yt_errSignIn");
  assert.equal(told("UNPLAYABLE", "Cette vid\u00e9o est disponible \u00e0 la location").key, "yt_errUnplayable");
  assert.ok(told("LOGIN_REQUIRED", "\u30ed\u30b0\u30a4\u30f3\u3057\u3066 bot \u3067\u306f\u306a\u3044\u3053\u3068\u3092\u78ba\u8a8d") instanceof BotCheck);
});
