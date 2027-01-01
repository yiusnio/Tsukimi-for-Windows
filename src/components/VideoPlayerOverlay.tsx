import React, { useCallback, useEffect, useRef, useState } from "react";
import { usePlaybackSession } from "./player/usePlaybackSession";
import { attachDemoVideo } from "./player/attachDemoVideo";
import { useDanmakuCanvas } from "./player/useDanmakuCanvas";
import { PlayerSideDrawers } from "./player/PlayerSideDrawers";
import { SubtitleOverlay } from "./player/SubtitleOverlay";
import { parseSubtitles, type SubtitleCue } from "./player/subtitles";
import type Hls from "hls.js";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import {
  ArrowLeft,
  FastForward,
  ListVideo,
  Loader2,
  Maximize,
  MessageSquare,
  MessageSquareOff,
  Minimize,
  Pause,
  Play,
  Settings2,
  SkipForward,
  Tv,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  DanmakuComment,
  DanmakuConfig,
  DanmakuEpisodeMatch,
  MediaItem,
  MediaStream,
  PlayerConfig,
  ServerAccount,
  VideoLaunchOptions,
} from "../types/media";
import {
  buildSubtitleVttUrl,
  buildVideoStreamUrls,
  fetchSubtitleContent,
  getEpisodes,
  isGraphicalSubtitleCodec,
} from "../services/jellyfinApi";
import {
  fetchDanmakuComments,
  isTauriEnv,
  loadLocalDanmakuFile,
  searchDanmakuEpisodes,
  subscribeMainWindowHidden,
} from "../services/bridge";
import { DEMO_DANMAKU } from "../services/demoData";

interface VideoPlayerOverlayProps {
  item: MediaItem;
  account: ServerAccount;
  proxyPort: number;
  playerConfig: PlayerConfig;
  danmakuConfig: DanmakuConfig;
  initialMediaSourceId?: string;
  initialAudioIndex?: number;
  initialSubtitleIndex?: number | null;
  /** 交接（如从 MPV 回退内置播放器）时指定的续播秒数，优先于条目历史进度 */
  initialPositionSec?: number;
  onUpdateDanmakuConfig: (next: DanmakuConfig) => void;
  onSwitchItem: (
    nextItem: MediaItem,
    options?: { subtitleStreamIndex?: number | null }
  ) => void;
  onHandOffToMpv: (item: MediaItem, options: Omit<VideoLaunchOptions, "target">) => void;
  onClose: () => void;
}

// hls.js 的 response.text 通常只有 "Bad Request"，分片的实际响应在 XHR 的二进制正文中。
// 只识别权限错误，不将服务器返回的原始内容或地址展示给用户。
function isRemuxDenied(data: {
  response?: { code?: number; text?: string };
  networkDetails?: unknown;
}): boolean {
  if (data.response?.code !== 400 && data.response?.code !== 403) return false;
  const response = (data.networkDetails as XMLHttpRequest | undefined)?.response;
  const body =
    typeof response?.byteLength === "number"
      ? new TextDecoder().decode(new Uint8Array(response, 0, Math.min(response.byteLength, 1024)))
      : typeof response === "string"
        ? response.slice(0, 1024)
        : "";
  const denied = /user does not have video remuxing permission/i;
  return denied.test(body) || denied.test(data.response.text ?? "");
}

const REMUX_DENIED =
  "当前账号没有视频重封装权限，无法播放此 HLS 流。请使用 MPV 或联系服务器管理员。";

