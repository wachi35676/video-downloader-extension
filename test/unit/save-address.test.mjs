import assert from "node:assert/strict";
import { test } from "node:test";
import { isLocal, isWeb, mayAsk } from "../../extension/address.js";
import { referrerFor } from "../../extension/rules.js";

const host = (url) => new URL(url).hostname;

test("addresses of this PC and its network, in every spelling", () => {
  const local = ["localhost", "x.localhost", "LOCALHOST", "127.0.0.1", "127.1", "127.255.0.1", "0", "0.0.0.0", "2130706433", "0x7f000001", "0177.0.0.1", "0x7f.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.0.1", "192.168.1", "169.254.169.254", "100.64.0.1", "100.127.1.1", "198.18.0.1", "224.0.0.1", "255.255.255.255", "router", "fritz.box.local", "nas.lan", "printer.home", "git.corp", "db.internal", "x.home.arpa", "localhost.", "[::1]", "[::]", "[::ffff:127.0.0.1]", "[::ffff:192.168.1.1]", "[::ffff:c0a8:101]", "[::127.0.0.1]", "[64:ff9b::7f00:1]", "[fc00::1]", "[fd12:3456::1]", "[fe80::1]", "[fec0::1]", "[ff02::1]"];
  for (const name of local) assert.equal(isLocal(host(`http://${name}/`)), true, name);
});

test("addresses of the internet", () => {
  const web = ["example.com", "video.twimg.com", "local.example.com", "home.example", "internal.example.com", "localhost.example.com", "10.example.com", "1.1.1.1", "8.8.8.8", "9.255.255.255", "11.0.0.1", "100.63.0.1", "100.128.0.1", "128.0.0.1", "169.253.0.1", "172.15.0.1", "172.32.0.1", "192.167.1.1", "193.168.1.1", "223.255.255.255", "xn--bcher-kva.example", "[2606:4700::1111]", "[2a03:2880::1]", "[::ffff:8.8.8.8]", "[64:ff9b::808:808]"];
  for (const name of web) assert.equal(isLocal(host(`https://${name}/`)), false, name);
});

test("only http and https, without a password inside", () => {
  for (const url of ["https://x.example/a", "http://x.example/a", "HTTPS://x.example/a"]) assert.equal(isWeb(url), true, url);
  for (const url of ["ftp://x.example/a", "file:///c:/a", "blob:https://x.example/a", "data:,a", "javascript:1", "//x.example/a", "https:/x.example", "https://", "https://u:p@x.example/a", "https://u@x.example/a", " https://x.example/a", null, undefined, 1, {}, ["https://x.example"]]) assert.equal(isWeb(url), false, String(url));
});

test("who may name what", () => {
  const router = "http://192.168.1.1/a.mp4";
  assert.equal(mayAsk(router, "https://x.example/"), false);
  assert.equal(mayAsk(router, null), false, "unknown page");
  assert.equal(mayAsk(router, "about:blank"), false);
  assert.equal(mayAsk(router, "http://192.168.1.20/"), true);
  assert.equal(mayAsk("http://127.0.0.1:9000/a.mp4", "http://localhost:3000/"), true);
  assert.equal(mayAsk("https://cdn.example/a.mp4", "http://localhost:3000/"), true);
  assert.equal(mayAsk("https://cdn.example/a.mp4", "https://x.example/"), true);
});

test("the Referer is what the browser itself would send", () => {
  assert.equal(referrerFor("https://cdn.example/a.mp4", "https://x.example/watch?v=1#t=5"), "https://x.example/");
  assert.equal(referrerFor("https://x.example/a.mp4", "https://x.example/watch?v=1#t=5"), "https://x.example/watch?v=1");
  assert.equal(referrerFor("https://x.example/a.mp4", "https://me:secret@x.example/"), "https://x.example/");
  assert.equal(referrerFor("https://x.example:444/a.mp4", "https://x.example/a"), "https://x.example/");
  for (const page of ["about:blank", "blob:https://x.example/1", "chrome-extension://abc/popup.html", "", null, undefined]) assert.equal(referrerFor("https://x.example/a.mp4", page), null, String(page));
});
