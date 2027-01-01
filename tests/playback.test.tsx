import { act, StrictMode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { VideoPlayerOverlay } from "../src/components/VideoPlayerOverlay";
import {
  getDefaultConfig,
  getEmbeddedSubtitles,
  isTauriEnv,
  sendEmbeddedMpvCommand,
  startEmbeddedMpv,
  stopEmbeddedMpv,
} from "../src/services/bridge";
import {
  fetchSubtitleContent,
  getEpisodes,
  getPlaybackInfo,
  reportPlaybackProgress,
} from "../src/services/jellyfinApi";
import type {
  EmbeddedMpvStateEvent,
  MediaItem,
  PlayerConfig,
  ServerAccount,
} from "../src/types/media";

const mpvEmbed = vi.hoisted(() => ({
  listeners: new Set<(ev: EmbeddedMpvStateEvent) => void>(),
}));

vi.mock("../src/services/bridge", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/services/bridge")>(),
  isTauriEnv: vi.fn(() => false),
  getEmbeddedSubtitles: vi.fn(async () => ({
    status: "unsupported" as const,
    version: 0,
    tracksReady: true,
    format: null,
    content: null,
    cueCount: 0,
  })),
  startEmbeddedMpv: vi.fn(async () => "C:\\mpv\\mpv.exe"),
  sendEmbeddedMpvCommand: vi.fn(async () => {}),
  stopEmbeddedMpv: vi.fn(async () => {}),
  subscribeEmbeddedMpvEvents: vi.fn(async (cb: (ev: EmbeddedMpvStateEvent) => void) => {
    mpvEmbed.listeners.add(cb);
    return () => {
      mpvEmbed.listeners.delete(cb);
    };
  }),
}));

vi.mock("../src/services/jellyfinApi", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/services/jellyfinApi")>(),
  fetchSubtitleContent: vi.fn(async () => ({ kind: "skipped" as const })),
  getPlaybackInfo: vi.fn(), getEpisodes: vi.fn(), reportPlaybackProgress: vi.fn(),
}));
const hls = vi.hoisted(() => ({
  supported: false,
  listeners: new Map<string, (event: string, data: { fatal: boolean; details: string; response?: { code?: number; text?: string }; networkDetails?: unknown }) => void>(),
  sources: [] as string[],
  destroy: vi.fn(),
}));
vi.mock("hls.js", () => ({
  default: class {
    static isSupported() { return hls.supported; }
    static Events = { MANIFEST_PARSED: "manifest", ERROR: "error" };
    loadSource(source: string) { hls.sources.push(source); }
    attachMedia() {}
    on(event: string, handler: Parameters<typeof hls.listeners.set>[1]) {
      hls.listeners.set(event, handler);
    }
    destroy = hls.destroy;
  },
}));

const account: ServerAccount = {
  id: "a", name: "A", serverUrl: "https://media.example", serverType: "jellyfin",
  username: "a", userId: "a", accessToken: "", isAdmin: false, acceptInvalidCerts: false,
};
const episodes: MediaItem[] = ["one", "two"].map((Id) => ({
  Id, Type: "Episode", Name: Id, SeriesId: "series", RunTimeTicks: 600_000_000,
  UserData: { PlaybackPositionTicks: 200_000_000 },
}));
const handOff = vi.fn();
const reports = vi.mocked(reportPlaybackProgress);
const stages = () => reports.mock.calls.map(([, stage]) => stage);
const video = () => document.querySelector("video")!;
let root: Root;

function Player({ initialPositionSec, initialAudioIndex, ...overrides }: {
  initialPositionSec?: number;
  initialAudioIndex?: number;
} & Partial<PlayerConfig>) {
  const [item, switchEpisode] = useState(episodes[0]);
  const config = getDefaultConfig();
  return <VideoPlayerOverlay
    account={account} item={item} proxyPort={0} initialPositionSec={initialPositionSec} initialAudioIndex={initialAudioIndex}
    playerConfig={{ ...config.player, ...overrides }} danmakuConfig={{ ...config.danmaku, autoMatch: false }}
    onSwitchItem={switchEpisode} onUpdateDanmakuConfig={vi.fn()} onHandOffToMpv={handOff} onClose={vi.fn()}
  />;
}

