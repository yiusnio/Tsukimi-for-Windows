import { expect, it, vi } from "vitest";
import { buildVideoStreamUrls, getPlaybackInfo } from "../src/services/jellyfinApi";
import { backendApiRequest } from "../src/services/bridge";
import type { ServerAccount } from "../src/types/media";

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
  expect([...url.searchParams]).toEqual([["AudioStreamIndex", "2"], ["api_key", account.accessToken]]);
  expect(url.pathname).toBe("/custom/Videos/item/master.m3u8");
});

it("代理转码地址去除旧令牌与服务器前缀，代理自行鉴权", () => {
  const url = hls(3000, "/custom/Videos/item/master.m3u8");
  expect(url.href).toBe("http://127.0.0.1:3000/proxy/cap/local/Videos/item/master.m3u8?AudioStreamIndex=2");
});

it.each([0, 3])("切换到音轨 %i 时使用当前片源和新会话构造规范 HLS 地址", (audioStreamIndex) => {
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
    VideoCodec: "h264",
    AudioCodec: "aac",
    AudioStreamIndex: String(audioStreamIndex),
    SegmentContainer: "ts",
  });
  expect(params.get("PlaySessionId")).not.toBe("stale");
});

it("绝对转码地址不改变账号指定的服务器", () => {
  const url = hls(0, "https://other.example/emby/Videos/item/master.m3u8");
  expect(url.origin).toBe("https://media.example");
  expect(url.pathname).toBe("/custom/Videos/item/master.m3u8");
});
