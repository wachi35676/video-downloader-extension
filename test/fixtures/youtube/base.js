// A small stand-in for YouTube's player script, with the parts youtubei.js
// takes out of the real one in the shape it looks for: the class for video
// addresses, the function that puts a signature into one, the timestamp.
// The two secrets it hides here: a signature is the given text reversed,
// without its last three letters; `n` is reversed, with an "x" in front.
var _yt_player = {};
(function (g) {
  var Reverse = function (a) {
    return a.split("").reverse().join("");
  };
  g.Address = function (a) {
    var b = a.split("?");
    this.path = b[0];
    this.query = {};
    this.done = !1;
    var c = (b[1] || "").split("&");
    for (var d = 0; d < c.length; d++) {
      var e = c[d].split("=");
      this.query[e[0]] = e[1];
    }
  };
  g.k = g.Address.prototype;
  g.k.get = function (a) {
    return this.query[a] || null;
  };
  g.k.set = function (a, b) {
    this.query[a] = b;
  };
  g.k.clone = function () {
    return this;
  };
  g.k.finish = function () {
    if (!this.done && this.query.n) {
      this.done = !0;
      this.query.n = "x" + Reverse(this.query.n);
    }
  };
  var Signed = function (a, b = "", c = "") {
    a = new g.Address(a, !0);
    a.set("alr", "yes");
    c && a.set(b, encodeURIComponent(Reverse(decodeURIComponent(c)).slice(3)));
    return a;
  };
  var Stamp = function (a) {
    return { playbackContext: { contentPlaybackContext: { vis: 0, signatureTimestamp: 20444 } }, videoId: a };
  };
  g.open = function (a, b, c) {
    return [Signed(a, b, c), Stamp(a)];
  };
})(_yt_player);
