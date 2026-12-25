// The request YouTube's player makes for the next piece of a video (SABR),
// built from scratch: which files it wants, and its token.

import { VideoPlaybackAbrRequest } from "googlevideo/protos";

/** Token sizes, in bytes, as seen on 25 December 2026: a real one, and the stand-in sent before it is ready. */
export const REAL = 99;
export const STAND_IN = 10;

/** @returns {string} the body, base64 */
export function playerRequest({ stamp, token, video = 136, audio = 251, buffered = false }) {
  const id = (itag) => ({ itag, lastModified: stamp });
  const range = (itag) => ({ formatId: id(itag), startTimeMs: "0", durationMs: "5000", startSegmentIndex: 0, endSegmentIndex: 1 });
  const message = {
    selectedFormatIds: buffered ? [id(video), id(audio)] : [],
    bufferedRanges: buffered ? [range(video), range(audio)] : [],
    preferredVideoFormatIds: [id(video)],
    preferredAudioFormatIds: [id(audio)],
    preferredSubtitleFormatIds: [],
    videoPlaybackUstreamerConfig: new Uint8Array(2000).fill(7),
    streamerContext: { ...(token && { poToken: token }), clientInfo: { clientName: 1, clientVersion: "2.0" }, sabrContexts: [], unsentSabrContexts: [] },
    field1000: [],
  };
  return Buffer.from(VideoPlaybackAbrRequest.encode(message).finish()).toString("base64");
}