beforeEach(() => {
  hls.supported = false;
  hls.listeners.clear();
  hls.sources.length = 0;
  mpvEmbed.listeners.clear();
  vi.mocked(isTauriEnv).mockReturnValue(false);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function (this: HTMLMediaElement) {
    this.currentTime = 0;
  });
  vi.mocked(getEpisodes).mockResolvedValue(episodes);
  vi.mocked(getPlaybackInfo).mockImplementation(async (_, id) => ({
    PlaySessionId: `session-${id}`, MediaSources: [{ Id: `source-${id}`, Container: "mp4" }],
  }));
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
async function fire(type: string, seconds?: number) {
  await act(async () => {
    if (seconds !== undefined) video().currentTime = seconds;
    video().dispatchEvent(new Event(type));
  });
}

it("自动连播先结算旧集，缓冲恢复和切集清理均不重复上报", async () => {
  await act(async () => root.render(<StrictMode><Player /></StrictMode>));
  expect(video().currentTime).toBe(20);
  expect(stages()).toEqual([]);
  await fire("playing");
  await fire("playing");
  await fire("ended", 60);
  expect(stages()).toEqual(["start", "stop"]);
  expect(reports.mock.calls[1][2]).toMatchObject({ itemId: "one", playSessionId: "session-one", positionSec: 60 });
  expect(video().src).toContain("source-two");
  await fire("playing");
  await fire("timeupdate", 31);
  act(() => vi.advanceTimersByTime(10_000));
  act(() => root.render(null));
  expect(stages()).toEqual(["start", "stop", "start", "progress", "stop"]);
  expect(reports.mock.calls[4][2]).toMatchObject({ itemId: "two", playSessionId: "session-two", positionSec: 31 });
});

it("播完停留在播放器时不再发进度，关闭也不再结算", async () => {
  await act(async () => root.render(<Player autoPlayNext={false} />));
  await fire("playing");
  await fire("ended", 60);
  act(() => vi.advanceTimersByTime(30_000));
  act(() => root.render(null));
  expect(stages()).toEqual(["start", "stop"]);
});

it("显式从零开始优先于历史进度，未成功播放时关闭不会覆盖观看记录", async () => {
  await act(async () => root.render(<Player initialPositionSec={0} />));
  expect(video().currentTime).toBe(0);
  act(() => vi.advanceTimersByTime(10_000));
  act(() => root.render(null));
  expect(stages()).toEqual([]);
});

it("直连出错切到原生 HLS 时沿用进度及会话，按转码模式结算", async () => {
  await act(async () => root.render(<Player />));
  await fire("playing");
  await fire("timeupdate", 35);
  await fire("error");
  await vi.dynamicImportSettled();
  expect(video().src).toContain("master.m3u8");
  expect(video().currentTime).toBe(35);
  await fire("playing");
  act(() => root.render(null));
  expect(stages()).toEqual(["start", "stop"]);
  expect(reports.mock.calls[1][2]).toMatchObject({ playMethod: "Transcode", positionSec: 35 });
});

it("原生 HLS 失败后只结算一次，重新加载沿用中断位置", async () => {
  await act(async () => root.render(<Player />));
  await fire("error");
  await vi.dynamicImportSettled();
  await fire("playing", 20);
  await fire("timeupdate", 37);
  await fire("error");
  await fire("error");
  act(() => vi.advanceTimersByTime(20_000));
  expect(stages()).toEqual(["start", "stop"]);
  expect(reports.mock.calls[1][2]).toMatchObject({ positionSec: 37, playMethod: "Transcode" });
  const reload = Array.from(document.querySelectorAll("[role=alert] button"))
    .find((button) => button.textContent === "重新加载") as HTMLButtonElement;
  await act(async () => {
    reload.click();
  });
  await vi.dynamicImportSettled();
  expect(video().currentTime).toBe(37);
  expect(document.querySelector("[role=alert]")).toBeNull();
  await fire("playing");
  await fire("timeupdate", 42);
  act(() => root.render(null));
  expect(stages()).toEqual(["start", "stop", "start", "stop"]);
  expect(reports.mock.calls[3][2].positionSec).toBe(42);
});

it("hls.js 只在致命错误时结束播放，销毁实例并忽略迟到的回调", async () => {
  hls.supported = true;
  await act(async () => root.render(<Player />));
  await fire("error");
  await vi.dynamicImportSettled();
  const onError = hls.listeners.get("error")!;
  const onManifest = hls.listeners.get("manifest")!;
  const data = { fatal: false, details: "fragLoadError" };
  await act(async () => onManifest("manifest", data));
  await fire("playing", 28);
  act(() => onError("error", data));
  expect(stages()).toEqual(["start"]);
  act(() => onError("error", { ...data, fatal: true }));
  const plays = vi.mocked(video().play).mock.calls.length;
  await act(async () => onManifest("manifest", data));
  act(() => vi.advanceTimersByTime(20_000));
  expect(document.querySelector("[role=alert]")?.textContent).toContain("fragLoadError");
  expect(video().play).toHaveBeenCalledTimes(plays);
  expect(stages()).toEqual(["start", "stop"]);
  expect(hls.destroy).toHaveBeenCalledTimes(1);
  act(() => root.render(null));
  expect(hls.destroy).toHaveBeenCalledTimes(1);
});

it("服务端 HLS 清单编码不兼容时自动重试 H.264/AAC 兼容流", async () => {
  hls.supported = true;
  vi.mocked(getPlaybackInfo).mockResolvedValueOnce({
    PlaySessionId: "codec-session",
    MediaSources: [{
      Id: "source-one",
      Container: "mkv",
      TranscodingUrl: "/Videos/one/master.m3u8?VideoCodec=hevc&AudioCodec=eac3",
    }],
  });

  await act(async () => root.render(<Player />));
  await fire("error");
  await vi.dynamicImportSettled();
  expect(new URL(hls.sources[0]).searchParams.get("VideoCodec")).toBe("hevc");

  const firstFatal = hls.listeners.get("error")!;
  await act(async () => firstFatal("error", {
    fatal: true,
    details: "manifestIncompatibleCodecsError",
  }));

  expect(hls.sources).toHaveLength(2);
  const safeUrl = new URL(hls.sources[1]);
  expect(safeUrl.searchParams.get("VideoCodec")).toBe("h264");
  expect(safeUrl.searchParams.get("AudioCodec")).toBe("aac");
  expect(safeUrl.searchParams.get("SegmentContainer")).toBe("ts");
  expect(document.querySelector("[role=alert]")).toBeNull();

  const secondFatal = hls.listeners.get("error")!;
  await act(async () => secondFatal("error", {
    fatal: true,
    details: "manifestIncompatibleCodecsError",
  }));
  expect(hls.sources).toHaveLength(2);
  expect(document.querySelector("[role=alert]")?.textContent).toContain("manifestIncompatibleCodecsError");
});

it("音轨切换时服务端转码首片段失败，自动只回退一次并在二次失败显示 HTTP 状态", async () => {
  hls.supported = true;
  vi.mocked(getPlaybackInfo).mockResolvedValueOnce({
    PlaySessionId: "audio-session-current",
    MediaSources: [{
      Id: "source-one",
      Container: "mkv",
      TranscodingUrl: "/Videos/one/master.m3u8?MediaSourceId=source-old&PlaySessionId=session-old",
    }],
  });

  await act(async () => root.render(<Player initialAudioIndex={3} />));
  await vi.dynamicImportSettled();
  const negotiatedUrl = new URL(hls.sources[0]);
  expect(negotiatedUrl.searchParams.get("MediaSourceId")).toBe("source-one");
  expect(negotiatedUrl.searchParams.get("PlaySessionId")).toBe("audio-session-current");
  expect(negotiatedUrl.searchParams.get("AudioStreamIndex")).toBe("3");

  const firstFatal = hls.listeners.get("error")!;
  await act(async () => firstFatal("error", {
    fatal: true,
    details: "fragLoadError",
    response: { code: 404 },
  }));
  expect(hls.sources).toHaveLength(2);
  const fallbackUrl = new URL(hls.sources[1]);
  expect(fallbackUrl.searchParams.get("VideoCodec")).toBe("h264");
  expect(fallbackUrl.searchParams.get("AudioCodec")).toBe("aac");
  expect(fallbackUrl.searchParams.get("MediaSourceId")).toBe("source-one");
  expect(fallbackUrl.searchParams.get("PlaySessionId")).toBe("audio-session-current");
  expect(document.querySelector("[role=alert]")).toBeNull();

  const fallbackFatal = hls.listeners.get("error")!;
  await act(async () => fallbackFatal("error", {
    fatal: true,
    details: "fragLoadError",
    response: { code: 404 },
  }));
  expect(hls.sources).toHaveLength(2);
  expect(document.querySelector("[role=alert]")?.textContent).toContain("fragLoadError");
  expect(document.querySelector("[role=alert]")?.textContent).toContain("HTTP 404");
});

const directSource = {
  Id: "source-one", Container: "mkv", SupportsDirectPlay: true, SupportsDirectStream: true,
  SupportsTranscoding: false, MediaStreams: [{ Type: "Audio" as const, Index: 1, Codec: "aac" }],
};
const remuxDenied = {
  fatal: true, details: "fragLoadError", response: { code: 400, text: "Bad Request" },
  networkDetails: { response: new TextEncoder().encode("User does not have video remuxing permission.").buffer },
};

it.each([undefined, 1])("未提供转码流时直接播放原画，保留进度和音轨 %s", async (initialAudioIndex) => {
  hls.supported = true;
  vi.mocked(getPlaybackInfo).mockResolvedValueOnce({ MediaSources: [directSource] });
  await act(async () => root.render(<Player preferDirectPlay={false} initialAudioIndex={initialAudioIndex} />));
  await vi.dynamicImportSettled();
  expect(hls.sources).toHaveLength(0);
  expect(video().src).toContain("stream.mkv?Static=true&MediaSourceId=source-one");
  expect(video().currentTime).toBe(20);
  await fire("playing");
  expect(reports.mock.calls[0][2].playMethod).toBe("DirectPlay");
});

it("自动直连不绕过已配置的码率上限", async () => {
  hls.supported = true;
  vi.mocked(getPlaybackInfo).mockResolvedValueOnce({
    MediaSources: [{ ...directSource, Bitrate: 8_000_000 }],
  });
  await act(async () => root.render(<Player preferDirectPlay={false} maxStreamingBitrate={2_000_000} />));
  await vi.dynamicImportSettled();
  expect(hls.sources).toHaveLength(1);
  await act(async () => hls.listeners.get("error")!("error", remuxDenied));
  expect(video().getAttribute("src")).toBeNull();
  expect(document.querySelector("[role=alert]")?.textContent).toContain("没有视频重封装权限");
});

it("协商流的分片被拒绝时改用原画，直连也失败时不循环重试", async () => {
  hls.supported = true;
  vi.mocked(getPlaybackInfo).mockResolvedValueOnce({
    MediaSources: [{ ...directSource, TranscodingUrl: "/Videos/one/master.m3u8" }],
  });
  await act(async () => root.render(<Player preferDirectPlay={false} />));
  await vi.dynamicImportSettled();
  await act(async () => hls.listeners.get("error")!("error", remuxDenied));
  expect(video().src).toContain("stream.mkv");
  expect(video().currentTime).toBe(20);
  await fire("error");
  await vi.dynamicImportSettled();
  expect(document.querySelector("[role=alert]")?.textContent).toContain("没有视频重封装权限");
  expect(hls.sources).toHaveLength(1);
});

it("直连已失败时，重封装被拒绝不会切回原画", async () => {
  hls.supported = true;
  vi.mocked(getPlaybackInfo).mockResolvedValueOnce({ MediaSources: [directSource] });
  await act(async () => root.render(<Player />));
  await fire("error");
  await vi.dynamicImportSettled();
  await act(async () => hls.listeners.get("error")!("error", remuxDenied));
  expect(document.querySelector("[role=alert]")?.textContent).toContain("没有视频重封装权限");
  expect(video().getAttribute("src")).toBeNull();
});

it("多音轨选轨时不静默改用默认音轨，也不重试无权限的 HLS 分片", async () => {
  hls.supported = true;
  vi.mocked(getPlaybackInfo).mockResolvedValueOnce({
    MediaSources: [{ ...directSource, MediaStreams: [...directSource.MediaStreams, { Type: "Audio", Index: 3 }] }],
  });
  await act(async () => root.render(<Player initialAudioIndex={3} />));
  await vi.dynamicImportSettled();
  await act(async () => hls.listeners.get("error")!("error", remuxDenied));
  expect(hls.sources).toHaveLength(1);
  expect(document.querySelector("[role=alert]")?.textContent).toContain("没有视频重封装权限");
  expect(video().getAttribute("src")).toBeNull();
});

it("服务器拒绝 HLS 分片时显示脱敏的响应原因", async () => {
  hls.supported = true;
  await act(async () => root.render(<Player initialAudioIndex={3} />));
  await vi.dynamicImportSettled();
  const onError = hls.listeners.get("error")!;
  await act(async () => onError("error", {
    fatal: true,
    details: "fragLoadError",
    response: { code: 400, text: "Invalid media source api_key=secret-token" },
  }));
  expect(hls.sources).toHaveLength(2);
  const fallbackError = hls.listeners.get("error")!;
  await act(async () => fallbackError("error", {
    fatal: true,
    details: "fragLoadError",
    response: { code: 400, text: "Invalid media source api_key=secret-token" },
  }));

  const alert = document.querySelector("[role=alert]")?.textContent || "";
  expect(alert).toContain("HTTP 400");
  expect(alert).toContain("Invalid media source");
  expect(alert).not.toContain("secret-token");
});

it("流释放后忽略迟到的媒体事件，错误面板交给 MPV 最后有效的位置", async () => {
  await act(async () => root.render(<Player />));
  await fire("playing");
  await fire("timeupdate", 39);
  await fire("error");
  await vi.dynamicImportSettled();
  await fire("playing");
  await fire("error");
  expect(video().currentTime).toBe(0);
  await fire("timeupdate");
  await fire("playing");
  await fire("ended");
  expect(stages()).toEqual(["start", "stop"]);
  const button = document.querySelector<HTMLButtonElement>("[role=alert] button:last-child")!;
  await act(async () => button.click());
  expect(handOff).toHaveBeenCalledWith(episodes[0], expect.objectContaining({
    overrideResumeSec: 39, mediaSourceId: "source-one",
  }));
});

it("HLS 接管前忽略换源产生的零秒进度，MPV 和服务器保留直连位置", async () => {
  hls.supported = true;
  await act(async () => root.render(<Player />));
  await fire("playing");
  await fire("timeupdate", 39);
  await fire("error");
  await vi.dynamicImportSettled();
  expect(hls.listeners.has("manifest")).toBe(true);
  expect(video().currentTime).toBe(0);
  await fire("timeupdate");
  await fire("ended");
  expect(stages()).toEqual(["start"]);
  const button = Array.from(document.querySelectorAll("button"))
    .find((entry) => entry.textContent?.includes("转至 MPV"))!;
  await act(async () => button.click());
  expect(handOff).toHaveBeenCalledWith(episodes[0], expect.objectContaining({ overrideResumeSec: 39 }));
  expect(stages()).toEqual(["start", "stop"]);
  expect(reports.mock.calls[1][2].positionSec).toBe(39);
});

it("暂停并手动拖回开头后顶部按钮从零交接 MPV", async () => {
  await act(async () => root.render(<Player />));
  await fire("playing");
  await fire("pause");
  video().currentTime = 0;
  const button = Array.from(document.querySelectorAll("button"))
    .find((entry) => entry.textContent?.includes("转至 MPV"))!;
  await act(async () => button.click());
  expect(handOff).toHaveBeenCalledWith(episodes[0], expect.objectContaining({
    overrideResumeSec: 0, mediaSourceId: "source-one",
  }));
  expect(stages()).toEqual(["start", "stop"]);
  expect(reports.mock.calls[1][2].positionSec).toBe(0);
});

it("恢复内置播放时按指定版本和音轨请求 HLS，并保留字幕及交接位置", async () => {
  vi.mocked(getPlaybackInfo).mockResolvedValueOnce({ MediaSources: [
    { Id: "default" },
    {
      Id: "alternate",
      TranscodingUrl: "/Videos/one/master.m3u8?VideoCodec=hevc&AudioCodec=eac3&AudioStreamIndex=2",
    },
  ] });
  const config = getDefaultConfig();
  await act(async () => root.render(<VideoPlayerOverlay
    account={account} item={episodes[0]} proxyPort={0} initialPositionSec={1.125}
    initialMediaSourceId="alternate" initialAudioIndex={7} initialSubtitleIndex={4}
    playerConfig={config.player} danmakuConfig={{ ...config.danmaku, autoMatch: false }}
    onSwitchItem={vi.fn()} onUpdateDanmakuConfig={vi.fn()} onHandOffToMpv={handOff} onClose={vi.fn()}
  />));
  await vi.dynamicImportSettled();
  const url = new URL(video().src);
  expect(url.pathname).toContain("/master.m3u8");
  expect(url.searchParams.get("MediaSourceId")).toBe("alternate");
  expect(url.searchParams.get("AudioStreamIndex")).toBe("7");
  expect(url.searchParams.get("VideoCodec")).toBe("hevc");
  expect(url.searchParams.get("AudioCodec")).toBe("eac3");
  expect(video().querySelector("track")?.src).toContain("/alternate/Subtitles/4/");
  expect(video().currentTime).toBe(1.125);
  await fire("playing");
  const button = Array.from(document.querySelectorAll("button"))
    .find((entry) => entry.textContent?.includes("转至 MPV"))!;
  await act(async () => button.click());
  expect(handOff).toHaveBeenCalledWith(episodes[0], {
    mediaSourceId: "alternate", audioStreamIndex: 7, subtitleStreamIndex: 4, overrideResumeSec: 1.125,
  });
});

it("自动播放被阻止后，手动播放失败仍允许再次尝试", async () => {
  const play = vi.mocked(HTMLMediaElement.prototype.play);
  const denied = new DOMException("blocked", "NotAllowedError");
  play.mockRejectedValueOnce(denied).mockRejectedValueOnce(denied);
  await act(async () => root.render(<Player />));
  expect(document.querySelector("[role=alert]")).toBeTruthy();
  await act(async () => video().click());
  expect(stages()).toEqual([]);
  await act(async () => video().click());
  expect(play).toHaveBeenCalledTimes(3);
  await fire("playing");
  expect(document.querySelector("[role=alert]")).toBeNull();
  expect(stages()).toEqual(["start"]);
});

it("播放信息请求失败时使用条目媒体源及一致的本地会话 ID", async () => {
  vi.mocked(getPlaybackInfo).mockRejectedValueOnce(new Error("offline"));
  await act(async () => root.render(<Player />));
  await fire("playing");
  act(() => root.render(null));
  expect(stages()).toEqual(["start", "stop"]);
  const id = reports.mock.calls[0][2].playSessionId;
  expect(id).toMatch(/^tsukimi-/);
  expect(reports.mock.calls[1][2].playSessionId).toBe(id);
});

it("选中 PGS 图形字幕时自动走 HLS 烧录并不挂载无效的 WebVTT 轨道", async () => {
  hls.supported = true;
  vi.mocked(getPlaybackInfo).mockResolvedValueOnce({
    PlaySessionId: "pgs-session",
    MediaSources: [{
      Id: "source-pgs",
      Container: "mkv",
      SupportsDirectPlay: true,
      MediaStreams: [
        { Index: 0, Type: "Video", Codec: "h264" },
        { Index: 1, Type: "Audio", Codec: "aac" },
        { Index: 2, Type: "Subtitle", Codec: "pgssub", Language: "chi" },
      ],
    }],
  });
  const config = getDefaultConfig();
  await act(async () => root.render(<VideoPlayerOverlay
    account={account} item={episodes[0]} proxyPort={0}
    initialSubtitleIndex={2}
    playerConfig={config.player} danmakuConfig={{ ...config.danmaku, autoMatch: false }}
    onSwitchItem={vi.fn()} onUpdateDanmakuConfig={vi.fn()} onHandOffToMpv={handOff} onClose={vi.fn()}
  />));
  await vi.dynamicImportSettled();
  expect(hls.sources).toHaveLength(1);
  const hlsUrl = new URL(hls.sources[0]);
  expect(hlsUrl.searchParams.get("SubtitleStreamIndex")).toBe("2");
  expect(hlsUrl.searchParams.get("SubtitleMethod")).toBe("Encode");
  expect(video().querySelector("track")).toBeNull();
});

it("快捷开播与自动连播下一集均自动选取首选字幕，且仅请求一次 PlaybackInfo", async () => {
  vi.mocked(getPlaybackInfo).mockImplementation(async (_, id) => ({
    PlaySessionId: `session-${id}`,
    MediaSources: [{
      Id: `source-${id}`,
      Container: "mkv",
      SupportsDirectPlay: true,
      MediaStreams: [
        { Index: 0, Type: "Video", Codec: "h264" },
        { Index: 1, Type: "Audio", Codec: "aac" },
        { Index: id === "one" ? 2 : 5, Type: "Subtitle", Codec: "ass", Language: "chi" },
      ],
    }],
  }));

  function StatefulPlayer() {
    const [state, setState] = useState<{ item: MediaItem; sub?: number | null }>({
      item: episodes[0],
    });
    const config = getDefaultConfig();
    return (
      <VideoPlayerOverlay
        account={account}
        item={state.item}
        proxyPort={0}
        initialSubtitleIndex={state.sub}
        playerConfig={config.player}
        danmakuConfig={{ ...config.danmaku, autoMatch: false }}
        onSwitchItem={(nextItem, opts) =>
          setState({ item: nextItem, sub: opts?.subtitleStreamIndex })
        }
        onUpdateDanmakuConfig={vi.fn()}
        onHandOffToMpv={handOff}
        onClose={vi.fn()}
      />
    );
  }

  await act(async () => root.render(<StatefulPlayer />));
  // 首集未传 initialSubtitleIndex，自动选中 Index=2 且不重复发第二次 PlaybackInfo
  expect(getPlaybackInfo).toHaveBeenCalledTimes(1);
  expect(video().querySelector("track")?.src).toContain("/source-one/Subtitles/2/");

  // 自动连播到第二集：第二集中文字幕索引变为 5，仍自动命中
  await fire("playing");
  await fire("ended", 60);
  expect(video().querySelector("track")?.src).toContain("/source-two/Subtitles/5/");
});

it("播放器内手动关闭字幕后，切集保留关闭状态不再强行恢复字幕", async () => {
  vi.mocked(getPlaybackInfo).mockImplementation(async (_, id) => ({
    PlaySessionId: `session-${id}`,
    MediaSources: [{
      Id: `source-${id}`,
      Container: "mkv",
      SupportsDirectPlay: true,
      MediaStreams: [
        { Index: 0, Type: "Video", Codec: "h264" },
        { Index: 2, Type: "Subtitle", Codec: "ass", Language: "chi" },
      ],
    }],
  }));

  function StatefulPlayer() {
    const [state, setState] = useState<{ item: MediaItem; sub?: number | null }>({
      item: episodes[0],
    });
    const config = getDefaultConfig();
    return (
      <VideoPlayerOverlay
        account={account}
        item={state.item}
        proxyPort={0}
        initialSubtitleIndex={state.sub}
        playerConfig={config.player}
        danmakuConfig={{ ...config.danmaku, autoMatch: false }}
        onSwitchItem={(nextItem, opts) =>
          setState({ item: nextItem, sub: opts?.subtitleStreamIndex })
        }
        onUpdateDanmakuConfig={vi.fn()}
        onHandOffToMpv={handOff}
        onClose={vi.fn()}
      />
    );
  }

  await act(async () => root.render(<StatefulPlayer />));
  expect(video().querySelector("track")?.src).toContain("/Subtitles/2/");

  // 打开底栏「字幕」上弹菜单并点击「关闭外挂字幕」
  const drawerBtn = Array.from(document.querySelectorAll("button")).find((b) =>
    b.textContent?.trim() === "字幕"
  )!;
  await act(async () => drawerBtn.click());
  const offBtn = Array.from(document.querySelectorAll("button")).find((b) =>
    b.textContent?.includes("关闭外挂字幕")
  )!;
  await act(async () => offBtn.click());
  expect(video().querySelector("track")).toBeNull();

  // 连播下一集后依然保持无字幕
  await fire("playing");
  await fire("ended", 60);
  expect(video().src).toContain("source-two");
  expect(video().querySelector("track")).toBeNull();
});

it("原画直连下切换 ASS 简繁字幕不中断视频流，并直接渲染当前时间点字幕", async () => {
  vi.mocked(getPlaybackInfo).mockResolvedValueOnce({
    PlaySessionId: "ass-direct-session",
    MediaSources: [{
      Id: "source-ass",
      Container: "mkv",
      SupportsDirectPlay: true,
      MediaStreams: [
        { Index: 0, Type: "Video", Codec: "h264" },
        { Index: 1, Type: "Audio", Codec: "aac" },
        { Index: 2, Type: "Subtitle", Codec: "ass", Language: "chs", DisplayTitle: "Chinese Simplified (ASS)" },
        { Index: 3, Type: "Subtitle", Codec: "ass", Language: "cht", DisplayTitle: "Chinese Traditional (ASS)" },
      ],
    }],
  });
  vi.mocked(fetchSubtitleContent).mockImplementation(async ({ streamIndex }) => ({
    kind: "text",
    formatHint: "ass",
    content: `[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:02:00.00,0:02:10.00,Default,,0,0,0,,${streamIndex === 3 ? "繁體中文字幕已顯示" : "简体中文字幕已显示"}`,
  }));

  const config = getDefaultConfig();
  const loadSpy = vi.mocked(HTMLMediaElement.prototype.load);
  await act(async () => root.render(<VideoPlayerOverlay
    account={account} item={episodes[0]} proxyPort={0} initialPositionSec={123}
    playerConfig={config.player} danmakuConfig={{ ...config.danmaku, autoMatch: false }}
    onSwitchItem={vi.fn()} onUpdateDanmakuConfig={vi.fn()} onHandOffToMpv={handOff} onClose={vi.fn()}
  />));

  await fire("playing", 123);
  expect(document.querySelector('[data-testid="subtitle-cue"]')?.textContent).toBe("简体中文字幕已显示");
  const loadCallsBeforeSwitch = loadSpy.mock.calls.length;

  // 打开底栏「字幕」菜单切换到「Chinese Traditional (ASS)」：不重拉 PlaybackInfo，不重置 video.load()
  const drawerBtn = Array.from(document.querySelectorAll("button")).find((b) =>
    b.textContent?.trim() === "字幕"
  )!;
  await act(async () => drawerBtn.click());
  const chtBtn = Array.from(document.querySelectorAll("button")).find((b) =>
    b.textContent?.includes("Chinese Traditional (ASS)")
  )!;
  await act(async () => chtBtn.click());

  expect(getPlaybackInfo).toHaveBeenCalledTimes(1);
  expect(loadSpy).toHaveBeenCalledTimes(loadCallsBeforeSwitch);
  expect(video().src).toContain("stream.mkv?Static=true&MediaSourceId=source-ass");
  expect(document.querySelector('[data-testid="subtitle-cue"]')?.textContent).toBe("繁體中文字幕已顯示");
});

it("服务器禁止实时提取内封 ASS 字幕时，自动平滑回退到 HLS 字幕烧录并保留播放进度", async () => {
  hls.supported = true;
  vi.mocked(getPlaybackInfo).mockResolvedValueOnce({
    PlaySessionId: "ass-burnin-session",
    MediaSources: [{
      Id: "source-locked-ass",
      Container: "mkv",
      SupportsDirectPlay: true,
      SupportsTranscoding: true,
      MediaStreams: [
        { Index: 0, Type: "Video", Codec: "h264" },
        { Index: 1, Type: "Audio", Codec: "aac" },
        { Index: 3, Type: "Subtitle", Codec: "ass", Language: "cht", DisplayTitle: "Chinese Traditional (ASS)" },
      ],
    }],
  });
  vi.mocked(fetchSubtitleContent).mockResolvedValueOnce({
    kind: "burnInRequired",
    reason: "HTTP 400 Subtitle extraction is not allowed",
  });

  const config = getDefaultConfig();
  await act(async () => root.render(<VideoPlayerOverlay
    account={account} item={episodes[0]} proxyPort={0} initialPositionSec={123}
    playerConfig={config.player} danmakuConfig={{ ...config.danmaku, autoMatch: false }}
    onSwitchItem={vi.fn()} onUpdateDanmakuConfig={vi.fn()} onHandOffToMpv={handOff} onClose={vi.fn()}
  />));
  await vi.dynamicImportSettled();

  expect(hls.sources).toHaveLength(1);
  const hlsUrl = new URL(hls.sources[0]);
  expect(hlsUrl.searchParams.get("SubtitleStreamIndex")).toBe("3");
  expect(hlsUrl.searchParams.get("SubtitleMethod")).toBe("Encode");
  expect(hlsUrl.searchParams.get("MaxVideoBitDepth")).toBe("8");
  expect(hlsUrl.searchParams.get("AllowVideoStreamCopy")).toBe("false");
  expect(video().querySelector("track")).toBeNull();
});

it("桌面端服务器禁用提取 MKV 内封 ASS 字幕（含 DeliveryMethod=Encode）时，保持原画直连并通过本地流解复用渲染字幕", async () => {
  hls.supported = true;
  vi.mocked(isTauriEnv).mockReturnValue(true);
  vi.mocked(getPlaybackInfo).mockResolvedValueOnce({
    PlaySessionId: "mkv-local-sub-session",
    MediaSources: [{
      Id: "source-mkv-ass",
      Container: "mkv,webm",
      SupportsDirectPlay: true,
      SupportsTranscoding: true,
      MediaStreams: [
        { Index: 0, Type: "Video", Codec: "h264" },
        { Index: 1, Type: "Audio", Codec: "aac" },
        {
          Index: 2,
          Type: "Subtitle",
          Codec: "ass",
          Language: "chs",
          DisplayTitle: "Chinese Simplified (ASS)",
          DeliveryMethod: "Encode",
          IsExternal: false,
        },
      ],
    }],
  });
  vi.mocked(fetchSubtitleContent).mockResolvedValueOnce({
    kind: "burnInRequired",
    reason: "HTTP 400 Subtitle extraction is not allowed",
  });
  vi.mocked(getEmbeddedSubtitles).mockResolvedValue({
    status: "ready",
    version: 1,
    tracksReady: true,
    format: "ass",
    cueCount: 1,
    content: `[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:02:00.00,0:02:10.00,Default,,0,0,0,,原画直连本地解复用字幕已显示`,
  });

  const config = getDefaultConfig();
  await act(async () => root.render(<VideoPlayerOverlay
    account={account} item={episodes[0]} proxyPort={18080} initialPositionSec={123}
    playerConfig={config.player} danmakuConfig={{ ...config.danmaku, autoMatch: false }}
    onSwitchItem={vi.fn()} onUpdateDanmakuConfig={vi.fn()} onHandOffToMpv={handOff} onClose={vi.fn()}
  />));
  await fire("playing", 123);

  // 全程保持原画直连，绝不切入 HLS 转码，更不会出现 manifestIncompatibleCodecsError
  expect(hls.sources).toHaveLength(0);
  expect(video().src).toContain("/Videos/one/stream.mkv?Static=true&MediaSourceId=source-mkv-ass");
  expect(document.querySelector("[role=alert]")).toBeNull();
  expect(getEmbeddedSubtitles).toHaveBeenCalledWith(expect.objectContaining({
    accountId: account.id,
    itemId: "one",
    mediaSourceId: "source-mkv-ass",
    subOrdinal: 0,
  }));
  expect(document.querySelector('[data-testid="subtitle-cue"]')?.textContent).toBe(
    "原画直连本地解复用字幕已显示"
  );
});

it("HLS 字幕烧录遇到 manifestIncompatibleCodecsError 时自动无缝切回原画直连而不报错中断", async () => {
  hls.supported = true;
  vi.mocked(getPlaybackInfo).mockResolvedValueOnce({
    PlaySessionId: "hls-burnin-codec-fallback",
    MediaSources: [{
      Id: "source-hi10p",
      Container: "mkv",
      SupportsDirectPlay: true,
      SupportsTranscoding: true,
      MediaStreams: [
        { Index: 0, Type: "Video", Codec: "h264" },
        { Index: 1, Type: "Audio", Codec: "aac" },
        { Index: 2, Type: "Subtitle", Codec: "pgssub", Language: "chi" },
      ],
    }],
  });

  const config = getDefaultConfig();
  await act(async () => root.render(<VideoPlayerOverlay
    account={account} item={episodes[0]} proxyPort={0} initialPositionSec={88}
    initialSubtitleIndex={2}
    playerConfig={config.player} danmakuConfig={{ ...config.danmaku, autoMatch: false }}
    onSwitchItem={vi.fn()} onUpdateDanmakuConfig={vi.fn()} onHandOffToMpv={handOff} onClose={vi.fn()}
  />));
  await vi.dynamicImportSettled();
  expect(hls.sources).toHaveLength(1);

  const onError = hls.listeners.get("error")!;
  await act(async () => onError("error", {
    fatal: true,
    details: "manifestIncompatibleCodecsError",
  }));

  expect(document.querySelector("[role=alert]")).toBeNull();
  expect(video().src).toContain("/Videos/one/stream.mkv?Static=true&MediaSourceId=source-hi10p");
  expect(video().currentTime).toBe(88);
});

it("哔哩哔哩交互逻辑：右方向键短按快进 5 秒并提示，长按触发 3.0x 临时倍速松开恢复", async () => {
  await act(async () => root.render(<Player initialPositionSec={30} />));
  await fire("playing", 30);

  // 1. 短按 ArrowRight (< 230ms) -> 快进 5s 到 35s + OSD 快进提示
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    vi.advanceTimersByTime(80);
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight" }));
  });
  expect(video().currentTime).toBe(35);
  expect(document.querySelector('[data-testid="bili-osd"]')?.textContent).toContain("+5s");
  expect(document.querySelector('[data-testid="bili-speed-boost"]')).toBeNull();

  // 2. 先通过底栏「倍速」上弹菜单将常规倍速设为 1.25x
  const speedBtn = Array.from(document.querySelectorAll("button")).find((b) =>
    b.textContent?.trim() === "倍速"
  )!;
  await act(async () => speedBtn.click());
  const rate125 = Array.from(document.querySelectorAll("button")).find((b) =>
    b.textContent?.trim() === "1.25x"
  )!;
  await act(async () => rate125.click());
  expect(video().playbackRate).toBe(1.25);

  // 3. 长按 ArrowRight (>= 230ms) -> 进入 3.0x 临时倍速并显示顶部「倍速播放中 3.0x」，松开恢复 1.25x
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    vi.advanceTimersByTime(260);
  });
  expect(video().playbackRate).toBe(3.0);
  expect(document.querySelector('[data-testid="bili-speed-boost"]')?.textContent).toContain("3.0x");
  expect(video().currentTime).toBe(35);

  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight" }));
  });
  expect(video().playbackRate).toBe(1.25);
  expect(document.querySelector('[data-testid="bili-speed-boost"]')).toBeNull();
});

