import assert from "node:assert/strict";
import { test } from "node:test";
import { BotCheck, problemOf } from "../../src/offscreen/youtube-status.js";

const said = (status, reason) => problemOf({ status, reason })?.key ?? null;

test("a video that plays", () => assert.equal(said("OK"), null));

test("a bot check is its own kind of refusal", () => {
  for (const mark of ["'", "\u2019"]) assert.ok(problemOf({ status: "LOGIN_REQUIRED", reason: `Sign in to confirm you${mark}re not a bot` }) instanceof BotCheck);
  assert.ok(problemOf({ status: "ERROR", reason: "Our systems have detected unusual traffic" }) instanceof BotCheck);
  assert.ok(!(problemOf({ status: "LOGIN_REQUIRED", reason: "Sign in to confirm your age" }) instanceof BotCheck));
});

test("each reason in words a person can use", () => {
  assert.equal(said("LOGIN_REQUIRED", "This is a private video. Please sign in to verify that you may see it."), "yt_errPrivate");
  assert.equal(said("LOGIN_REQUIRED", "Sign in to confirm your age"), "yt_errAge");
  assert.equal(said("AGE_VERIFICATION_REQUIRED", ""), "yt_errAge");
  assert.equal(said("LOGIN_REQUIRED", "Please sign in"), "yt_errSignIn");
  assert.equal(said("UNPLAYABLE", "Join this channel to get access to members-only content like this video, and other exclusive perks."), "yt_errMembers");
  assert.equal(said("UNPLAYABLE", "This video requires payment to watch"), "yt_errPaid");
  assert.equal(said("UNPLAYABLE", "The uploader has not made this video available in your country"), "yt_errCountry");
  assert.equal(said("LIVE_STREAM_OFFLINE", "This live event will begin in 3 hours."), "yt_errNotStarted");
  assert.equal(said("ERROR", "Video unavailable"), "yt_errUnplayable");
  assert.equal(said(undefined, undefined), "yt_errUnplayable");
});
