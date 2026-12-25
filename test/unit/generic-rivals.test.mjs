// Pages with more than one film: what may the button offer? A neighbour's film
// is worse than none, so where nothing tells them apart the answer is none.
// Each situation was seen on a site, or follows from how players work; most
// were once answered wrongly.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ask, before, browser, idle, load, master, NOW, onAir, other, request, video, vod } from "./generic-browser.mjs";

const at = (path) => `https://cdn.example${path}`;
const hint = (by, lines = 0) => (url) => ({ url, type: "", lines, by });

/** `right`: what the first option's address has to match, or the message why there is none. */
function offers(title, right, world, v, more = () => {}) {
  test(title, async () => {
    browser(world);
    const answer = await ask(v);
    const [first] = answer.options;
    if (right instanceof RegExp) assert.match(first?.candidates?.join(" ") ?? first?.url ?? `nothing: ${answer.why}`, right);
    else assert.deepEqual([first?.url, answer.why], [undefined, right]);
    await more(answer);
  });
}

describe("a list of films next to the player", () => {
  const lengths = [1420.05, 1421.92, 1419.46]; // 23:40 each, as television wants it
  const hls = (n) => at(`/show/e0${n}/index.m3u8`);
  const mp4 = (n, lines = 720) => at(`/dl/show-e0${n}-${lines}.mp4`);
  const net = Object.fromEntries(lengths.map((l, i) => [hls(i + 1), vod(l)]));
  const files = Object.fromEntries(lengths.flatMap((l, i) => [[mp4(i + 1), [l, 1280, 720]], [mp4(i + 1, 1080), [l, 1920, 1080]], [hls(i + 1), [l, 1280, 720]]]));
  const three = [1, 2, 3];

  offers("a playlist of episodes in an attribute", /e03/, { net, files, streams: [load(hls(3))] }, video({ duration: lengths[2], addresses: three.map(hls).map(hint("attribute")) }));
  offers("download links for every episode", /e03/, { net, files, streams: [load(hls(3))] }, video({ duration: lengths[2], addresses: three.map((n) => mp4(n)).map(hint("link")) }));
  offers("… and the player has a plain file", /e03-1080/, { files }, video({ src: mp4(3), streamed: false, duration: lengths[2], addresses: three.map((n) => mp4(n, 1080)).map(hint("link", 1080)) }));

  const m = (n) => at(`/show/e0${n}/master.m3u8`);
  const masters = Object.fromEntries(lengths.flatMap((l, i) => [[m(i + 1), master([1280, 720, "720.m3u8"], ...(i === 1 ? [[1920, 1080, "1080.m3u8"]] : []))], [at(`/show/e0${i + 1}/720.m3u8`), vod(l)]]));
  offers("another episode comes in a better quality", /e03/, { net: masters, streams: [load(m(3))] }, video({ duration: lengths[2], addresses: three.map(m).map(hint("attribute")) }));

  const lecture = (n) => at(`/course/lecture-0${n}.mp4`);
  offers("not started yet, and a link to the next lecture", /lecture-03/, { files: { [lecture(3)]: [2911, 1280, 720], [lecture(4)]: [3344, 1920, 1080] } }, idle({ src: lecture(3), addresses: [3, 4].map(lecture).map(hint("link")) }));
  const size = (lines) => at(`/film-${lines}.mp4`);
  offers("not started yet, but the qualities in its <source>s are all its film", /film-1080/, { files: { [size(480)]: [60, 854, 480], [size(1080)]: [60, 1920, 1080] } }, idle({ src: size(480), addresses: [480, 1080].map((l) => hint("source", l)(size(l))) }));
  offers("nothing loaded yet, and the page's scripts name three episodes", "seenNotStarted", { net }, idle({ addresses: three.map(hls).map(hint("script")) }));
  offers("nothing loaded yet: the film wants a token, its preview does not", "seenNotStarted", { files: { [at("/77/preview.mp4")]: [8, 640, 360] } }, idle({ addresses: [at("/77/master.m3u8"), at("/77/preview.mp4")].map(hint("attribute")) }));

  const take = (n, lines) => at(`/gen/77/take${n}-${lines}.mp4`);
  offers("four takes of exactly 8 s", /take3-720/, { files: Object.fromEntries([1, 2, 3, 4].map((n) => [take(n, 1080), [8, 1920, 1080]])) }, video({ src: take(3, 720), streamed: false, duration: 8, addresses: [1, 2, 3, 4].map((n) => take(n, 1080)).map(hint("link", 1080)) }));
});

