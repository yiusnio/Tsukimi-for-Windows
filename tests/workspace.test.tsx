import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../src/App";
import * as bridge from "../src/services/bridge";
import * as api from "../src/services/jellyfinApi";
import type { HomeView } from "../src/components/LibraryViews";
import type { AccountManagerView } from "../src/components/AccountManagerView";
import type { MusicHubView } from "../src/components/MusicViewAndBar";
import type { Sidebar } from "../src/components/Sidebar";
import type { MediaItem, ServerAccount } from "../src/types/media";

vi.mock("../src/services/bridge", async (original) => ({
  ...await original<typeof bridge>(), loadAppConfig: vi.fn(), getRuntimeInfo: vi.fn(),
  subscribeMpvProgress: vi.fn(async () => () => {}), playInExternalPlayer: vi.fn(),
}));
vi.mock("../src/services/jellyfinApi", async (original) => ({
  ...await original<typeof api>(), getPlaybackInfo: vi.fn(), getLibraries: vi.fn(async () => []),
  getAudioLyrics: vi.fn(async () => []), buildAudioStreamUrl: vi.fn(async () => "https://example.org/song"),
}));
vi.mock("../src/components/Sidebar", () => ({
  Sidebar: ({onNavigate, onRetryLibraries}: ComponentProps<typeof Sidebar>) => <>
    <button id="retry-libraries" onClick={onRetryLibraries} />
    <button id="accounts" onClick={() => onNavigate({kind: "accounts"})} />
    <button id="music" onClick={() => onNavigate({kind: "music"})} />
  </>,
}));
vi.mock("../src/components/AccountManagerView", () => ({
  AccountManagerView: ({config, onConfigChange}: ComponentProps<typeof AccountManagerView>) =>
    <button id="switch" onClick={() => onConfigChange({...config, activeAccountId: "b"})} />,
}));
vi.mock("../src/components/LibraryViews", () => ({
  HomeView: ({account, onPlayItem}: ComponentProps<typeof HomeView>) => <>
    <span id="account">{account.id}</span>
    <button id="default" onClick={() => onPlayItem(movie)} />
    <button id="builtin" onClick={() => onPlayItem(movie, {target: "builtin"})} />
    <button id="mpv" onClick={() => onPlayItem(movie, {target: "mpv"})} />
  </>,
}));
vi.mock("../src/components/VideoPlayerOverlay", () => ({
  VideoPlayerOverlay: (props: ComponentProps<typeof import("../src/components/VideoPlayerOverlay").VideoPlayerOverlay>) => (
    <div id="overlay" data-source={props.initialMediaSourceId} data-position={props.initialPositionSec}
      data-audio={props.initialAudioIndex} data-subtitle={props.initialSubtitleIndex}>
      <button id="handoff" onClick={() => {
        props.onClose();
        props.onHandOffToMpv(props.item, {
          mediaSourceId: "alternate", audioStreamIndex: 7, subtitleStreamIndex: 4, overrideResumeSec: 0,
        });
      }} />
    </div>
  ),
}));
vi.mock("../src/components/MusicViewAndBar", async (original) => ({
  ...await original<typeof import("../src/components/MusicViewAndBar")>(),
  MusicHubView: ({onPlayAudio}: ComponentProps<typeof MusicHubView>) =>
    <button id="song" onClick={() => onPlayAudio(song, [song])} />,
}));