it("内嵌 MPV 原画硬解引擎：复用 B 站控制栏实时控制倍速/长按 3.0x/音轨/字幕并在播完时自动连播下一集", async () => {
  vi.mocked(isTauriEnv).mockReturnValue(true);
  vi.mocked(getPlaybackInfo).mockImplementation(async (_, id) => ({
    PlaySessionId: `mpv-session-${id}`,
    MediaSources: [{
      Id: `source-${id}`,
      Container: "mkv",
      SupportsDirectPlay: true,
      MediaStreams: [
        { Index: 0, Type: "Video", Codec: "hevc" },
        { Index: 1, Type: "Audio", Codec: "truehd", Language: "jpn", DisplayTitle: "Japanese TrueHD 7.1" },
        { Index: 2, Type: "Audio", Codec: "aac", Language: "chi", DisplayTitle: "Chinese AAC" },
        { Index: 3, Type: "Subtitle", Codec: "ass", Language: "chs", DisplayTitle: "简体特效字幕 (ASS)" },
        { Index: 4, Type: "Subtitle", Codec: "pgssub", Language: "cht", DisplayTitle: "繁體原盘图形字幕 (PGS)" },
      ],
    }],
  }));

  function StatefulMpvPlayer() {
    const [item, setItem] = useState(episodes[0]);
    const config = getDefaultConfig();
    return (
      <VideoPlayerOverlay
        account={account}
        item={item}
        proxyPort={18080}
        preferredEngine="mpv"
        mpvAvailable
        initialPositionSec={45}
        playerConfig={config.player}
        danmakuConfig={{ ...config.danmaku, autoMatch: false }}
        onSwitchItem={(next) => setItem(next)}
        onUpdateDanmakuConfig={vi.fn()}
        onHandOffToMpv={handOff}
        onClose={vi.fn()}
      />
    );
  }

  await act(async () => root.render(<StatefulMpvPlayer />));

  expect(startEmbeddedMpv).toHaveBeenCalledTimes(1);
  const firstStartReq = vi.mocked(startEmbeddedMpv).mock.calls[0][1];
  expect(firstStartReq).toMatchObject({
    itemId: "one",
    startSeconds: 45,
    mpvAudioId: 1,
    mpvSubtitleId: 1,
  });

  // 模拟 MPV 命名管道上报首帧就绪与进度
  await act(async () => {
    for (const cb of mpvEmbed.listeners) {
      cb({
        sessionToken: firstStartReq.sessionToken,
        itemId: "one",
        positionSec: 46,
        durationSec: 600,
        bufferedSec: 120,
        paused: false,
        buffering: false,
        videoReady: true,
        eofReached: false,
        ended: false,
      });
    }
  });
  expect(stages()).toEqual(["start"]);
  expect(reports.mock.calls[0][2]).toMatchObject({
    itemId: "one",
    playMethod: "DirectPlay",
    positionSec: 46,
  });

  // 1. B 站底栏倍速切换 1.5x -> IPC 实时下发 setSpeed 1.5
  const speedBtn = Array.from(document.querySelectorAll("button")).find((b) =>
    b.textContent?.trim() === "倍速"
  )!;
  await act(async () => speedBtn.click());
  const rate15 = Array.from(document.querySelectorAll("button")).find((b) =>
    b.textContent?.trim() === "1.5x"
  )!;
  await act(async () => rate15.click());
  expect(sendEmbeddedMpvCommand).toHaveBeenCalledWith({ kind: "setSpeed", rate: 1.5 });

  // 2. 长按右方向键 -> IPC 实时下发 3.0x 临时倍速，松开恢复 1.5x
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    vi.advanceTimersByTime(260);
  });
  expect(sendEmbeddedMpvCommand).toHaveBeenLastCalledWith({ kind: "setSpeed", rate: 3.0 });
  expect(document.querySelector('[data-testid="bili-speed-boost"]')?.textContent).toContain("3.0x");
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight" }));
  });
  expect(sendEmbeddedMpvCommand).toHaveBeenLastCalledWith({ kind: "setSpeed", rate: 1.5 });

  // 3. 切换音轨与 PGS 图形字幕：走 MPV 原画无缝 IPC 切轨，绝不重拉 PlaybackInfo 或切 HLS
  const audioMenuBtn = Array.from(document.querySelectorAll("button")).find((b) =>
    b.textContent?.trim() === "音轨"
  )!;
  await act(async () => audioMenuBtn.click());
  const chiAudioBtn = Array.from(document.querySelectorAll("button")).find((b) =>
    b.textContent?.includes("Chinese AAC")
  )!;
  await act(async () => chiAudioBtn.click());
  expect(sendEmbeddedMpvCommand).toHaveBeenLastCalledWith({
    kind: "setAudioTrack",
    mpvAudioId: 2,
  });
  expect(getPlaybackInfo).toHaveBeenCalledTimes(1);
  expect(hls.sources).toHaveLength(0);

  const subMenuBtn = Array.from(document.querySelectorAll("button")).find((b) =>
    b.textContent?.trim() === "字幕"
  )!;
  await act(async () => subMenuBtn.click());
  const pgsSubBtn = Array.from(document.querySelectorAll("button")).find((b) =>
    b.textContent?.includes("繁體原盘图形字幕 (PGS)")
  )!;
  await act(async () => pgsSubBtn.click());
  expect(sendEmbeddedMpvCommand).toHaveBeenLastCalledWith({
    kind: "setSubtitleTrack",
    mpvSubtitleId: 2,
    externalUrl: null,
  });

  // 4. 播完 eofReached -> 结算旧集并自动无缝在内嵌 MPV 中开启下一集
  await act(async () => {
    for (const cb of mpvEmbed.listeners) {
      cb({
        sessionToken: firstStartReq.sessionToken,
        itemId: "one",
        positionSec: 600,
        durationSec: 600,
        bufferedSec: 600,
        paused: true,
        buffering: false,
        videoReady: true,
        eofReached: true,
        ended: false,
      });
    }
  });
  expect(stopEmbeddedMpv).toHaveBeenCalledWith(firstStartReq.sessionToken);
  expect(startEmbeddedMpv).toHaveBeenCalledTimes(2);
  expect(vi.mocked(startEmbeddedMpv).mock.calls[1][1].itemId).toBe("two");
});