function getHlsFailureMessage(data: {
  details?: string;
  type?: string;
  response?: { code?: number; text?: string };
}): string {
  const status = data.response?.code ? ` (HTTP ${data.response.code})` : "";
  const body = (data.response?.text || "")
    .replace(/<[^>]*>/g, " ")
    .replace(
      /\b(api_key|apikey|token|access_token|authorization|x-emby-token|x-mediabrowser-token)=([^\s&"']+)/gi,
      "$1=[已隐藏]"
    )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
  return `HLS 播放失败：${data.details || data.type || "未知错误"}${status}${body ? ` · 服务器：${body}` : ""}`;
}

function fmtTime(sec: number): string {
  if (!isFinite(sec) || sec < 0) return "00:00";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

// 切集只替换媒体和会话，保留播放器窗口、音量和倍速。
export const VideoPlayerOverlay: React.FC<VideoPlayerOverlayProps> = (props) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [volume, setVolume] = useState(0.9);
  const [muted, setMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1.0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const toggleFullscreen = async () => {
    const next = !isFullscreen;
    setIsFullscreen(next);
    if (isTauriEnv()) {
      await getCurrentWindow().setFullscreen(next);
    } else if (containerRef.current) {
      if (next) await containerRef.current.requestFullscreen?.();
      else await document.exitFullscreen?.();
    }
  };

  useEffect(() => {
    if (!isFullscreen || !isTauriEnv()) return;
    return () => {
      void getCurrentWindow().setFullscreen(false).catch(() => {});
    };
  }, [isFullscreen]);

  return (
    <div ref={containerRef}>
      <EpisodePlayer
        key={props.item.Id}
        {...props}
        {...{
          volume,
          setVolume,
          muted,
          setMuted,
          playbackRate,
          setPlaybackRate,
          isFullscreen,
          toggleFullscreen,
        }}
      />
    </div>
  );
};

interface PlayerControls {
  volume: number;
  setVolume: (value: number) => void;
  muted: boolean;
  setMuted: (value: boolean) => void;
  playbackRate: number;
  setPlaybackRate: (value: number) => void;
  isFullscreen: boolean;
  toggleFullscreen: () => Promise<void>;
}

const EpisodePlayer: React.FC<VideoPlayerOverlayProps & PlayerControls> = ({
  item,
  account,
  proxyPort,
  playerConfig,
  danmakuConfig,
  initialMediaSourceId,
  initialAudioIndex,
  initialSubtitleIndex,
  initialPositionSec,
  onUpdateDanmakuConfig,
  onSwitchItem,
  onHandOffToMpv,
  onClose,
  volume,
  setVolume,
  muted,
  setMuted,
  playbackRate,
  setPlaybackRate,
  isFullscreen,
  toggleFullscreen,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const trackRef = useRef<HTMLTrackElement | null>(null);
  const danmakuCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fallbackFileInputRef = useRef<HTMLInputElement | null>(null);
  /** 记录用户是否主动关闭了字幕；连播下一集或交接 MPV 时据此保留关闭状态，否则自动为新剧集匹配字幕 */
  const userDisabledSubRef = useRef(initialSubtitleIndex === null);

  const session = usePlaybackSession({
    account,
    item,
    playerConfig,
    initialMediaSourceId,
    initialAudioIndex,
    initialSubtitleIndex,
    initialPositionSec,
  });
  const {
    mediaSource,
    playSessionId,
    streamMode,
    setStreamMode,
    audioIdx,
    setAudioIdx,
    subIdx,
    setSubIdx,
    ready,
  } = session;
  const [reload, setReload] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(true);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  // Prefer Jellyfin's negotiated URL first; retry once with a canonical
  // H.264/AAC stream only when selected-track fragments fail.
  const [forceSafeHls, setForceSafeHls] = useState(false);
  const failedModes = useRef({ direct: false, remuxDenied: false });
  useEffect(() => {
    failedModes.current = { direct: false, remuxDenied: false };
  }, [playSessionId, mediaSource, audioIdx, reload]);
  const [currentTime, setCurrentTime] = useState(session.position.current);
  const [duration, setDuration] = useState(
    item.RunTimeTicks ? item.RunTimeTicks / 10_000_000 : 0
  );
  const [controlsVisible, setControlsVisible] = useState(true);
  const hideControlsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentTimeRef = useRef(currentTime);
  currentTimeRef.current = currentTime;

  const [siblingEpisodes, setSiblingEpisodes] = useState<MediaItem[]>([]);

  // Danmaku States
  const [comments, setComments] = useState<DanmakuComment[]>([]);
  const [danmakuOffset, setDanmakuOffset] = useState(0);
  const [danmakuStatus, setDanmakuStatus] = useState<string>("");
  const [sideDrawer, setSideDrawer] = useState<"none" | "danmaku" | "streams" | "episodes">(
    "none"
  );
  const [manualSearchText, setManualSearchText] = useState(item.SeriesName || item.Name);
  const [episodeMatches, setEpisodeMatches] = useState<DanmakuEpisodeMatch[]>([]);
  const [searchingDanmaku, setSearchingDanmaku] = useState(false);

  const audioStreams = mediaSource?.MediaStreams?.filter((s) => s.Type === "Audio") || [];
  const displayedAudioIdx =
    audioIdx ??
    audioStreams.find((stream) => stream.IsDefault)?.Index ??
    audioStreams[0]?.Index;
  const subStreams = mediaSource?.MediaStreams?.filter((s) => s.Type === "Subtitle") || [];
  const activeSubStream =
    subIdx !== undefined ? subStreams.find((s) => s.Index === subIdx) : undefined;
  const isGraphicalSub = Boolean(
    activeSubStream && isGraphicalSubtitleCodec(activeSubStream.Codec)
  );
  /** 外挂提取被服务器拒绝（如关闭了实时提取内封字幕）时，记录需改为服务端 HLS 烧录的字幕轨索引 */
  const [burnInFallbackSubs, setBurnInFallbackSubs] = useState<number[]>([]);
  const [subtitleCues, setSubtitleCues] = useState<SubtitleCue[]>([]);
  const [subtitleLoading, setSubtitleLoading] = useState(false);
  const [subtitleNotice, setSubtitleNotice] = useState<string | null>(null);
  const [customSubtitleReady, setCustomSubtitleReady] = useState(false);

  useEffect(() => {
    setBurnInFallbackSubs([]);
  }, [item.Id, mediaSource?.Id]);

  const isBurnInFallback = subIdx !== undefined && burnInFallbackSubs.includes(subIdx);
  const shouldBurnInSub = Boolean(
    subIdx !== undefined && (isGraphicalSub || isBurnInFallback)
  );
  const burnInSubIdx = shouldBurnInSub ? subIdx : undefined;

  // PGS / VobSub 等图形字幕或服务器禁止提取的内封字幕，自动切到服务端 HLS 烧录
  useEffect(() => {
    if (shouldBurnInSub && streamMode === "direct" && account.serverType !== "demo") {
      setStreamMode("hls");
    }
  }, [shouldBurnInSub, streamMode, account.serverType, setStreamMode]);

  // 主动通过后端拉取并解析 ASS / SRT / WebVTT 字幕，规避 WebView2 动态 <track> 不激活及样式错位问题；
  // 若服务器未允许实时提取内封字幕（HTTP 4xx/5xx），自动平滑回退到 HLS 烧录。
  useEffect(() => {
    setSubtitleCues([]);
    setCustomSubtitleReady(false);
    setSubtitleNotice(null);

    if (
      subIdx === undefined ||
      !mediaSource ||
      shouldBurnInSub ||
      account.serverType === "demo"
    ) {
      setSubtitleLoading(false);
      return;
    }

    const canServerTranscode =
      mediaSource.SupportsTranscoding !== false && !failedModes.current.remuxDenied;
    if (activeSubStream?.DeliveryMethod === "Encode" && canServerTranscode) {
      setSubtitleLoading(false);
      setBurnInFallbackSubs((prev) => (prev.includes(subIdx) ? prev : [...prev, subIdx]));
      return;
    }

    let cancelled = false;
    setSubtitleLoading(true);

    void fetchSubtitleContent({
      account,
      itemId: item.Id,
      mediaSourceId: mediaSource.Id,
      streamIndex: subIdx,
      stream: activeSubStream,
    })
      .then((res) => {
        if (cancelled) return;
        if (res.kind === "skipped") {
          setSubtitleLoading(false);
          return;
        }
        if (res.kind === "text") {
          setSubtitleCues(parseSubtitles(res.content, res.formatHint));
          setCustomSubtitleReady(true);
          setSubtitleLoading(false);
          return;
        }
        setSubtitleLoading(false);
        if (
          mediaSource.SupportsTranscoding !== false &&
          !failedModes.current.remuxDenied
        ) {
          setBurnInFallbackSubs((prev) =>
            prev.includes(subIdx) ? prev : [...prev, subIdx]
          );
        } else {
          setSubtitleNotice(
            "服务器未开启内封字幕实时提取，可点击右上角「转至 MPV 播放」加载原盘字幕"
          );
        }
      })
      .catch(() => {
        if (!cancelled) setSubtitleLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [account, item.Id, mediaSource, subIdx, activeSubStream, shouldBurnInSub]);

  // 主窗口隐藏到系统托盘时自动暂停视频，避免后台无画面继续出声
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let alive = true;
    subscribeMainWindowHidden(() => {
      if (videoRef.current && !videoRef.current.paused) {
        videoRef.current.pause();
        setPlaying(false);
      }
    })
      .then((fn) => {
        if (alive) unlisten = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (item.Type !== "Episode" || !item.SeriesId) return;
    let cancelled = false;
    void getEpisodes(account, item.SeriesId, item.SeasonId)
      .then((episodes) => {
        if (!cancelled) setSiblingEpisodes(episodes);
      })
      .catch(() => {
        if (!cancelled) setSiblingEpisodes([]);
      });
    return () => {
      cancelled = true;
    };
  }, [account.id, item.SeriesId, item.SeasonId, item.Type]);

  // Auto-match Danmaku
  useEffect(() => {
    let cancelled = false;
    setComments([]);
    setDanmakuOffset(0);

    if (account.serverType === "demo") {
      setComments(DEMO_DANMAKU);
      setDanmakuStatus(`演示弹幕已加载 (${DEMO_DANMAKU.length} 条)`);
      return;
    }

    if (!danmakuConfig.autoMatch) {
      setDanmakuStatus("自动匹配已关闭，可手动搜索或导入弹幕");
      return;
    }

    (async () => {
      try {
        setDanmakuStatus("正在匹配弹弹Play弹幕...");
        const animeQuery = item.SeriesName || item.Name;
        const epQuery =
          item.Type === "Episode" && item.IndexNumber ? String(item.IndexNumber) : "movie";
        const matches = await searchDanmakuEpisodes(animeQuery, epQuery);
        if (cancelled) return;
        setEpisodeMatches(matches);
        if (matches.length > 0) {
          const best = matches[0];
          const list = await fetchDanmakuComments(best.episodeId);
          if (!cancelled) {
            setComments(list);
            setDanmakuStatus(
              `已匹配《${best.animeTitle} · ${best.episodeTitle}》(${list.length} 条)`
            );
          }
        } else {
          setDanmakuStatus("未自动匹配到弹幕，可点击弹幕按钮手动搜索或导入 XML");
        }
      } catch {
        if (!cancelled) setDanmakuStatus("弹幕未加载（可在弹幕面板手动搜索或导入本地文件）");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [item.Id, account.id]);

  const streamRef = useRef<{
    started: boolean;
    play: () => void;
    dispose: () => void;
  } | null>(null);

  const hasStream = () => account.serverType === "demo" || streamRef.current !== null;

  function failPlayback(message: string) {
    session.stop();
    if (hideControlsTimer.current) clearTimeout(hideControlsTimer.current);
    setBuffering(false);
    setPlaying(false);
    setControlsVisible(true);
    setPlaybackError(message);
  }

  function handleDirectFailure() {
    failedModes.current.direct = true;
    if (failedModes.current.remuxDenied) {
      failPlayback(`原画直连失败。${REMUX_DENIED}`);
      streamRef.current?.dispose();
    } else {
      setStreamMode("hls");
    }
  }

  function handlePlayError(error: unknown) {
    const name = (error as DOMException | undefined)?.name;
    if (name === "AbortError" || name === "NotSupportedError") return;
    failPlayback(
      name === "NotAllowedError"
        ? "系统阻止了自动播放，请点击画面或按空格键播放"
        : "启动播放失败，请重新加载媒体流"
    );
  }

  // Attach Media Stream (Demo Canvas Stream OR Direct Play OR HLS.js)
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !ready) return;
    if (account.serverType === "demo") {
      setDuration(18);
      setBuffering(false);
      return attachDemoVideo(video, item.Name, setCurrentTime);
    }
    if (shouldBurnInSub && streamMode === "direct") return;
    const resumeSec = session.position.current;
    let hls: Hls | undefined;
    const urls = buildVideoStreamUrls({
      account,
      proxyPort,
      item,
      mediaSource,
      playSessionId,
      audioStreamIndex: audioIdx,
      subtitleStreamIndex: burnInSubIdx,
      burnInSubtitle: shouldBurnInSub,
      forceTranscodeHls: forceSafeHls || shouldBurnInSub,
      maxBitrate: playerConfig.maxStreamingBitrate,
    });

    setBuffering(true);
    setPlaying(false);
    setPlaybackError(null);
    let cancelled = false;
    const play = () => {
      if (cancelled) return;
      void video.play().catch((error: unknown) => {
        if (!cancelled) handlePlayError(error);
      });
    };
    const dispose = () => {
      if (cancelled) return;
      cancelled = true;
      streamRef.current = null;
      hls?.destroy();
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
    streamRef.current = { started: false, play, dispose };

    const playNative = (url: string) => {
      if (cancelled) return;
      video.src = url;
      video.currentTime = resumeSec;
      play();
    };
    if (streamMode === "direct") {
      playNative(urls.webDirectUrl);
    } else {
      void import("hls.js")
        .then(({ default: Hls }) => {
          if (cancelled) return;
          if (!Hls.isSupported()) {
            playNative(urls.webHlsUrl);
            return;
          }
          hls = new Hls({
            enableWorker: true,
            startPosition: resumeSec,
            fragLoadingMaxRetry: 6,
            fragLoadingRetryDelay: 1000,
            fragLoadingMaxRetryTimeout: 8000,
            manifestLoadingMaxRetry: 4,
            manifestLoadingRetryDelay: 1000,
            manifestLoadingMaxRetryTimeout: 8000,
            levelLoadingMaxRetry: 4,
            levelLoadingRetryDelay: 1000,
            levelLoadingMaxRetryTimeout: 8000,
          });
          hls.on(Hls.Events.MANIFEST_PARSED, play);
          hls.on(Hls.Events.ERROR, (_evt, data) => {
            if (cancelled || !data.fatal) return;
            if (data.details === "fragLoadError" && isRemuxDenied(data)) {
              failedModes.current.remuxDenied = true;
              if (session.canAutoDirect && !failedModes.current.direct && !isGraphicalSub) {
                if (isBurnInFallback) {
                  setBurnInFallbackSubs([]);
                  setSubtitleNotice(
                    "当前账号无转码权限且服务器未允许提取内封字幕，建议转至 MPV 播放"
                  );
                }
                setStreamMode("direct");
              } else {
                failPlayback(REMUX_DENIED);
              }
              dispose();
              return;
            }
            if (
              streamMode === "hls" &&
              !forceSafeHls &&
              !shouldBurnInSub &&
              (data.details === "manifestIncompatibleCodecsError" ||
                (audioIdx !== undefined && data.details === "fragLoadError"))
            ) {
              setPlaybackError(null);
              setBuffering(true);
              setForceSafeHls(true);
              dispose();
              return;
            }
            failPlayback(getHlsFailureMessage(data));
            dispose();
          });
          hls.loadSource(urls.webHlsUrl);
          if (!cancelled) hls.attachMedia(video);
        })
        .catch(() => {
          if (cancelled) return;
          hls?.destroy();
          hls = undefined;
          playNative(urls.webHlsUrl);
        });
    }
    return dispose;
  }, [
    ready,
    playSessionId,
    streamMode,
    mediaSource,
    audioIdx,
    burnInSubIdx,
    shouldBurnInSub,
    proxyPort,
    reload,
    forceSafeHls,
  ]);

  useEffect(() => {
    if (!ready || account.serverType === "demo") return;
    const timer = setInterval(() => {
      session.report("progress", videoRef.current?.paused ?? true);
    }, 10_000);
    return () => clearInterval(timer);
  }, [ready, playSessionId, account.serverType]);

  useEffect(
    () => () => {
      if (hideControlsTimer.current) clearTimeout(hideControlsTimer.current);
    },
    []
  );

  // Codec watchdog: WebView2 (Chromium) 无 HEVC / AC3 / DTS 解码能力。
  useEffect(() => {
    if (!ready || streamMode !== "direct" || account.serverType === "demo") return;
    let cancelled = false;
    const armedAt = performance.now();
    const timer = setInterval(() => {
      if (cancelled) return;
      const v = videoRef.current;
      if (!v) return;
      if (v.videoWidth > 0) {
        clearInterval(timer);
        return;
      }
      const metadataReady = v.readyState >= 2;
      const progressed = v.currentTime > 0.2;
      if (metadataReady && progressed && performance.now() - armedAt > 2500) {
        clearInterval(timer);
        handleDirectFailure();
      }
    }, 500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [ready, streamMode, mediaSource, account.serverType, reload]);

  useDanmakuCanvas({
    canvasRef: danmakuCanvasRef,
    videoRef,
    demoTimeRef: currentTimeRef,
    serverType: account.serverType,
    comments,
    danmakuConfig,
    danmakuOffset,
    playing,
    playbackRate,
  });

  const adjustVolume = (delta: number) => {
    const next = Math.max(0, Math.min(1, Number((volume + delta).toFixed(2))));
    setMuted(false);
    setVolume(next);
    if (videoRef.current) {
      videoRef.current.muted = false;
      videoRef.current.volume = next;
    }
  };

  const togglePlayPause = () => {
    const v = videoRef.current;
    if (!v) return;
    if (playing) {
      v.pause();
      setPlaying(false);
    } else if (account.serverType === "demo") {
      void v.play().catch(handlePlayError);
    } else if (streamRef.current) {
      streamRef.current.play();
    } else if (ready) {
      setReload((n) => n + 1);
    }
  };

  const seekRelative = (delta: number) => {
    const v = videoRef.current;
    if (!v) return;
    const next = Math.max(0, Math.min(duration || 999999, v.currentTime + delta));
    v.currentTime = next;
    session.setPosition(next);
    setCurrentTime(next);
  };

  const keyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyHandlerRef.current = (e: KeyboardEvent) => {
    if (
      document.activeElement?.tagName === "INPUT" ||
      document.activeElement?.tagName === "TEXTAREA"
    ) {
      return;
    }
    if (e.key === " ") {
      e.preventDefault();
      togglePlayPause();
    } else if (e.key === "ArrowRight") {
      seekRelative(5);
    } else if (e.key === "ArrowLeft") {
      seekRelative(-5);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      adjustVolume(0.05);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      adjustVolume(-0.05);
    } else if (e.key.toLowerCase() === "m") {
      const next = !muted;
      setMuted(next);
      if (videoRef.current) videoRef.current.muted = next;
    } else if (e.key.toLowerCase() === "f") {
      void toggleFullscreen();
    } else if (e.key.toLowerCase() === "d") {
      onUpdateDanmakuConfig({
        ...danmakuConfig,
        enabled: !danmakuConfig.enabled,
      });
    } else if (e.key === "Escape") {
      if (isFullscreen) void toggleFullscreen();
      else onClose();
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => keyHandlerRef.current(e);
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const bumpControls = () => {
    setControlsVisible(true);
    if (hideControlsTimer.current) clearTimeout(hideControlsTimer.current);
    hideControlsTimer.current = setTimeout(() => {
      if (playing && sideDrawer === "none") setControlsVisible(false);
    }, 3200);
  };

  const handOffToMpv = () => {
    const seconds =
      streamRef.current?.started && videoRef.current
        ? videoRef.current.currentTime
        : session.position.current;
    session.stop(seconds);
    onClose();
    onHandOffToMpv(item, {
      overrideResumeSec: seconds,
      mediaSourceId: mediaSource?.Id ?? initialMediaSourceId,
      audioStreamIndex: audioIdx,
      subtitleStreamIndex: userDisabledSubRef.current ? null : subIdx,
    });
  };

  const handleManualDanmakuSearch = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (!manualSearchText.trim()) return;
      setSearchingDanmaku(true);
      try {
        const list = await searchDanmakuEpisodes(manualSearchText.trim());
        setEpisodeMatches(list);
      } catch (error: unknown) {
        setDanmakuStatus(`搜索失败: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        setSearchingDanmaku(false);
      }
    },
    [manualSearchText]
  );

  const handleSelectDanmakuMatch = useCallback(async (m: DanmakuEpisodeMatch) => {
    try {
      const list = await fetchDanmakuComments(m.episodeId);
      setComments(list);
      setDanmakuStatus(`已加载《${m.animeTitle} · ${m.episodeTitle}》(${list.length} 条)`);
    } catch (error) {
      setDanmakuStatus(
        `弹幕加载失败：${error instanceof Error ? error.message : String(error)}`
      );
    }
  }, []);

  const handleImportLocalDanmaku = useCallback(async () => {
    if (isTauriEnv()) {
      const selected = await openFileDialog({
        multiple: false,
        filters: [{ name: "弹幕文件 (XML / JSON)", extensions: ["xml", "json"] }],
      });
      if (typeof selected === "string") {
        const list = await loadLocalDanmakuFile(selected);
        setComments(list);
        setDanmakuStatus(`已导入本地弹幕 (${list.length} 条)`);
      }
    } else {
      fallbackFileInputRef.current?.click();
    }
  }, []);

  const handleAdjustDanmakuOffset = useCallback((step: number) => {
    setDanmakuOffset((o) => Number((o + step).toFixed(1)));
  }, []);

  const handleSelectPlaybackRate = useCallback(
    (r: number) => {
      setPlaybackRate(r);
      if (videoRef.current) videoRef.current.playbackRate = r;
    },
    [setPlaybackRate]
  );

  const handleSelectAudioStream = useCallback(
    (index: number) => {
      setAudioIdx(index);
      if (account.serverType !== "demo") setStreamMode("hls");
    },
    [account.serverType, setAudioIdx, setStreamMode]
  );

  const handleSelectSubtitleStream = useCallback(
    (index: number | undefined, stream?: MediaStream) => {
      userDisabledSubRef.current = index === undefined;
      setSubIdx(index);
      if (
        index !== undefined &&
        stream &&
        isGraphicalSubtitleCodec(stream.Codec) &&
        account.serverType !== "demo"
      ) {
        setStreamMode("hls");
      }
    },
    [account.serverType, setSubIdx, setStreamMode]
  );

  const switchToEpisode = useCallback(
    (ep: MediaItem) => {
      onSwitchItem(ep, {
        subtitleStreamIndex: userDisabledSubRef.current ? null : undefined,
      });
    },
    [onSwitchItem]
  );

  const handleSelectEpisode = useCallback(
    (ep: MediaItem) => {
      setSideDrawer("none");
      switchToEpisode(ep);
    },
    [switchToEpisode]
  );

  const activeVttUrl =
    subIdx !== undefined && mediaSource && !shouldBurnInSub
      ? buildSubtitleVttUrl(account, proxyPort, item.Id, mediaSource.Id, subIdx, false)
      : "";

  // WebView2 中动态插入/切换 <track default> 时，原生 TextTrack.mode 默认保持 disabled；
  // 当自定义字幕叠加层尚未接管（如浏览器预览模式）时显式设为 showing，接管后设为 hidden 防止双层重叠。
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const syncTrackModes = () => {
      const targetMode: TextTrackMode =
        activeVttUrl && !customSubtitleReady ? "showing" : "hidden";
      if (trackRef.current?.track) {
        trackRef.current.track.mode = targetMode;
      }
      const tracks = video.textTracks;
      if (!tracks) return;
      for (let i = 0; i < tracks.length; i++) {
        tracks[i].mode = targetMode;
      }
    };
    syncTrackModes();
    video.addEventListener("loadedmetadata", syncTrackModes);
    return () => {
      video.removeEventListener("loadedmetadata", syncTrackModes);
    };
  }, [activeVttUrl, customSubtitleReady]);

  const currentEpIdx = siblingEpisodes.findIndex((e) => e.Id === item.Id);
  const nextEpisode =
    currentEpIdx >= 0 && currentEpIdx + 1 < siblingEpisodes.length
      ? siblingEpisodes[currentEpIdx + 1]
      : null;

  return (
    <div
      onMouseMove={bumpControls}
      onWheel={(e) => {
        if (sideDrawer === "none" && e.deltaY !== 0) {
          adjustVolume(e.deltaY < 0 ? 0.05 : -0.05);
          bumpControls();
        }
      }}
      className="fixed inset-0 bg-black z-50 flex flex-col select-none overflow-hidden"
    >
      <input
        ref={fallbackFileInputRef}
        type="file"
        accept=".xml,.json"
        className="hidden"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          const txt = await f.text();
          const parsed: DanmakuComment[] = [];
          const doc = new DOMParser().parseFromString(txt, "text/xml");
          doc.querySelectorAll("d").forEach((node) => {
            const p = (node.getAttribute("p") || "").split(",");
            const text = (node.textContent || "").trim();
            if (text) {
              parsed.push({
                time: parseFloat(p[0] || "0"),
                mode: parseInt(p[1] || "1", 10),
                fontSize: parseInt(p[2] || "25", 10),
                color: parseInt(p[3] || "16777215", 10),
                text,
              });
            }
          });
          parsed.sort((a, b) => a.time - b.time);
          setComments(parsed);
          setDanmakuStatus(`已导入本地弹幕 (${parsed.length} 条)`);
        }}
      />

      {/* Video & Danmaku Canvas Stage */}
      <div
        onClick={togglePlayPause}
        onDoubleClick={toggleFullscreen}
        className="relative flex-1 w-full h-full flex items-center justify-center bg-black"
      >
        <video
          ref={videoRef}
          className="w-full h-full object-contain"
          crossOrigin="anonymous"
          onWaiting={() => {
            if (hasStream()) setBuffering(true);
          }}
          onPlaying={(event) => {
            if (!hasStream()) return;
            if (streamRef.current) streamRef.current.started = true;
            session.onPlaying(event.currentTarget.currentTime);
            setPlaybackError(null);
            setBuffering(false);
            setPlaying(true);
          }}
          onPause={() => {
            if (hasStream()) setPlaying(false);
          }}
          onCanPlay={() => {
            if (hasStream()) setBuffering(false);
          }}
          onTimeUpdate={(e) => {
            if (!streamRef.current?.started) return;
            const t = e.currentTarget.currentTime;
            session.onTimeUpdate(t);
            setCurrentTime(t);
          }}
          onLoadedMetadata={(e) => {
            if (!hasStream()) return;
            e.currentTarget.playbackRate = playbackRate;
            e.currentTarget.volume = volume;
            e.currentTarget.muted = muted;
            if (e.currentTarget.duration && isFinite(e.currentTarget.duration)) {
              setDuration(e.currentTarget.duration);
            }
          }}
          onError={() => {
            if (!hasStream()) return;
            const code = videoRef.current?.error?.code;
            if (streamMode === "direct" && account.serverType !== "demo") {
              handleDirectFailure();
              return;
            }
            if (
              streamMode === "hls" &&
              !forceSafeHls &&
              !shouldBurnInSub &&
              account.serverType !== "demo" &&
              (audioIdx !== undefined || Boolean(mediaSource?.TranscodingUrl))
            ) {
              setPlaybackError(null);
              setBuffering(true);
              setForceSafeHls(true);
              return;
            }
            failPlayback(`媒体流加载失败（错误码 ${code ?? "未知"}）`);
            streamRef.current?.dispose();
          }}
          onSeeked={(e) => {
            if (!hasStream()) return;
            setCurrentTime(e.currentTarget.currentTime);
          }}
          onEnded={() => {
            if (account.serverType !== "demo" && !streamRef.current?.started) return;
            const endedPosition =
              videoRef.current?.currentTime || videoRef.current?.duration || duration;
            session.stop(endedPosition);
            if (playerConfig.autoPlayNext && nextEpisode) {
              switchToEpisode(nextEpisode);
            } else {
              setPlaying(false);
            }
          }}
        >
          {activeVttUrl && (
            <track
              ref={trackRef}
              key={activeVttUrl}
              kind="subtitles"
              src={activeVttUrl}
              default
              label="Subtitles"
            />
          )}
        </video>

        {/* Danmaku Canvas Overlay */}
        <canvas
          ref={danmakuCanvasRef}
          className="absolute inset-0 w-full h-full pointer-events-none"
        />

        {/* Built-in ASS / SRT / WebVTT Subtitle Overlay */}
        {subIdx !== undefined && !shouldBurnInSub && (
          <SubtitleOverlay
            videoRef={videoRef}
            currentTime={currentTime}
            playing={playing}
            controlsVisible={controlsVisible}
            cues={subtitleCues}
            loading={subtitleLoading}
            notice={subtitleNotice}
          />
        )}

        {buffering && !playbackError && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <div className="px-4 py-3 rounded-2xl bg-black/70 backdrop-blur-md flex items-center gap-2.5 text-sm text-slate-200">
              <Loader2 className="w-5 h-5 animate-spin text-indigo-400" />
              <span>
                正在缓冲媒体流 (
                {streamMode === "direct"
                  ? "原画直连"
                  : shouldBurnInSub
                    ? "HLS 字幕烧录转码"
                    : forceSafeHls
                      ? "H.264/AAC 兼容转码"
                      : "HLS 转码"}
                )...
              </span>
            </div>
          </div>
        )}

        {playbackError && (
          <div
            role="alert"
            className="absolute inset-0 flex items-center justify-center px-6 text-center pointer-events-none"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="pointer-events-auto flex flex-col items-center gap-3 max-w-lg rounded-2xl bg-black/78 backdrop-blur-md px-6 py-5 text-slate-100 shadow-2xl"
            >
              <div className="text-sm font-medium">{playbackError}</div>
              <div className="text-xs text-slate-400">
                可尝试切换播放模式：当前为 {streamMode === "direct" ? "原画直连" : "HLS 转码"}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setPlaybackError(null);
                    setStreamMode((mode) => (mode === "direct" ? "hls" : "direct"));
                  }}
                  className="px-3.5 py-2 rounded-xl bg-white/12 hover:bg-white/20 text-xs font-semibold transition"
                >
                  换一种播放模式重试
                </button>
                <button
                  type="button"
                  onClick={() => setReload((n) => n + 1)}
                  className="px-3.5 py-2 rounded-xl bg-white/6 hover:bg-white/14 text-xs font-medium transition"
                >
                  重新加载
                </button>
                <button
                  type="button"
                  onClick={handOffToMpv}
                  className="px-3.5 py-2 rounded-xl bg-amber-500/25 hover:bg-amber-500/35 border border-amber-400/40 text-xs font-semibold text-amber-200 transition"
                >
                  转至 MPV 播放
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Top Header Overlay */}
      <div
        className={`absolute top-0 inset-x-0 p-4 bg-gradient-to-b from-black/85 via-black/40 to-transparent flex items-center justify-between transition-opacity duration-200 ${
          controlsVisible ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}
      >
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭播放器"
            className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white transition"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div>
            <div className="text-base font-semibold text-white">
              {item.SeriesName
                ? `${item.SeriesName} · EP${item.IndexNumber ?? ""} ${item.Name}`
                : item.Name}
            </div>
            <div className="text-xs text-slate-300 flex items-center gap-2">
              <span className="px-1.5 py-0.2 rounded bg-indigo-500/30 text-indigo-200 font-medium">
                {streamMode === "direct"
                  ? "Direct Play 原画直连"
                  : shouldBurnInSub
                    ? "HLS 字幕烧录"
                    : forceSafeHls
                      ? "HLS 兼容转码 H.264/AAC"
                      : "HLS 实时转码"}
              </span>
              {danmakuStatus && <span>· {danmakuStatus}</span>}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setStreamMode((m) => (m === "direct" ? "hls" : "direct"))}
            className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs text-slate-100 font-medium transition"
            title="如果遇到浏览器不支持的杜比/HEVC音视频封装，可一键切换 HLS 服务端转码"
          >
            切换 {streamMode === "direct" ? "HLS 转码兼容" : "Direct 原画"}
          </button>

          <button
            onClick={handOffToMpv}
            className="px-3 py-1.5 rounded-xl bg-amber-500/25 hover:bg-amber-500/35 border border-amber-400/40 text-xs text-amber-200 font-medium flex items-center gap-1.5 transition"
          >
            <Tv className="w-3.5 h-3.5" /> 转至 MPV 播放
          </button>
        </div>
      </div>

      {/* Right Side Settings / Danmaku / Episodes Drawer */}
      <PlayerSideDrawers
        sideDrawer={sideDrawer}
        itemId={item.Id}
        danmakuConfig={danmakuConfig}
        onUpdateDanmakuConfig={onUpdateDanmakuConfig}
        danmakuOffset={danmakuOffset}
        onAdjustDanmakuOffset={handleAdjustDanmakuOffset}
        manualSearchText={manualSearchText}
        onManualSearchTextChange={setManualSearchText}
        onManualDanmakuSearch={handleManualDanmakuSearch}
        searchingDanmaku={searchingDanmaku}
        episodeMatches={episodeMatches}
        onSelectDanmakuMatch={handleSelectDanmakuMatch}
        onImportLocalDanmaku={handleImportLocalDanmaku}
        playbackRate={playbackRate}
        onSelectPlaybackRate={handleSelectPlaybackRate}
        audioStreams={audioStreams}
        displayedAudioIdx={displayedAudioIdx}
        onSelectAudioStream={handleSelectAudioStream}
        subStreams={subStreams}
        subIdx={subIdx}
        onSelectSubtitleStream={handleSelectSubtitleStream}
        siblingEpisodes={siblingEpisodes}
        onSelectEpisode={handleSelectEpisode}
      />

      {/* Bottom Transport Controls */}
      <div
        className={`absolute bottom-0 inset-x-0 p-4 pt-8 bg-gradient-to-t from-black/90 via-black/55 to-transparent space-y-2.5 transition-opacity duration-200 ${
          controlsVisible ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}
      >
        <div className="flex items-center gap-3 text-xs font-mono text-slate-200">
          <span>{fmtTime(currentTime)}</span>
          <input
            type="range"
            min={0}
            max={duration || 100}
            step={0.5}
            value={currentTime}
            onChange={(e) => {
              const v = Number(e.target.value);
              session.setPosition(v);
              setCurrentTime(v);
              if (videoRef.current) videoRef.current.currentTime = v;
            }}
            className="flex-1 h-1.5 accent-indigo-400 cursor-pointer"
          />
          <span>{fmtTime(duration)}</span>
        </div>

        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <button
              onClick={togglePlayPause}
              className="w-10 h-10 rounded-full bg-indigo-500 hover:bg-indigo-400 text-white flex items-center justify-center shadow"
            >
              {playing ? (
                <Pause className="w-5 h-5 fill-white" />
              ) : (
                <Play className="w-5 h-5 fill-white ml-0.5" />
              )}
            </button>

            <button
              onClick={() => seekRelative(10)}
              className="p-2 rounded-lg text-slate-200 hover:bg-white/10"
              title="快进 10 秒"
            >
              <FastForward className="w-4 h-4" />
            </button>

            {nextEpisode && (
              <button
                onClick={() => switchToEpisode(nextEpisode)}
                className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs text-slate-100 flex items-center gap-1"
                title={`下一集：${nextEpisode.Name}`}
              >
                <SkipForward className="w-3.5 h-3.5" /> 下一集
              </button>
            )}

            <div className="flex items-center gap-1.5 ml-2">
              <button
                onClick={() => {
                  const next = !muted;
                  setMuted(next);
                  if (videoRef.current) videoRef.current.muted = next;
                }}
                className="text-slate-200 hover:text-white"
              >
                {muted || volume === 0 ? (
                  <VolumeX className="w-4 h-4" />
                ) : (
                  <Volume2 className="w-4 h-4" />
                )}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setMuted(false);
                  setVolume(val);
                  if (videoRef.current) {
                    videoRef.current.muted = false;
                    videoRef.current.volume = val;
                  }
                }}
                className="w-20 h-1 accent-indigo-400 cursor-pointer"
              />
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() =>
                onUpdateDanmakuConfig({
                  ...danmakuConfig,
                  enabled: !danmakuConfig.enabled,
                })
              }
              className={`px-2.5 py-1.5 rounded-xl text-xs font-medium flex items-center gap-1.5 transition ${
                danmakuConfig.enabled
                  ? "bg-indigo-500/30 text-indigo-200 border border-indigo-400/40"
                  : "bg-white/10 text-slate-400"
              }`}
              title="开关弹幕 (快捷键 D)"
            >
              {danmakuConfig.enabled ? (
                <MessageSquare className="w-3.5 h-3.5" />
              ) : (
                <MessageSquareOff className="w-3.5 h-3.5" />
              )}
              弹幕 {comments.length > 0 ? `(${comments.length})` : ""}
            </button>

            <button
              onClick={() => setSideDrawer((d) => (d === "danmaku" ? "none" : "danmaku"))}
              className={`px-2.5 py-1.5 rounded-xl text-xs transition ${
                sideDrawer === "danmaku"
                  ? "bg-indigo-500 text-white"
                  : "bg-white/10 hover:bg-white/20 text-slate-200"
              }`}
            >
              弹幕设置
            </button>

            <button
              onClick={() => setSideDrawer((d) => (d === "streams" ? "none" : "streams"))}
              className={`px-2.5 py-1.5 rounded-xl text-xs flex items-center gap-1 transition ${
                sideDrawer === "streams"
                  ? "bg-indigo-500 text-white"
                  : "bg-white/10 hover:bg-white/20 text-slate-200"
              }`}
            >
              <Settings2 className="w-3.5 h-3.5" /> 音轨/字幕/{playbackRate}x
            </button>

            {siblingEpisodes.length > 1 && (
              <button
                onClick={() => setSideDrawer((d) => (d === "episodes" ? "none" : "episodes"))}
                className={`px-2.5 py-1.5 rounded-xl text-xs flex items-center gap-1 transition ${
                  sideDrawer === "episodes"
                    ? "bg-indigo-500 text-white"
                    : "bg-white/10 hover:bg-white/20 text-slate-200"
                }`}
              >
                <ListVideo className="w-3.5 h-3.5" /> 选集
              </button>
            )}

            <button
              onClick={toggleFullscreen}
              className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white"
              title="全屏切换 (F / 双击画面)"
            >
              {isFullscreen ? <Minimize className="w-4 h-4" /> : <Maximize className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