const movie: MediaItem = {
  Id: "movie", Name: "Movie", Type: "Movie", UserData: { PlaybackPositionTicks: 300_000_000 },
};
const song: MediaItem = { Id: "song", Name: "Song", Type: "Audio" };
const accounts: ServerAccount[] = ["a", "b"].map((id) => ({
  id, name: id, serverType: "jellyfin", serverUrl: `https://${id}.example`, username: id,
  userId: id, accessToken: "", isAdmin: false, acceptInvalidCerts: false,
}));
let root: Root;
async function click(id: string) {
  await act(async () => document.getElementById(id)!.click());
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  const config = bridge.getDefaultConfig();
  config.player.defaultPlayer = "external";
  vi.mocked(bridge.loadAppConfig).mockResolvedValue({ ...config, accounts, activeAccountId: "a" });
  vi.mocked(bridge.getRuntimeInfo).mockResolvedValue({proxyPort: 1234, proxyCapability: "", platform: "windows", version: "test"});
  vi.mocked(api.getPlaybackInfo).mockResolvedValue({MediaSources: [{Id: "src"}]});
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(<App />));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("手动选择内置播放器时优先于外部播放器默认值", async () => {
  await click("builtin");
  expect(document.querySelectorAll("#overlay")).toHaveLength(1);
  expect(bridge.playInExternalPlayer).toHaveBeenCalledTimes(0);
});
it.each([["default", true], ["mpv", false]] as const)("%s 入口传递正确的外部播放器类型", async (id, useExternalPlayer) => {
  await click(id);
  expect(bridge.playInExternalPlayer).toHaveBeenCalledWith("a", expect.objectContaining({useExternalPlayer}));
});
it("外部播放器启动失败自动回到内置播放", async () => {
  vi.mocked(bridge.playInExternalPlayer).mockRejectedValueOnce(new Error("unavailable"));
  await click("mpv");
  expect(document.querySelectorAll("#overlay")).toHaveLength(1);
});
it("MPV 交接按片源换算内嵌音轨，失败后恢复原始轨道和零秒进度", async () => {
  vi.mocked(api.getPlaybackInfo).mockResolvedValueOnce({ MediaSources: [
    { Id: "default" },
    { Id: "alternate", MediaStreams: [
      { Index: 0, Type: "Video" }, { Index: 7, Type: "Audio" },
      { Index: 2, Type: "Audio", IsExternal: true }, { Index: 4, Type: "Subtitle" },
      { Index: 1, Type: "Audio" },
    ] },
  ] });
  vi.mocked(bridge.playInExternalPlayer).mockRejectedValueOnce(new Error("unavailable"));
  await click("builtin");
  await click("handoff");
  expect(bridge.playInExternalPlayer).toHaveBeenCalledWith("a", expect.objectContaining({
    mediaSourceId: "alternate", startSeconds: 0, useExternalPlayer: false, mpvAudioId: 2,
    streamUrl: expect.stringContaining("MediaSourceId=alternate"),
    subtitleUrls: [expect.stringContaining("/movie/alternate/Subtitles/4/")],
  }));
  expect(document.getElementById("overlay")?.dataset).toMatchObject({
    source: "alternate", position: "0", audio: "7", subtitle: "4",
  });
});

it("切换账号后忽略上一个账号迟到的媒体库错误", async () => {
  let reject!: (error: Error) => void;
  vi.mocked(api.getLibraries).mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
  await click("retry-libraries");
  await click("accounts");
  await click("switch");
  await act(async () => reject(new Error("old-library-error")));
  expect(document.querySelector("#account")?.textContent).toBe("b");
  expect(document.body.textContent).not.toContain("old-library-error");
});

it("切换账号后延迟返回的旧请求不会启动 MPV", async () => {
  let resolve!: (value: Awaited<ReturnType<typeof api.getPlaybackInfo>>) => void;
  vi.mocked(api.getPlaybackInfo).mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  await click("mpv");
  await click("accounts");
  await click("switch");
  await act(async () => resolve({MediaSources: [{Id: "old"}]}));
  expect(document.querySelector("#account")?.textContent).toBe("b");
  expect(bridge.playInExternalPlayer).toHaveBeenCalledTimes(0);
  expect(document.querySelector("#overlay")).toBeNull();
});
it("切换账号时停止音频、卸载队列，旧曲目只对原账号发起请求", async () => {
  await click("music");
  await click("song");
  const audio = document.querySelector("audio")!;
  expect(audio.src).toContain("song");
  await click("accounts");
  await click("switch");
  expect(document.querySelector("audio")).toBeNull();
  expect(audio.hasAttribute("src")).toBe(false);
  expect(api.buildAudioStreamUrl).toHaveBeenCalledTimes(1);
  expect(api.getAudioLyrics).toHaveBeenCalledTimes(1);
});

it("首页直接唤起 MPV 时自动按首选语言挂载外挂字幕，图形字幕换算为内嵌 sid", async () => {
  vi.mocked(api.getPlaybackInfo).mockResolvedValueOnce({
    MediaSources: [{
      Id: "src-ext",
      MediaStreams: [
        { Index: 0, Type: "Video" },
        { Index: 1, Type: "Audio" },
        { Index: 3, Type: "Subtitle", Codec: "ass", Language: "eng" },
        { Index: 6, Type: "Subtitle", Codec: "ass", Language: "chi", IsExternal: true },
      ],
    }],
  });
  await click("mpv");
  expect(bridge.playInExternalPlayer).toHaveBeenLastCalledWith("a", expect.objectContaining({
    useExternalPlayer: false,
    subtitleUrls: [expect.stringContaining("/movie/src-ext/Subtitles/6/0/Stream.ass")],
  }));

  vi.mocked(api.getPlaybackInfo).mockResolvedValueOnce({
    MediaSources: [{
      Id: "src-pgs",
      MediaStreams: [
        { Index: 0, Type: "Video" },
        { Index: 2, Type: "Subtitle", Codec: "pgssub", Language: "eng" },
        { Index: 5, Type: "Subtitle", Codec: "pgssub", Language: "chi" },
      ],
    }],
  });
  await click("mpv");
  expect(bridge.playInExternalPlayer).toHaveBeenLastCalledWith("a", expect.objectContaining({
    useExternalPlayer: false,
    mpvSubtitleId: 2,
    subtitleUrls: [],
  }));
});
