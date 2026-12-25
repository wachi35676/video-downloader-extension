// For generic-service.html: passes every request on, and answers /kept/ itself
// with what no server has under that address.
addEventListener("install", () => skipWaiting());
addEventListener("activate", (e) => e.waitUntil(clients.claim()));

let film = null;
const bytes = async () => (film ??= new Uint8Array(await (await fetch("/xor/film.mp4")).arrayBuffer()).map((b) => b ^ 0x5a));

async function kept(request) {
  const { pathname, origin } = new URL(request.url);
  if (pathname.endsWith(".m3u8")) {
    const text = await (await fetch("/xor/film/master.m3u8")).arrayBuffer();
    const plain = new TextDecoder().decode(new Uint8Array(text).map((b) => b ^ 0x5a));
    return new Response(plain.replace(/^(?!#)(.+)$/gm, (line) => `${origin}/m/film/${line}`), { headers: { "content-type": "application/vnd.apple.mpegurl" } });
  }
  // In small ranges, as those apps do.
  const all = await bytes();
  const from = Number(request.headers.get("range")?.match(/bytes=(\d+)/)?.[1] ?? 0);
  const part = all.slice(from, from + 256 * 1024);
  return new Response(part, { status: 206, headers: { "content-type": "video/mp4", "content-length": part.length, "content-range": `bytes ${from}-${from + part.length - 1}/${all.length}`, "accept-ranges": "bytes" } });
}

addEventListener("fetch", (e) => {
  const { pathname } = new URL(e.request.url);
  e.respondWith(pathname.startsWith("/kept/") ? kept(e.request) : fetch(e.request));
});
