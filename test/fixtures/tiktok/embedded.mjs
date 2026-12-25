// A post of posts.json the way the player for other sites gets it (/embed/v2/<id>
// and /player/v1/<id>). embedded.json is a real one, from December 2026.
export const embedded = ({ id, desc, author, video }) => ({
  id_str: id,
  desc,
  aweme_type: 0,
  author_info: { unique_id: author.uniqueId, nickname: "Someone" },
  video_info: {
    uri: "v0",
    meta: { duration: video.duration, ratio: "720p", width: video.width, height: video.height },
    url_list: video.PlayAddrStruct?.UrlList,
    profiles: video.bitrateInfo?.map(({ PlayAddr: a, CodecType, Bitrate, Format, GearName }) => ({
      codec_type: CodecType,
      bitrate: Bitrate,
      gear_name: GearName,
      play_addr: { url_list: a.UrlList, url_key: a.UrlKey, width: a.Width, height: a.Height },
      video_extra: Format === "dash" ? '{"base_range_info":{"init_range":"0-899","index_range":"900-1299"}}' : '{"PktOffsetMap":""}',
    })),
  },
});
