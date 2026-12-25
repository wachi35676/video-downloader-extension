// For generic-handle.html: reads the manifest and feeds the player from here.
const source = new MediaSource();
source.addEventListener("sourceopen", async () => {
  await (await fetch("/m/red/stream.mpd")).text();
  const track = async (type, n, count) => {
    const buffer = source.addSourceBuffer(type);
    const urls = [`/m/red/init-stream${n}.m4s`, ...Array.from({ length: count }, (_, i) => `/m/red/chunk-stream${n}-0000${i + 1}.m4s`)];
    return async () => {
      for (const url of urls) {
        buffer.appendBuffer(await (await fetch(url)).arrayBuffer());
        await new Promise((r) => buffer.addEventListener("updateend", r, { once: true }));
      }
    };
  };
  const tracks = [await track('video/mp4; codecs="avc1.64001f"', 0, 5), await track('audio/mp4; codecs="mp4a.40.2"', 1, 5)];
  await Promise.all(tracks.map((run) => run()));
  source.endOfStream();
});
postMessage(source.handle, [source.handle]);
