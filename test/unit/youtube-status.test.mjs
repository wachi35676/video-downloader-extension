import assert from "node:assert/strict";
import { test } from "node:test";
import { YTNodes } from "youtubei.js/web";
import { BotCheck, needsSignIn, problemOf } from "../../src/offscreen/youtube-status.js";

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

test("which of them a signed-in person may get past", () => {
  assert.equal(needsSignIn(problemOf({ status: "LOGIN_REQUIRED", reason: "Sign in to confirm your age" })), true);
  assert.equal(needsSignIn(problemOf({ status: "UNPLAYABLE", reason: "Join this channel to get access" })), true);
  for (const status of [{ status: "OK" }, { status: "ERROR", reason: "Video unavailable" }, { status: "LOGIN_REQUIRED", reason: "Sign in to confirm you're not a bot" }]) assert.equal(needsSignIn(problemOf(status)), false);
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
