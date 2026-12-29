import { expect, it, vi } from "vitest";
import {
  buildVideoStreamUrls,
  getItems,
  getPlaybackInfo,
  isGraphicalSubtitleCodec,
  pickPreferredMediaStream,
  resolveDefaultSubtitleStream,
} from "../src/services/jellyfinApi";
import { backendApiRequest } from "../src/services/bridge";
import type { MediaStream, ServerAccount } from "../src/types/media";

vi.mock("../src/services/bridge", () => ({
  getRuntimeProxyCapability: () => "cap",
  backendApiRequest: vi.fn(),
}));

const account: ServerAccount = {
  id: "local", name: "A", serverUrl: "https://media.example/custom/", serverType: "jellyfin",
  username: "a", userId: "a", accessToken: "current+token", isAdmin: false, acceptInvalidCerts: false,
};

it("播放协商保留零号字幕、指定音轨与限速，使用轻量 HLS 支持的混流格式", async () => {
  await getPlaybackInfo(account, "item", {
    mediaSourceId: "source", audioStreamIndex: 3, subtitleStreamIndex: 0, maxStreamingBitrate: 120_000,
  });
  expect(backendApiRequest).toHaveBeenCalledWith(
    account.id, "POST", "/Items/item/PlaybackInfo",
    { UserId: account.userId, MediaSourceId: "source", AudioStreamIndex: "3", SubtitleStreamIndex: "0", MaxStreamingBitrate: "120000" },
    { DeviceProfile: expect.objectContaining({
      MaxStreamingBitrate: 120_000,
      SubtitleProfiles: expect.arrayContaining([
        { Format: "vtt", Method: "External" },
        { Format: "subrip", Method: "External" },
      ]),
      TranscodingProfiles: expect.arrayContaining([expect.objectContaining({
        Protocol: "hls", Container: "ts", VideoCodec: "h264", AudioCodec: "aac",
      })]),
    }) },
  );
});

it("手动切换 HLS 时按服务器的音轨索引请求混流", () => {
  const { webHlsUrl } = buildVideoStreamUrls({
    account, proxyPort: 3000, item: { Id: "item", Type: "Movie", Name: "Film" },
    mediaSource: { Id: "source" }, audioStreamIndex: 3, playSessionId: "session",
  });
  expect(Object.fromEntries(new URL(webHlsUrl).searchParams)).toMatchObject({
    MediaSourceId: "source", PlaySessionId: "session", AudioStreamIndex: "3",
    VideoCodec: "h264", AudioCodec: "aac", SegmentContainer: "ts",
  });
});

it("服务器的转码清单编码不兼容时可绕过服务端 URL 强制请求 H.264/AAC", () => {
  const { webHlsUrl } = buildVideoStreamUrls({
    account,
    proxyPort: 3000,
    item: { Id: "item", Type: "Movie", Name: "Film" },
    mediaSource: {
      Id: "source",
      TranscodingUrl: "/Videos/item/master.m3u8?VideoCodec=hevc&AudioCodec=eac3",
    },
    audioStreamIndex: 2,
    forceTranscodeHls: true,
  });
  const url = new URL(webHlsUrl);
  expect(url.pathname).toBe("/proxy/cap/local/Videos/item/master.m3u8");
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    MediaSourceId: "source",
    VideoCodec: "h264",
    AudioCodec: "aac",
    SegmentContainer: "ts",
    AudioStreamIndex: "2",
  });
});

function hls(proxyPort: number, path: string) {
  const { webHlsUrl } = buildVideoStreamUrls({
    account, proxyPort, item: { Id: "item", Type: "Movie", Name: "Film" },
    mediaSource: { Id: "src", TranscodingUrl: `${path}?Api_Key=old&ApiKey=old2&token=other&AudioStreamIndex=2` },
  });
  return new URL(webHlsUrl);
}

it("无代理的转码地址只使用当前账号令牌，保留音轨和服务器前缀", () => {
  const url = hls(0, "/custom/Videos/item/master.m3u8");
  expect([...url.searchParams]).toEqual([
    ["AudioStreamIndex", "2"], ["MediaSourceId", "src"], ["api_key", account.accessToken],
  ]);
  expect(url.pathname).toBe("/custom/Videos/item/master.m3u8");
});

it("代理转码地址去除旧令牌与服务器前缀，代理自行鉴权", () => {
  const url = hls(3000, "/custom/Videos/item/master.m3u8");
  expect(url.href).toBe("http://127.0.0.1:3000/proxy/cap/local/Videos/item/master.m3u8?AudioStreamIndex=2&MediaSourceId=src");
});