describe("live, next to other live streams", () => {
  const live = { duration: 90, growing: true };
  const earlier = other({ ...live }, -20_000); // another player, 20 s older than the clicked one
  const two = (url) => ({ net: { [url(1)]: onAir(500, 5, at("/p/1/")), [url(2)]: onAir(900, 5, at("/p/2/")) }, streams: [load(url(1), 100, 58_000), load(url(2), -19_900, 59_000)] });

  offers("numbered rooms", /live\/1\//, two((n) => at(`/live/${n}/index.m3u8`)), video({ ...live, others: [earlier] }));
  offers("channels named in the query", /channel=1/, two((n) => at(`/hls/index.m3u8?channel=${n}`)), video({ ...live, others: [earlier] }));
  offers("rooms of one event", /2026\/1\//, two((n) => at(`/live/devconf-2026/${n}/index.m3u8`)), video({ ...live, others: [earlier] }));
  offers("sessions that name the channel", /sid=1/, two((n) => at(`/play.m3u8?sid=${n}`)), video({ ...live, others: [earlier] }));
  {
    const net = { [at("/live/1/master.m3u8")]: master([1280, 720, "720.m3u8"]), [at("/live/1/720.m3u8")]: onAir(500), [at("/live/2/master.m3u8")]: master([1920, 1080, "1080.m3u8"]), [at("/live/2/1080.m3u8")]: onAir(900) };
    offers("one player, camera 2 before and camera 1 now", /live\/1\//, { net, streams: [load(at("/live/2/master.m3u8"), -19_900), load(at("/live/1/master.m3u8"))] }, video({ ...live, others: [before(live, -20_000)] }));
  }
  {
    const [m, v, cam] = [at("/channel/master.m3u8"), at("/channel/720.m3u8"), "https://cams.example/harbour/stream.m3u8"];
    const net = { [m]: master([1280, 720, "720.m3u8"]), [v]: onAir(100), [cam]: onAir(7000) };
    const channel = [load(m, -19_900), load(v, -19_800, 58_000)];
    offers("a webcam without a master, next to a channel that has one", /harbour/, { net, streams: [...channel, load(cam, 100, 59_000)] }, video({ ...live, others: [earlier] }));
    offers("… each in a frame of its own", /harbour/, { net, streams: [...channel.map((s) => ({ ...s, frameId: 3, documentId: "OTHER" })), load(cam, 100, 59_000)] }, video(live));
    offers("a clip of 95 s that nobody saw loading, next to that channel", "seenNothing", { net, streams: channel }, video({ duration: 95, others: [earlier] }));
    offers("the channel's player before it looks again: it shows as much as the playlist lists", /channel/, { net, streams: [load(m), load(v)] }, video({ duration: 30 }));
    // Twitch: the variants' addresses change, and the master as it is read now names others.
    const rotated = at("/v1/playlist/CtsE77.m3u8");
    offers("a variant under an address that its master no longer names", /channel\/master/, { net: { ...net, [rotated]: onAir(100) }, streams: [load(m, -300), load(rotated, 400, 59_000)] }, video(live));
  }
  {
    const cam = (n) => at(`/hls/cam${n}.m3u8`);
    const asked = [1, 2, 3].map((n) => ({ ...request(cam(n), 100), last: NOW + (n < 3 ? 58_000 : 100) }));
    offers("three cameras that began together, one of them off: no telling", "seenUnsure", { net: { [cam(1)]: onAir(500, 5, "cam1-"), [cam(2)]: onAir(800, 5, "cam2-") }, streams: [1, 2].map((n) => load(cam(n), 100, 58_000)) }, video({ ...live, others: [other(live), other({ ...live, duration: null }, 0)], requests: asked }));
  }
  {
    const [ad, tv] = ["https://ads.example/spot/index.m3u8", at("/tv/one/index.m3u8")];
    offers("a channel that lists 30 s, right after an advert of 30 s", /tv\/one/, { net: { [ad]: vod(30), [tv]: onAir(700, 5) }, streams: [load(ad, -31_000), load(tv)] }, video({ duration: 30, buffered: [[12, 30]], others: [before({ duration: 30 }, -31_100)] }));
  }
  {
    // hls.js counts from the first pieces it got; the playlist as it is read now begins later.
    const ch = (n) => at(`/hls/${n}/live.m3u8`);
    const pieces = (n, from) => [0, 1, 2].map((i) => request(at(`/hls/${n}/seg-${from + i}.ts`), 300 + i * 100));
    offers("two that began together, one of which has moved on: no telling", "seenUnsure", { net: { [ch("north")]: onAir(102), [ch("south")]: onAir(700) }, streams: [load(ch("north")), load(ch("south"))] }, video({ duration: 42, growing: true, buffered: [[12, 30]], others: [other({ duration: 30 })], requests: [...pieces("north", 102), ...pieces("south", 702)] }));
  }
  {
    const url = at("/event/720.m3u8");
    const m = at("/event/master.m3u8");
    const world = (text) => ({ net: { [m]: master([1280, 720, "720.m3u8"]), [url]: text }, streams: [load(m), load(url, 200, 59_000)] });
    offers("a broadcast from its first minute", /event/, world(vod(3600).replace("#EXT-X-ENDLIST\n", "")), video({ duration: 3600, growing: true }));
    offers("… that is over by now", /event/, world(vod(3600)), video({ duration: 3600, growing: true }));
    offers("… but not an advert as long as a channel has been on", "seenNothing", { net: { [at("/ad.m3u8")]: vod(36) }, streams: [load(at("/ad.m3u8"), -37_000)] }, video({ duration: 36, growing: true, others: [before({ duration: 36 }, -37_100)] }));
  }
});

describe("the film's own manifest cannot be read", () => {
  const [own, next] = [at("/own/index.m3u8"), at("/next/index.m3u8")];
  offers("the next episode was fetched with it", /own/, { net: { [next]: vod(1421.92) }, streams: [load(own), load(next, 200)] }, video({ duration: 1420.05 }));
  offers("the next clip of a feed was fetched with it", /own/, { net: { [next]: vod(31.2) }, streams: [load(own), load(next, 200)] }, video({ duration: 30 }));
  offers("a second player began later", /own/, { net: { [next]: vod(16.2) }, streams: [load(own), load(next, 20_000)] }, video({ duration: 15, others: [other({ duration: 16.2 }, 19_900)] }));
  offers("two players inside shadow roots: no clock, no list of others", /own/, { net: { [next]: vod(16.2) }, streams: [load(own), load(next, 20_000)] }, video({ duration: 15, count: 0, player: null, since: null, ready: null }));

  const api = "https://site.example/api/clip/77";
  const wrapped = { [api]: { text: JSON.stringify({ clip: { hls: vod(30, { name: at("/own/seg-") }) } }), type: "application/json" } };
  const asking = { duration: 30, requests: [request(api, 50, { by: "fetch", type: "application/json", size: 900 })] };
  const isOwn = ({ options }) => assert.ok(options[0].texts[options[0].url].includes("/own/seg-"));
  offers("it came inside JSON", /site\.example\/watch\/.+\.m3u8/, { net: wrapped }, video(asking), isOwn);
  offers("… and a frame of the page has a clip nearly as long", /site\.example\/watch\/.+\.m3u8/, { net: { ...wrapped, [next]: vod(31.2) }, streams: [{ ...load(next), frameId: 4, documentId: "OTHER" }] }, video(asking), isOwn);
  offers("… and so has this one, fetched ahead", /site\.example\/watch\/.+\.m3u8/, { net: { ...wrapped, [next]: vod(31.2) }, streams: [load(next, 200)] }, video(asking), isOwn);
  offers("a film of 8 s that nobody saw loading, and a clip of 10 s in pieces of 2.000", "seenNothing", { net: { [next]: vod(10, { piece: 2 }) }, streams: [load(next)] }, video({ duration: 8, others: [other({ duration: 15 })] }));
  offers("only the film of another player of this length was seen", "seenUnsure", { net: { [next]: vod(15) }, streams: [load(next, -30_000)] }, video({ duration: 15, others: [other({ duration: 15 }, -30_100)] }));
  offers("… but this very element had it before", /next/, { net: { [next]: vod(15) }, streams: [load(next, -30_000)] }, video({ duration: 15, others: [before({ duration: 15 }, -30_100)] }));
});

describe("what in an address names the film", () => {
  const url = (q) => `https://api.example/hls/play.m3u8${q}`;
  const lengths = [31, 47, 22];
  const [clicked, ...others] = lengths.map((duration, i) => other({ player: i + 1, duration }, i * 100));
  for (const [name, q] of [["?hash=", (n) => `?hash=${["ab12", "cd34", "ef56"][n]}`], ["?id=", (n) => `?id=${n + 1}`]]) {
    offers(`a feed whose clips differ in ${name}`, new RegExp(q(0).slice(1)), { net: Object.fromEntries(lengths.map((l, i) => [url(q(i)), vod(l)])), streams: lengths.map((_, i) => load(url(q(i)), 100 + i * 100)) }, video({ ...clicked, others }));
  }
  offers("the next episode, fetched ahead near the end: ?s=1&e=4", /e=3/, { net: { [url("?s=1&e=3")]: vod(1420.05), [url("?s=1&e=4")]: vod(1421.92) }, streams: [load(url("?s=1&e=3")), load(url("?s=1&e=4"), 1_390_000)] }, video({ duration: 1420.05 }));

  // Every playlist of this API has one path.
  const [m, v] = [(id) => `https://api.example/master.m3u8?video=${id}`, (id) => `https://api.example/playlist.m3u8?video=${id}&q=720`];
  const api = { net: Object.fromEntries([1, 2].flatMap((id) => [[m(id), master([1280, 720, v(id)])], [v(id), vod(15, { name: `piece.ts?video=${id}&n=` })]])), streams: [1, 2].flatMap((id) => [load(m(id), id * 100), load(v(id), id * 100 + 50)]) };
  offers("two clips of one length that differ in ?video= only, begun together: no telling", "seenUnsure", api, video({ duration: 15, others: [other({ duration: 15 })] }));

  const folder = (n, lines) => at(`/videos/${n}/${lines}.m3u8`);
  const net = { [at("/videos/7/master.m3u8")]: master([1280, 720, "720.m3u8"]), [folder(7, 720)]: vod(15), [at("/videos/8/master.m3u8")]: master([1920, 1080, "1080.m3u8"]), [folder(8, 1080)]: vod(15.2) };
  offers("numbered films, 0.2 s apart", /videos\/7/, { net, streams: [load(at("/videos/7/master.m3u8")), load(at("/videos/8/master.m3u8"), 200)] }, video({ duration: 15, others: [other({ duration: 15.2, width: 1920, height: 1080 }, 100)] }));
});

describe("clips of one length", () => {
  const url = (n) => at(`/clips/${["ant", "bee", "cat"][n]}/index.m3u8`);
  // `fetched`: when each clip's playlist was asked for; `pieces`: how many pieces of each.
  const feed = (fetched, pieces, lengths = [8, 8, 8]) => ({
    world: { net: Object.fromEntries(lengths.map((l, n) => [url(n), vod(l, { piece: 4 })])), streams: fetched.map((t, n) => load(url(n), t)) },
    requests: fetched.flatMap((t, n) => Array.from({ length: pieces[n] }, (_, i) => request(url(n).replace("index.m3u8", `seg-${i}.ts`), t + 80 + i * 60))),
  });
  const plays = (title, right, { world, requests }, v) => offers(title, right, world, video({ duration: 8, ...v, requests }));
  const ant = before({ duration: 8 }, -9100);

  plays("the next one was fetched ahead, all of it", "seenUnsure", feed([50, 120], [2, 2]), { buffered: [[0, 8]] });
  plays("… of both the first piece so far", "seenUnsure", feed([50, 120], [1, 1]), { buffered: [[0, 4]] });
  plays("… of the next one only the playlist", /ant/, feed([50, 120], [2, 0]), { buffered: [[0, 8]] });
  plays("… and nobody saw any pieces", "seenUnsure", feed([50, 120], [0, 0]), {});
  plays("the second one plays, the third is being fetched", "seenUnsure", feed([-20_000, -9000, 150], [2, 1, 1]), { buffered: [[0, 4]], others: [ant] });
  plays("of 8, 11 and 14 s the second", /bee/, feed([-20_000, -9000, 150], [2, 1, 1], [8, 11, 14]), { duration: 11, buffered: [[0, 4]], others: [ant] });
  plays("… clicked before the player knows its length", "seenNotStarted", feed([-20_000, -9000, 150], [2, 1, 1], [8, 11, 14]), { duration: null, ready: null, width: 0, height: 0, others: [ant] });

  const mp4 = (n) => at(`/out/${["ant", "bee", "cat"][n]}.mp4`);
  offers("three players that began together: the files in the page's scripts are no answer either", "seenUnsure", { net: Object.fromEntries([0, 1, 2].map((n) => [url(n), vod(8)])), files: Object.fromEntries([0, 1, 2].map((n) => [mp4(n), [8, 1280, 720]])), streams: [0, 1, 2].map((n) => load(url(n))) }, video({ duration: 8, count: 3, others: [other({ duration: 8 }), other({ player: 3, duration: 8 })], addresses: [0, 1, 2].map(mp4).map(hint("script")) }));

  // Each player asks for its own a moment after it began.
  const inTurn = [0, 1, 2].map((i) => other({ player: i, duration: 8 }, i * 550));
  for (const i of [0, 1, 2]) plays(`three players that began half a second apart, number ${i + 1}`, new RegExp(["ant", "bee", "cat"][i]), feed([300, 850, 1430], [0, 0, 0]), { ...inTurn[i], others: inTurn.filter((l) => l !== inTurn[i]) });
  plays("… but asked as they pleased", "seenUnsure", feed([900, 850, 1430], [0, 0, 0]), { ...inTurn[1], others: [inTurn[0], inTurn[2]] });
});

describe("a wall of clips", () => {
  test("each of forty that began together, by its length", async () => {
    const clips = Array.from({ length: 40 }, (_, i) => ({ m: at(`/c/${1000 + i}/master.m3u8`), v: at(`/c/${1000 + i}/720.m3u8`), duration: 8 + ((i * 37) % 50) + (i % 7) / 10, load: { player: i, since: NOW + 85 + i, ready: NOW + 600 + i * 9 } }));
    const net = Object.fromEntries(clips.flatMap((c) => [[c.m, master([1280, 720, "720.m3u8"])], [c.v, vod(c.duration)]]));
    const requests = clips.flatMap((c, i) => [request(c.m, i * 2), request(c.v, 180 + i * 3)]);
    for (const c of clips) {
      browser({ net, streams: requests.slice(-40).map((r) => ({ url: r.url, first: r.first, time: r.last })) }); // (the worker notes only the last 40)
      const { options } = await ask(video({ ...c.load, duration: c.duration, count: 40, requests, others: clips.filter((o) => o !== c).map((o) => other({ ...o.load, duration: o.duration })) }));
      assert.equal(options[0]?.url, c.m);
    }
  });

  test("the hundredth clip of a feed: those of minutes ago are not read again", async () => {
    // Every three seconds another one, in the same player; the page keeps no copies.
    const clips = Array.from({ length: 100 }, (_, i) => ({ url: at(`/c/${1000 + i}/index.m3u8`), duration: 8 + ((i * 37) % 50) + 0.3, from: (i - 99) * 3000 }));
    const { asked } = browser({ net: Object.fromEntries(clips.map((c) => [c.url, vod(c.duration)])), streams: clips.slice(-40).map((c) => load(c.url, c.from + 100)) });
    const { options } = await ask(video({ duration: clips[99].duration, requests: clips.map((c) => request(c.url, c.from + 100)), others: clips.slice(-60, -1).map((c) => before({ duration: c.duration }, c.from)) }));
    assert.equal(options[0]?.url, clips[99].url);
    assert.ok(new Set(asked).size <= 33, `${new Set(asked).size} read`);
  });
});

describe("picture and sound in playlists of their own", () => {
  const parts = (picture, sound, [p, s]) => ({ [picture]: vod(p, { ending: ".m4s", name: "v-" }), [sound]: vod(s, { ending: ".m4s", name: "a-" }) });
  // The master that was offered, as the offscreen document gets it.
  const joins = (...names) => ({ options }) => names.forEach((name) => assert.ok(options[0].texts[options[0].url].includes(name)));
  {
    // Akamai: the master's token is good for a moment, the one it writes into its playlists' addresses for hours.
    const pass = "/hdntl=exp=1800086400~acl=%2fv%2f77%2f*~hmac=cd34/v/77";
    const [m, picture, sound] = [at("/v/77/master.m3u8?hdnts=exp=1800000060~hmac=ab12"), at(`${pass}/video/720/playlist.m3u8`), at(`${pass}/audio/en/playlist.m3u8`)];
    const streams = [load(m), load(picture, 200), load(sound, 210)];
    offers("the master is gone, what it named still answers", /m3u8/, { net: parts(picture, sound, [60, 60]), streams }, video(), joins(picture, sound));
    offers("… after an advert, and they differ a little", /m3u8/, { net: parts(picture, sound, [60.06, 60.01]), streams }, video({ duration: 60.02, others: [before({ duration: 15 }, -20_000)] }), joins(picture, sound));
    offers("only the sound can be read: that alone is no film", "seenNothing", { net: { [sound]: vod(60, { ending: ".aac" }) }, streams: [load(sound, 210)] }, video());
  }
  {
    const [picture, sound] = [at("/f/9a7/video_1.m3u8"), at("/f/9a7/audio_en.m3u8")];
    const text = `#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="English",URI="${sound}"\n#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="a"\n${picture}\n`;
    const address = "blob:https://site.example/77";
    offers("the page put the master together itself: a blob: address the player names", /m3u8/, { net: parts(picture, sound, [60.06, 60.01]), streams: [load(picture), load(sound, 230)], player: [{ url: address, type: "", lines: 0 }], blob: { [address]: { text } } }, video({ duration: 60.06 }), joins(picture, sound));
  }
});

describe("one film under several addresses", () => {
  const token = (t) => at(`/t0k3n-${t}/77/master.m3u8`);
  const twice = (seconds) => ({ net: Object.fromEntries(["aaa", "bbb"].flatMap((t) => [[token(t), master([1280, 720, "720.m3u8"])], [token(t).replace("master", "720"), vod(seconds)]])), streams: [load(token("aaa")), load(token("bbb"), 200)] });
  offers("the only player asked twice, with a token in the path", /77/, twice(60.06), video({ duration: 60.06 }));
  offers("… and the length is one that many clips have: no telling", "seenUnsure", twice(60), video());

  const mpd = '<MPD type="static" mediaPresentationDuration="PT60S"><Period><AdaptationSet mimeType="video/mp4"><Representation id="1" width="1280" height="720"/></AdaptationSet></Period></MPD>';
  offers("HLS and DASH", /77/, { net: { [at("/f/77/hls/master.m3u8")]: master([1280, 720, "720.m3u8"]), [at("/f/77/hls/720.m3u8")]: vod(60), [at("/f/77/dash/manifest.mpd")]: mpd }, streams: [load(at("/f/77/hls/master.m3u8")), load(at("/f/77/dash/manifest.mpd"))] }, video());
  const hosts = Object.fromEntries(["a", "b"].flatMap((h) => [[`https://${h}.example/films/heat/master.m3u8`, master([1280, 720, "720.m3u8"])], [`https://${h}.example/films/heat/720.m3u8`, vod(60)]]));
  offers("two servers", /heat/, { net: hosts, streams: ["a", "b"].map((h) => load(`https://${h}.example/films/heat/master.m3u8`)) }, video({ others: [before({ duration: 15 }, -20_000)] }));
  const lead = ["https://api.example/v/77.m3u8", "https://edge7.example/films/77/master.m3u8"];
  offers("an address that leads on to another server", /77/, { net: { [lead[0]]: master([1280, 720, "720.m3u8"]), [lead[1]]: master([1280, 720, "720.m3u8"]), "https://edge7.example/films/77/720.m3u8": vod(60), [at("/next/index.m3u8")]: vod(60.7) }, streams: [...lead, "https://edge7.example/films/77/720.m3u8", at("/next/index.m3u8")].map((url) => load(url)) }, video());
});

describe("manifests that say things their own way", () => {
  const url = at("/f/77/index.m3u8");
  const film = (text, v) => [/77/, { net: { [url]: text }, streams: [load(url)] }, video(v)];
  offers("lengths in whole seconds, and the player has corrected 620 s to 611.3", ...film(vod(620, { piece: 10, whole: true }), { duration: 611.3 }));
  offers("… or grown from 1200 to 1201.2 s at the end", ...film(vod(1200, { piece: 10, whole: true }), { duration: 1201.2, growing: true }));
  offers("adverts cut into the film", ...film(vod(1200).replace("#EXTINF:6.00000,\nseg-100.ts", `#EXT-X-DISCONTINUITY\n${Array.from({ length: 5 }, (_, i) => `#EXTINF:6.0,\nhttps://ads.example/${i}.ts\n`).join("")}#EXT-X-DISCONTINUITY\n#EXTINF:6.00000,\nseg-100.ts`), { duration: 1230 }));
  const token = `.ts?X-Amz-Credential=${"A".repeat(60)}&X-Amz-Security-Token=${"b".repeat(1200)}&X-Amz-Signature=${"c".repeat(64)}`;
  offers("two hours in small pieces with long signatures: 5 MB", ...film(vod(7207.2, { piece: 2.002, ending: token }), { duration: 7207.2 }));

  {
    // Written as 6.0 where it is 6.006; the player knows by now.
    const pieces = [0, 1, 2, 3, 4].map((n) => request(at(`/f/77/seg-${n}.ts`), 300 + n * 50));
    const hour = (duration, more) => [{ net: { [url]: vod(3600) }, streams: [load(url)] }, video({ duration, buffered: [[0, 30]], requests: pieces, ...more })];
    offers("an hour that is 3.6 s longer than its playlist says", /77/, ...hour(3603.6));
    offers("… next to a clip of half a minute", /77/, ...hour(3603.6, { count: 2, others: [other({ duration: 30 })] }));
    offers("… but not next to a player whose film it is", "seenPieces", ...hour(3603.6, { count: 2, others: [other({ duration: 3600 })] }));
  }

  const [m, v, i] = ["master", "720", "iframes"].map((n) => at(`/f/78/${n}.m3u8`));
  const ad = "https://ads.example/spot/index.m3u8";
  const pictures = `#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXT-X-I-FRAMES-ONLY\n${Array.from({ length: 10 }, (_, n) => `#EXTINF:6.00000,\n#EXT-X-BYTERANGE:9400@376\nseg-${n}.ts\n`).join("")}#EXT-X-ENDLIST\n`;
  offers("pictures for the seek bar in a playlist of their own", /master/, { net: { [ad]: vod(30), [m]: master([1280, 720, "720.m3u8"]), [v]: vod(60), [i]: pictures }, streams: [load(ad, -31_000), load(m), load(v), load(i, 400)] }, video({ others: [before({ duration: 30 }, -31_100)] }));

  const [a, b] = [at("/tv/heat/master.m3u8"), at("/tv/ronin/master.m3u8")];
  const net = { [a]: master([1440, 1080, "v.m3u8"]), [at("/tv/heat/v.m3u8")]: vod(30), [b]: master([1920, 1080, "v.m3u8"]), [at("/tv/ronin/v.m3u8")]: vod(30) };
  offers("a picture stored as 1440x1080 and shown as 1920x1080", /heat/, { net, streams: [load(a), load(b, 200)] }, video({ duration: 30, width: 1920, height: 1080, buffered: [[0, 30]], requests: [0, 1, 2, 3, 4].map((n) => request(at(`/tv/heat/seg-${n}.ts`), 300 + n * 50)) }));

  test("a server that says nothing holds up the answer once, not six times", async () => {
    const dead = "https://dead.example/x/index.m3u8";
    const { timeout } = AbortSignal;
    AbortSignal.timeout = (ms) => timeout.call(AbortSignal, ms / 50);
    try {
      const { asked } = browser({ net: { [url]: { text: vod(60), inPageOnly: true }, [dead]: { silent: true } }, streams: [load(url), load(dead)] });
      const { options } = await ask(video());
      assert.equal(options[0].url, url);
      assert.equal(asked.filter((u) => u === dead).length, 1);
    } finally {
      AbortSignal.timeout = timeout;
    }
  });
  offers("an address that ends in .mpd, but answers with JSON that has the manifest inside", /site\.example\/watch\/.+\.m3u8/, { net: { [at("/api/film.mpd")]: { text: JSON.stringify({ stream: vod(60, { name: at("/f/") }) }), type: "application/json" } }, streams: [load(at("/api/film.mpd"))] }, video(), ({ options }) => assert.ok(options.every((o) => !o.url.includes("film.mpd"))));
});

describe("players that never say how long their film is (Steam)", () => {
  // Three trailers in one place, each in a player of its own. The <video> says
  // it has no end, although the manifest gives a length.
  const folder = (id) => `https://video.example/store_trailers/620/${id}/1750108721`;
  const mpd = (seconds, codecs) => `<MPD type="static" mediaPresentationDuration="PT${seconds}S"><Period start="PT0.0S"><AdaptationSet contentType="video">${[[0, 940, 528], [1, 854, 480]].map(([id, w, h]) => `<Representation id="${id}" mimeType="video/mp4" codecs="${codecs}" width="${w}" height="${h}"><SegmentTemplate timescale="1000000" duration="3000000" media="dash/chunk-stream$RepresentationID$-$Number%05d$.m4s" startNumber="1"/></Representation>`).join("")}</AdaptationSet></Period></MPD>`;
  const trailers = [[3746, 105.6, 0], [5096, 75.9, 5000], [7495, 103.9, 87_000]].map(([id, seconds, from]) => ({ id, seconds, from, url: `${folder(id)}/dash_av1.mpd?t=16827${id}` }));
  const net = Object.fromEntries(trailers.flatMap((t) => [[t.url, mpd(t.seconds, "av01.0.04M.08")], [`${folder(t.id)}/dash_h264.mpd?t=16827${t.id}`, mpd(t.seconds, "avc1.64001f")]]));
  const streams = trailers.map((t) => load(t.url, t.from));
  const chunks = (id, count, from) => Array.from({ length: count }, (_, i) => request(`${folder(id)}/dash/chunk-stream1-${String(i + 1).padStart(5, "0")}.m4s`, from + 200 + i * 900));
  const endless = { duration: null, live: true };
  const loads = trailers.map((t, i) => other({ ...endless, player: i + 1 }, t.from));
  const requests = [...chunks(3746, 2, 0), ...chunks(5096, 22, 5000), ...chunks(7495, 11, 87_000)];
  const playing = (i, held, more) => video({ ...endless, ...loads[i], requests, buffered: [[0, held]], others: loads.filter((l) => l !== loads[i]), count: 3, ...more });

  offers("the first of three", /3746/, { net, streams }, playing(0, 6));
  offers("the second", /5096/, { net, streams }, playing(1, 66));
  offers("the third", /7495/, { net, streams }, playing(2, 33));
  offers("the same in H.264, which the page names in the same folder, first", /5096.*h264/, { net, streams }, playing(1, 66, { addresses: trailers.flatMap((t) => ["dash_av1", "dash_h264"].map((n) => hint("page")(`${folder(t.id)}/${n}.mpd?t=16827${t.id}`))) }), ({ options }) => {
    assert.ok(options.every((o) => o.url.includes("5096")));
    assert.equal(options[0].duration, 75.9);
  });
  offers("a file that the page names somewhere is not taken for it, though nothing says how long the film is", /5096/, { net, streams, files: { [at("/micro.mp4")]: [6, 940, 528], [at("/other.mp4")]: [103.9, 1920, 1080] } }, playing(1, 66, { addresses: [at("/micro.mp4"), at("/other.mp4")].map(hint("attribute")) }));

  const tv = at("/broadcast/index.m3u8");
  offers("… next to a broadcast in the same page", /5096/, { net: { ...net, [tv]: onAir(500) }, streams: [load(tv, -60_000, 60_000), ...streams] }, playing(1, 66, { others: [other({ ...endless, player: 9 }, -60_100), loads[0], loads[2]] }));
  offers("the broadcast itself", /broadcast/, { net: { ...net, [tv]: onAir(500) }, streams: [load(tv, 5100, 60_000), ...streams] }, playing(1, 20, { buffered: [[12, 30]], requests: [...requests.filter((r) => !r.url.includes("5096")), request(at("/broadcast/seg-500.ts"), 5300)], others: [loads[0], loads[2]] }));
  offers("a broadcast nobody saw, after an advert that is known", "seenPieces", { net: { [at("/ad.m3u8")]: vod(15) }, streams: [load(at("/ad.m3u8"), -15_500)] }, video({ ...endless, buffered: [[0, 18]], others: [before({ duration: 15 }, -15_600)], requests: [0, 1, 2].map((n) => request(at(`/seg-${n}.ts`), -15_300 + n * 100)) }));
  {
    // Two such players that began together, and each has its first seconds.
    const both = [3746, 5096].flatMap((id) => chunks(id, 2, 0));
    const together = trailers.slice(0, 2).map((t) => load(t.url, 0));
    offers("two that began together: no telling", "seenUnsure", { net, streams: together }, playing(0, 6, { requests: both, others: [other({ ...endless, player: 2 }, 0)] }));
    offers("… and only the other one's manifest was seen", "seenUnsure", { net, streams: together.slice(1) }, playing(0, 6, { requests: both, others: [other({ ...endless, player: 2 }, 0)] }));
  }
});

describe("a player that is there, but was never started (Wikipedia)", () => {
  // Its address is already a blob:, and there is nothing in it.
  const waiting = (more) => video({ duration: null, width: 0, height: 0, ready: null, ...more });
  const files = [["480p.vp9.webm", 480], ["720p.vp9.webm", 720]].map(([name, lines]) => ({ url: at(`/transcoded/Bridge.ogv/Bridge.ogv.${name}`), type: 'video/webm; codecs="vp9, opus"', lines }));
  const known = Object.fromEntries(files.map((f) => [f.url, [150.3, (f.lines * 4) / 3, f.lines]]));
  offers("its player object knows the files", /720p/, { files: known, player: files }, waiting({ count: 3 }));
  offers("nothing says what it is going to play", "seenNotStarted", {}, waiting());
  offers("what a script of the page names is not enough when there are other players", "seenNotStarted", { files: known }, waiting({ count: 3, addresses: files.map((f) => hint("script")(f.url)) }));
});
