// Media made up on the spot, for tests that are about times only: every packet
// is a byte or two of nothing, so no decoder would play it.

import { BufferTarget, EncodedAudioPacketSource, EncodedPacket, EncodedVideoPacketSource, Mp4OutputFormat, Output } from "mediabunny";

const hex = (s) => Uint8Array.from(Buffer.from(s, "hex"));
const PICTURE = {
  codec: "avc1.64001e",
  codedWidth: 640,
  codedHeight: 360,
  description: hex("0164001effe1001a6764001eacd940a02ff970110000030001000003003c0f162d9601000468efbcb0fdf8f800"),
};
const SOUND = { codec: "mp4a.40.2", numberOfChannels: 2, sampleRate: 48000, description: hex("119056e500") };

export const FPS = 25;
export const FRAME = 1024 / 48000; // seconds of a sound frame

/** Pictures from `from` on; `at(i)` gives other times than one after the other. */
export const pictures = (from, count, { at = (i) => from + i / FPS, mark = 0 } = {}) =>
  Array.from({ length: count }, (_, i) => new EncodedPacket(Uint8Array.of(mark, i & 255), i ? "delta" : "key", at(i), 1 / FPS));

export const sounds = (from, count, { mark = 0 } = {}) =>
  Array.from({ length: count }, (_, i) => new EncodedPacket(Uint8Array.of(mark, i & 255), "key", from + i * FRAME, FRAME));

/** A segment that needs no init section, with the packets of { video, audio }. */
export async function segment({ video, audio, sound = SOUND }) {
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: "fragmented" }), target: new BufferTarget() });
  const tracks = [];
  if (video) tracks.push([new EncodedVideoPacketSource("avc"), video, PICTURE]);
  if (audio) tracks.push([new EncodedAudioPacketSource("aac"), audio, sound]);
  for (const [source, , config] of tracks) config === PICTURE ? output.addVideoTrack(source) : output.addAudioTrack(source);
  await output.start();
  await Promise.all(
    tracks.map(async ([source, packets, decoderConfig]) => {
      for (const packet of packets) await source.add(packet, { decoderConfig });
      source.close();
    })
  );
  await output.finalize();
  return new Uint8Array(output.target.buffer);
}