it.each([0, 3])("切换到音轨 %i 时修正服务端 HLS 地址中的片源和会话", (audioStreamIndex) => {
  const { webHlsUrl } = buildVideoStreamUrls({
    account, proxyPort: 3000, item: { Id: "item", Type: "Movie", Name: "Film" },
    audioStreamIndex,
    mediaSource: {
      Id: "src",
    TranscodingUrl: "/Videos/item/master.m3u8?PlaySessionId=stale&MediaSourceId=old&audioStreamIndex=2&AudioStreamIndex=1&VideoCodec=hevc",
    },
    playSessionId: "fresh-session",
  });
  const params = new URL(webHlsUrl).searchParams;
  expect(Object.fromEntries(params)).toMatchObject({
    MediaSourceId: "src",
    PlaySessionId: "fresh-session",
    VideoCodec: "hevc",
    AudioStreamIndex: String(audioStreamIndex),
  });
  expect(params.get("PlaySessionId")).not.toBe("stale");
});

it("绝对转码地址不改变账号指定的服务器", () => {
  const url = hls(0, "https://other.example/emby/Videos/item/master.m3u8");
  expect(url.origin).toBe("https://media.example");
  expect(url.pathname).toBe("/custom/Videos/item/master.m3u8");
});

it("图形字幕启用烧录参数，matroska 容器规范化为 mkv", () => {
  expect(isGraphicalSubtitleCodec("pgssub")).toBe(true);
  expect(isGraphicalSubtitleCodec("dvdsub")).toBe(true);
  expect(isGraphicalSubtitleCodec("ass")).toBe(false);
  expect(isGraphicalSubtitleCodec("subrip")).toBe(false);

  const { webDirectUrl, webHlsUrl } = buildVideoStreamUrls({
    account,
    proxyPort: 3000,
    item: { Id: "item", Type: "Movie", Name: "Film" },
    mediaSource: { Id: "source", Container: "matroska,webm" },
    subtitleStreamIndex: 5,
    burnInSubtitle: true,
    forceTranscodeHls: true,
  });
  expect(new URL(webDirectUrl).pathname).toContain("/Videos/item/stream.mkv");
  expect(new URL(webHlsUrl).searchParams.get("SubtitleStreamIndex")).toBe("5");
  expect(new URL(webHlsUrl).searchParams.get("SubtitleMethod")).toBe("Encode");
});

it("首选音轨/字幕语言按配置优先级匹配 ISO 639-1/639-2 别名", () => {
  const streams: MediaStream[] = [
    { Index: 1, Type: "Audio", Language: "eng", IsDefault: true },
    { Index: 2, Type: "Audio", Language: "ja" },
    { Index: 3, Type: "Audio", Language: "zh-CN" },
  ];
  expect(pickPreferredMediaStream(streams, "chi,jpn,eng")?.Index).toBe(3);
  expect(pickPreferredMediaStream(streams, "jpn,eng")?.Index).toBe(2);
  expect(pickPreferredMediaStream(streams, "fra")?.Index).toBeUndefined();
});

it("海报墙批量查询不携带重型 People 与 MediaStreams 字段", async () => {
  vi.mocked(backendApiRequest).mockResolvedValueOnce({ Items: [], TotalRecordCount: 0 });
  await getItems(account, { parentId: "lib-1", limit: 120 });
  const lastCall = vi.mocked(backendApiRequest).mock.calls.at(-1)!;
  const fields = lastCall[3]?.Fields || "";
  expect(fields).toContain("ProductionYear");
  expect(fields).not.toContain("People");
  expect(fields).not.toContain("MediaStreams");
  expect(fields).not.toContain("MediaSources");
});

it("自动选字幕优先匹配首选语言文本轨、兼容无语言标记的字幕组标题，并拒绝盲选外语 PGS", () => {
  // 同语言内优先非 Forced 与文本字幕，避免无故触发图形字幕烧录转码
  const mixedChinese: MediaStream[] = [
    { Index: 2, Type: "Subtitle", Codec: "pgssub", Language: "chi", IsDefault: true },
    { Index: 3, Type: "Subtitle", Codec: "ass", Language: "chi", IsForced: true },
    { Index: 4, Type: "Subtitle", Codec: "ass", Language: "chi" },
  ];
  expect(resolveDefaultSubtitleStream(mixedChinese, "chi,zho,chs")?.Index).toBe(4);

  // 未标 Language 的番剧内封字幕按标题识别简繁
  const untaggedFansub: MediaStream[] = [
    { Index: 2, Type: "Subtitle", Codec: "ass", DisplayTitle: "繁体中文 CHT" },
    { Index: 3, Type: "Subtitle", Codec: "ass", DisplayTitle: "简体中文 CHS" },
  ];
  expect(resolveDefaultSubtitleStream(untaggedFansub, "chs,chi")?.Index).toBe(3);

  // 无语言标记的外挂同名 .srt 自动兜底挂载
  const externalUntagged: MediaStream[] = [
    { Index: 5, Type: "Subtitle", Codec: "subrip", IsExternal: true },
  ];
  expect(resolveDefaultSubtitleStream(externalUntagged, "chi,zho,chs")?.Index).toBe(5);

  // 仅有外语 PGS 图形字幕时不盲选，保留原画直连
  const foreignOnlyPgs: MediaStream[] = [
    { Index: 2, Type: "Subtitle", Codec: "pgssub", Language: "fre", IsDefault: true },
  ];
  expect(resolveDefaultSubtitleStream(foreignOnlyPgs, "chi,zho,chs")).toBeUndefined();
});
