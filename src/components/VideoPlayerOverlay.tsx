import React, { useCallback, useEffect, useRef, useState } from "react";
import { usePlaybackSession } from "./player/usePlaybackSession";
import { attachDemoVideo } from "./player/attachDemoVideo";
import { useDanmakuCanvas, type ExternalClockSync } from "./player/useDanmakuCanvas";
import {
  BiliControlBar,
  formatPlayerTime,
  type ActivePopover,
} from "./player/BiliControlBar";
import { SubtitleOverlay } from "./player/SubtitleOverlay";
import { parseSubtitles, type SubtitleCue } from "./player/subtitles";
import type Hls from "hls.js";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import {
  ChevronLeft,
  FastForward,
  Loader2,
  Play,
  Rewind,
  Tv,
  Volume1,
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
  isMatroskaOrWebmContainer,
} from "../services/jellyfinApi";
import {
  fetchDanmakuComments,
  getEmbeddedSubtitles,
  isTauriEnv,
  loadLocalDanmakuFile,
  searchDanmakuEpisodes,
  sendEmbeddedMpvCommand,
  startEmbeddedMpv,
  stopEmbeddedMpv,
  subscribeEmbeddedMpvEvents,
  subscribeMainWindowHidden,
} from "../services/bridge";
import { DEMO_DANMAKU } from "../services/demoData";

interface VideoPlayerOverlayProps {
  item: MediaItem;
  account: ServerAccount;
  proxyPort: number;
  playerConfig: PlayerConfig;
  danmakuConfig: DanmakuConfig;
  preferredEngine?: "mpv" | "web";
  mpvAvailable?: boolean;
  initialMediaSourceId?: string;
  initialAudioIndex?: number;
  initialSubtitleIndex?: number | null;
  /** 交接（如从 MPV 回退内置播放器）时指定的续播秒数，优先于条目历史进度 */
  initialPositionSec?: number;
  onEmbeddedMpvActiveChange?: (active: boolean) => void;
  onUpdateDanmakuConfig: (next: DanmakuConfig) => void;
  onSwitchItem: (
    nextItem: MediaItem,
    options?: { subtitleStreamIndex?: number | null }
  ) => void;
  onHandOffToMpv: (item: MediaItem, options: Omit<VideoLaunchOptions, "target">) => void;
  onClose: () => void;
}

type OsdIndicator =
  | { kind: "volume"; pct: number; muted: boolean }
  | { kind: "seek"; text: string; forward: boolean }
  | { kind: "text"; text: string };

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
      ? new TextDecoder().decode(
          new Uint8Array(response, 0, Math.min(response.byteLength, 1024))
        )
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

// 切集只替换媒体和会话，保留播放器窗口、音量、倍速、字幕字号和当前内嵌引擎设置。
export const VideoPlayerOverlay: React.FC<VideoPlayerOverlayProps> = (props) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canEmbedMpv = Boolean(
    isTauriEnv() && props.account.serverType !== "demo" && props.mpvAvailable
  );
  const [engine, setEngine] = useState<"mpv" | "web">(() =>
    props.preferredEngine === "mpv" && canEmbedMpv ? "mpv" : "web"
  );
  const [volume, setVolume] = useState(0.9);
  const [muted, setMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1.0);
  const [subtitleScale, setSubtitleScale] = useState(1.0);
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    if (props.preferredEngine === "mpv" && canEmbedMpv) {
      setEngine("mpv");
    } else if (!canEmbedMpv && engine === "mpv") {
      setEngine("web");
    }
  }, [props.preferredEngine, canEmbedMpv]);

  const onEmbedChangeRef = useRef(props.onEmbeddedMpvActiveChange);
  onEmbedChangeRef.current = props.onEmbeddedMpvActiveChange;
  useEffect(() => {
    onEmbedChangeRef.current?.(engine === "mpv");
  }, [engine]);
  useEffect(
    () => () => {
      onEmbedChangeRef.current?.(false);
    },
    []
  );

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
          engine,
          setEngine,
          canEmbedMpv,
          volume,
          setVolume,
          muted,
          setMuted,
          playbackRate,
          setPlaybackRate,
          subtitleScale,
          setSubtitleScale,
          isFullscreen,
          toggleFullscreen,
        }}
      />
    </div>
  );
};

interface PlayerControls {
  engine: "mpv" | "web";
  setEngine: (next: "mpv" | "web") => void;
  canEmbedMpv: boolean;
  volume: number;
  setVolume: (value: number) => void;
  muted: boolean;
  setMuted: (value: boolean) => void;
  playbackRate: number;
  setPlaybackRate: (value: number) => void;
  subtitleScale: number;
  setSubtitleScale: (value: number) => void;
  isFullscreen: boolean;
  toggleFullscreen: () => Promise<void>;
}

const TEMP_BOOST_RATE = 3.0;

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
  engine,
  setEngine,
  canEmbedMpv,
  volume,
  setVolume,
  muted,
  setMuted,
  playbackRate,
  setPlaybackRate,
  subtitleScale,
  setSubtitleScale,
  isFullscreen,
  toggleFullscreen,
}) => {
  const isMpvEngine = engine === "mpv";
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const trackRef = useRef<HTMLTrackElement | null>(null);
  const danmakuCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fallbackFileInputRef = useRef<HTMLInputElement | null>(null);
  /** 记录用户是否主动关闭了字幕；连播下一集或交接 MPV 时据此保留关闭状态，否则自动为新剧集匹配字幕 */
  const userDisabledSubRef = useRef(initialSubtitleIndex === null);
  const [mpvHostMounted, setMpvHostMounted] = useState(false);
  const mpvStartedRef = useRef(false);
  const mpvEofHandledRef = useRef(false);
  const mpvClockRef = useRef<ExternalClockSync>({
    baseSec: initialPositionSec ?? 0,
    perfAt: performance.now(),
  });

  const session = usePlaybackSession({
    account,
    item,
    playerConfig,
    initialMediaSourceId,
    initialAudioIndex,
    initialSubtitleIndex,
    initialPositionSec,
    liveAudioSwitch: isMpvEngine,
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
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [duration, setDuration] = useState(
    item.RunTimeTicks ? item.RunTimeTicks / 10_000_000 : 0
  );
  const [controlsVisible, setControlsVisible] = useState(true);
  const [activePopover, setActivePopover] = useState<ActivePopover>("none");
  const chromeHoveredRef = useRef(false);
  const hideControlsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentTimeRef = useRef(currentTime);
  currentTimeRef.current = currentTime;
  const playingRef = useRef(playing);
  playingRef.current = playing;

  // Bilibili HUD / OSD Toast & Long-Press 3.0x Temporary Speed Boost
  const [osd, setOsd] = useState<OsdIndicator | null>(null);
  const osdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [tempSpeedBoosting, setTempSpeedBoosting] = useState(false);
  const tempBoostRef = useRef(false);
  const boostPausedBeforeRef = useRef(false);
  const rightKeyHoldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rightKeyDownRef = useRef(false);
  const pointerHoldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pointerBoostTriggeredRef = useRef(false);
  const singleClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [siblingEpisodes, setSiblingEpisodes] = useState<MediaItem[]>([]);
  const [subtitleOffset, setSubtitleOffset] = useState(0);

  // Danmaku States
  const [comments, setComments] = useState<DanmakuComment[]>([]);
  const [danmakuOffset, setDanmakuOffset] = useState(0);
  const [danmakuStatus, setDanmakuStatus] = useState<string>("");
  const [manualSearchText, setManualSearchText] = useState(item.SeriesName || item.Name);
  const [episodeMatches, setEpisodeMatches] = useState<DanmakuEpisodeMatch[]>([]);
  const [searchingDanmaku, setSearchingDanmaku] = useState(false);

  const showOsd = useCallback((next: OsdIndicator) => {
    if (osdTimerRef.current) clearTimeout(osdTimerRef.current);
    setOsd(next);
    osdTimerRef.current = setTimeout(() => {
      setOsd(null);
      osdTimerRef.current = null;
    }, 1150);
  }, []);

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
  const embeddedSubStreams = [...subStreams]
    .filter((s) => !s.IsExternal)
    .sort((a, b) => a.Index - b.Index);
  const activeEmbeddedSubOrdinal =
    activeSubStream && !activeSubStream.IsExternal
      ? embeddedSubStreams.findIndex((s) => s.Index === activeSubStream.Index)
      : -1;
  const canExtractEmbeddedMkvLocally = Boolean(
    isTauriEnv() &&
      proxyPort > 0 &&
      account.serverType !== "demo" &&
      mediaSource &&
      isMatroskaOrWebmContainer(mediaSource.Container) &&
      !isGraphicalSub &&
      activeEmbeddedSubOrdinal >= 0
  );

  /** 外挂提取被服务器拒绝（如关闭了实时提取内封字幕）时，记录在非 MKV 或 HLS 模式下需服务端烧录的字幕轨索引 */
  const [burnInFallbackSubs, setBurnInFallbackSubs] = useState<number[]>([]);
  const [unsupportedLocalMkvSubs, setUnsupportedLocalMkvSubs] = useState<number[]>([]);
  const [hlsBurnInBlocked, setHlsBurnInBlocked] = useState(false);
  const [externalSubLoaded, setExternalSubLoaded] = useState(false);
  const [subtitleCues, setSubtitleCues] = useState<SubtitleCue[]>([]);
  const [subtitleLoading, setSubtitleLoading] = useState(false);
  const [subtitleNotice, setSubtitleNotice] = useState<string | null>(null);
  const [customSubtitleReady, setCustomSubtitleReady] = useState(false);
  const pollEmbeddedSubRef = useRef<(() => void) | null>(null);
  const lastProgressPollAtRef = useRef(0);
  const externalSubFailedRef = useRef(false);
  const streamModeRef = useRef(streamMode);
  streamModeRef.current = streamMode;

  useEffect(() => {
    setBurnInFallbackSubs([]);
    setUnsupportedLocalMkvSubs([]);
    setHlsBurnInBlocked(false);
    setSubtitleOffset(0);
  }, [item.Id, mediaSource?.Id]);

  const canUseLocalMkvForActiveSub =
    canExtractEmbeddedMkvLocally &&
    subIdx !== undefined &&
    !unsupportedLocalMkvSubs.includes(subIdx);
  const isLocalMkvDirectMode =
    !isMpvEngine && canUseLocalMkvForActiveSub && streamMode === "direct";
  const isBurnInFallback = subIdx !== undefined && burnInFallbackSubs.includes(subIdx);
  const shouldBurnInSub = Boolean(
    !isMpvEngine &&
      !hlsBurnInBlocked &&
      subIdx !== undefined &&
      (isGraphicalSub || (isBurnInFallback && !isLocalMkvDirectMode))
  );
  const burnInSubIdx = shouldBurnInSub ? subIdx : undefined;

  // PGS / VobSub 等图形字幕或非 MKV 场景下禁止提取的内封字幕，在 Web 引擎下切到服务端 HLS 烧录
  useEffect(() => {
    if (!isMpvEngine && shouldBurnInSub && streamMode === "direct" && account.serverType !== "demo") {
      setStreamMode("hls");
    }
  }, [isMpvEngine, shouldBurnInSub, streamMode, account.serverType, setStreamMode]);

  // 主动通过后端拉取并解析 ASS / SRT / WebVTT 字幕（仅 Web 播放内核启用；内嵌 MPV 由原生 libass 直接渲染全特效与内封字体）
  useEffect(() => {
    setSubtitleCues([]);
    setCustomSubtitleReady(false);
    setSubtitleNotice(null);
    setExternalSubLoaded(false);
    externalSubFailedRef.current = false;

    if (
      isMpvEngine ||
      subIdx === undefined ||
      !mediaSource ||
      shouldBurnInSub ||
      account.serverType === "demo"
    ) {
      setSubtitleLoading(false);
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
          setExternalSubLoaded(true);
          setSubtitleCues(parseSubtitles(res.content, res.formatHint));
          setCustomSubtitleReady(true);
          setSubtitleLoading(false);
          setSubtitleNotice(null);
          return;
        }
        externalSubFailedRef.current = true;
        if (canUseLocalMkvForActiveSub && streamModeRef.current === "direct") {
          // 登记备用标记（仅当原画直连本身因视频编码失败退入 HLS 时才启用烧录），当前保持原画直连本地解复用！
          setBurnInFallbackSubs((prev) =>
            prev.includes(subIdx) ? prev : [...prev, subIdx]
          );
          pollEmbeddedSubRef.current?.();
          return;
        }
        setSubtitleLoading(false);
        if (
          mediaSource.SupportsTranscoding !== false &&
          !failedModes.current.remuxDenied &&
          !hlsBurnInBlocked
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
  }, [
    account,
    item.Id,
    mediaSource,
    subIdx,
    activeSubStream,
    shouldBurnInSub,
    canUseLocalMkvForActiveSub,
    hlsBurnInBlocked,
    isMpvEngine,
  ]);

  // 本地流媒体代理 MKV/WebM 内嵌字幕实时同步（原画直连零转码提取 ASS / SRT / WebVTT）
  useEffect(() => {
    if (
      !isLocalMkvDirectMode ||
      externalSubLoaded ||
      shouldBurnInSub ||
      subIdx === undefined ||
      !mediaSource ||
      activeEmbeddedSubOrdinal < 0
    ) {
      pollEmbeddedSubRef.current = null;
      return;
    }

    let cancelled = false;
    let inFlight = false;
    let lastVersion: number | null = null;
    const msId = mediaSource.Id || item.Id;

    const pollNow = () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      void getEmbeddedSubtitles({
        accountId: account.id,
        itemId: item.Id,
        mediaSourceId: msId,
        subOrdinal: activeEmbeddedSubOrdinal,
        sinceVersion: lastVersion,
      })
        .then((snap) => {
          inFlight = false;
          if (cancelled) return;
          if (snap.status === "ready") {
            lastVersion = snap.version;
            const formatHint = snap.format === "vtt" ? "vtt" : "ass";
            setSubtitleCues(parseSubtitles(snap.content || "", formatHint));
            setCustomSubtitleReady(true);
            setSubtitleLoading(false);
            setSubtitleNotice(null);
          } else if (snap.status === "unchanged") {
            setCustomSubtitleReady(true);
            setSubtitleLoading(false);
          } else if (snap.status === "unsupported") {
            setUnsupportedLocalMkvSubs((prev) =>
              prev.includes(subIdx) ? prev : [...prev, subIdx]
            );
            if (externalSubFailedRef.current) {
              setSubtitleLoading(false);
              if (
                mediaSource.SupportsTranscoding !== false &&
                !failedModes.current.remuxDenied &&
                !hlsBurnInBlocked
              ) {
                setBurnInFallbackSubs((prev) =>
                  prev.includes(subIdx) ? prev : [...prev, subIdx]
                );
              } else {
                setSubtitleNotice(
                  "当前内封字幕编码暂不支持直连解析，建议点击右上角「转至 MPV 播放」"
                );
              }
            }
          }
        })
        .catch(() => {
          inFlight = false;
        });
    };

    pollEmbeddedSubRef.current = pollNow;
    pollNow();
    const timer = setInterval(pollNow, 350);
    return () => {
      cancelled = true;
      if (pollEmbeddedSubRef.current === pollNow) {
        pollEmbeddedSubRef.current = null;
      }
      clearInterval(timer);
    };
  }, [
    account.id,
    item.Id,
    mediaSource,
    subIdx,
    activeEmbeddedSubOrdinal,
    isLocalMkvDirectMode,
    externalSubLoaded,
    shouldBurnInSub,
    hlsBurnInBlocked,
  ]);

  // 主窗口隐藏到系统托盘时自动暂停视频，避免后台无画面继续出声
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let alive = true;
    subscribeMainWindowHidden(() => {
      if (isMpvEngine) {
        if (playingRef.current) {
          void sendEmbeddedMpvCommand({ kind: "setPause", paused: true });
          setPlaying(false);
        }
      } else if (videoRef.current && !videoRef.current.paused) {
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
  }, [isMpvEngine]);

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
          setDanmakuStatus("未自动匹配到弹幕，可在下方弹幕栏搜索或导入 XML");
        }
      } catch {
        if (!cancelled) setDanmakuStatus("弹幕未加载（可在弹幕栏手动搜索或导入本地文件）");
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

  // Attach Web Media Stream (Demo Canvas Stream OR Direct Play OR HLS.js)
  useEffect(() => {
    if (isMpvEngine) return;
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
              if (session.canAutoDirect && !failedModes.current.direct) {
                setHlsBurnInBlocked(true);
                setBurnInFallbackSubs([]);
                if (shouldBurnInSub) {
                  setSubtitleNotice(
                    isGraphicalSub
                      ? "当前账号无转码权限，已自动切回原画直连（图形字幕建议转至 MPV 播放）"
                      : "当前账号无转码权限且服务器未允许提取内封字幕，已切回原画直连"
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
            // 因字幕烧录进入 HLS 但服务端返回不兼容编码（如 10-bit H.264 / HEVC 拒绝重编码）或分片错误时，
            // 自动关闭 HLS 烧录并无缝恢复原画直连，绝不阻塞看片。
            if (
              streamMode === "hls" &&
              shouldBurnInSub &&
              session.canAutoDirect &&
              !failedModes.current.direct
            ) {
              setHlsBurnInBlocked(true);
              setBurnInFallbackSubs([]);
              setPlaybackError(null);
              setSubtitleNotice(
                isGraphicalSub
                  ? "当前服务器不支持图形字幕 HLS 转码烧录，已切回原画直连（可转至 MPV 播放）"
                  : "当前服务器不支持 HLS 字幕转码，已自动切回原画直连播放"
              );
              setStreamMode("direct");
              dispose();
              return;
            }
            if (
              streamMode === "hls" &&
              forceSafeHls &&
              data.details === "manifestIncompatibleCodecsError" &&
              session.canAutoDirect &&
              !failedModes.current.direct &&
              audioIdx === undefined
            ) {
              setHlsBurnInBlocked(true);
              setPlaybackError(null);
              setStreamMode("direct");
              showOsd({ kind: "text", text: "HLS 编码不兼容，已自动切换为原画直连" });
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
    isMpvEngine,
  ]);

  useEffect(() => {
    if (!ready || account.serverType === "demo") return;
    const timer = setInterval(() => {
      const pausedNow = isMpvEngine
        ? !playingRef.current
        : (videoRef.current?.paused ?? true);
      session.report("progress", pausedNow);
    }, 10_000);
    return () => clearInterval(timer);
  }, [ready, playSessionId, account.serverType, isMpvEngine]);

  useEffect(
    () => () => {
      if (hideControlsTimer.current) clearTimeout(hideControlsTimer.current);
      if (osdTimerRef.current) clearTimeout(osdTimerRef.current);
      if (rightKeyHoldTimerRef.current) clearTimeout(rightKeyHoldTimerRef.current);
      if (pointerHoldTimerRef.current) clearTimeout(pointerHoldTimerRef.current);
      if (singleClickTimerRef.current) clearTimeout(singleClickTimerRef.current);
    },
    []
  );

  // Codec watchdog: WebView2 (Chromium) 无 HEVC / AC3 / DTS 解码能力。
  useEffect(() => {
    if (isMpvEngine || !ready || streamMode !== "direct" || account.serverType === "demo") return;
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
  }, [isMpvEngine, ready, streamMode, mediaSource, account.serverType, reload]);

  const effectiveDanmakuRate = tempSpeedBoosting ? TEMP_BOOST_RATE : playbackRate;

  useDanmakuCanvas({
    canvasRef: danmakuCanvasRef,
    videoRef,
    demoTimeRef: currentTimeRef,
    externalClockRef: mpvClockRef,
    useExternalClock: isMpvEngine,
    serverType: account.serverType,
    comments,
    danmakuConfig,
    danmakuOffset,
    playing,
    playbackRate: effectiveDanmakuRate,
  });

  const applyVolume = useCallback(
    (nextVol: number, showHud = true) => {
      const clamped = Math.max(0, Math.min(1, Number(nextVol.toFixed(2))));
      const nextMuted = clamped === 0;
      setMuted(nextMuted);
      setVolume(clamped);
      if (isMpvEngine) {
        void sendEmbeddedMpvCommand({
          kind: "setVolume",
          volume: clamped,
          muted: nextMuted,
        });
      } else if (videoRef.current) {
        videoRef.current.muted = nextMuted;
        videoRef.current.volume = clamped;
      }
      if (showHud) {
        showOsd({
          kind: "volume",
          pct: Math.round(clamped * 100),
          muted: nextMuted,
        });
      }
    },
    [isMpvEngine, setMuted, setVolume, showOsd]
  );

  const adjustVolume = useCallback(
    (delta: number) => {
      const base = muted ? 0 : volume;
      applyVolume(base + delta, true);
    },
    [applyVolume, muted, volume]
  );

  const toggleMute = useCallback(() => {
    const nextMuted = !muted;
    if (!nextMuted && volume === 0) {
      applyVolume(0.5, true);
      return;
    }
    setMuted(nextMuted);
    if (isMpvEngine) {
      void sendEmbeddedMpvCommand({
        kind: "setVolume",
        volume,
        muted: nextMuted,
      });
    } else if (videoRef.current) {
      videoRef.current.muted = nextMuted;
    }
    showOsd({
      kind: "volume",
      pct: nextMuted ? 0 : Math.round(volume * 100),
      muted: nextMuted,
    });
  }, [applyVolume, isMpvEngine, muted, setMuted, showOsd, volume]);

  const togglePlayPause = () => {
    if (isMpvEngine) {
      if (playbackError) {
        setReload((n) => n + 1);
        return;
      }
      if (mpvEofHandledRef.current) {
        mpvEofHandledRef.current = false;
        mpvClockRef.current = { baseSec: 0, perfAt: performance.now() };
        session.setPosition(0);
        setCurrentTime(0);
        void sendEmbeddedMpvCommand({ kind: "seekAbsolute", seconds: 0, fast: false });
        void sendEmbeddedMpvCommand({ kind: "setPause", paused: false });
        setPlaying(true);
        return;
      }
      const nextPaused = playing;
      setPlaying(!nextPaused);
      void sendEmbeddedMpvCommand({ kind: "setPause", paused: nextPaused });
      return;
    }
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

  const seekTo = useCallback(
    (targetSec: number) => {
      const maxDur = duration > 0 ? duration : 999999;
      const clamped = Math.max(0, Math.min(maxDur, targetSec));
      session.setPosition(clamped);
      setCurrentTime(clamped);
      if (isMpvEngine) {
        mpvEofHandledRef.current = false;
        mpvClockRef.current = { baseSec: clamped, perfAt: performance.now() };
        void sendEmbeddedMpvCommand({
          kind: "seekAbsolute",
          seconds: clamped,
          fast: false,
        });
      } else if (videoRef.current) {
        videoRef.current.currentTime = clamped;
      }
    },
    [duration, isMpvEngine, session]
  );

  const seekRelative = useCallback(
    (delta: number) => {
      const v = videoRef.current;
      const base = isMpvEngine || !v ? currentTimeRef.current : v.currentTime;
      const maxDur = duration > 0 ? duration : 999999;
      const next = Math.max(0, Math.min(maxDur, base + delta));
      if (isMpvEngine) {
        mpvEofHandledRef.current = false;
        mpvClockRef.current = { baseSec: next, perfAt: performance.now() };
        void sendEmbeddedMpvCommand({
          kind: "seekAbsolute",
          seconds: next,
          fast: false,
        });
      } else if (v) {
        v.currentTime = next;
      }
      session.setPosition(next);
      setCurrentTime(next);
      const totalStr = duration > 0 ? ` / ${formatPlayerTime(duration)}` : "";
      const deltaStr = delta > 0 ? `+${delta}s` : `${delta}s`;
      showOsd({
        kind: "seek",
        forward: delta > 0,
        text: `${formatPlayerTime(next)}${totalStr} (${deltaStr})`,
      });
    },
    [duration, isMpvEngine, session, showOsd]
  );

  // Bilibili signature 3.0x temporary speed boost (RightArrow hold OR video stage mouse hold)
  const startTempSpeedBoost = useCallback(() => {
    if (tempBoostRef.current || playbackError) return;
    if (isMpvEngine) {
      tempBoostRef.current = true;
      boostPausedBeforeRef.current = !playingRef.current;
      setTempSpeedBoosting(true);
      void sendEmbeddedMpvCommand({ kind: "setSpeed", rate: TEMP_BOOST_RATE });
      if (!playingRef.current) {
        void sendEmbeddedMpvCommand({ kind: "setPause", paused: false });
        setPlaying(true);
      }
      return;
    }
    const v = videoRef.current;
    if (!v) return;
    tempBoostRef.current = true;
    boostPausedBeforeRef.current = v.paused;
    setTempSpeedBoosting(true);
    v.playbackRate = TEMP_BOOST_RATE;
    if (v.paused && streamRef.current) {
      streamRef.current.play();
    }
  }, [isMpvEngine, playbackError]);

  const stopTempSpeedBoost = useCallback(() => {
    if (!tempBoostRef.current) return;
    tempBoostRef.current = false;
    setTempSpeedBoosting(false);
    if (isMpvEngine) {
      void sendEmbeddedMpvCommand({ kind: "setSpeed", rate: playbackRate });
      if (boostPausedBeforeRef.current) {
        void sendEmbeddedMpvCommand({ kind: "setPause", paused: true });
        setPlaying(false);
      }
      boostPausedBeforeRef.current = false;
      return;
    }
    const v = videoRef.current;
    if (v) {
      v.playbackRate = playbackRate;
      if (boostPausedBeforeRef.current && !v.paused) {
        v.pause();
        setPlaying(false);
      }
    }
    boostPausedBeforeRef.current = false;
  }, [isMpvEngine, playbackRate]);

  const currentEpIdx = siblingEpisodes.findIndex((e) => e.Id === item.Id);
  const prevEpisode =
    currentEpIdx > 0 ? siblingEpisodes[currentEpIdx - 1] : null;
  const nextEpisode =
    currentEpIdx >= 0 && currentEpIdx + 1 < siblingEpisodes.length
      ? siblingEpisodes[currentEpIdx + 1]
      : null;

  const switchToEpisode = useCallback(
    (ep: MediaItem) => {
      onSwitchItem(ep, {
        subtitleStreamIndex: userDisabledSubRef.current ? null : undefined,
      });
    },
    [onSwitchItem]
  );

  const nextEpisodeRef = useRef(nextEpisode);
  nextEpisodeRef.current = nextEpisode;
  const switchToEpisodeRef = useRef(switchToEpisode);
  switchToEpisodeRef.current = switchToEpisode;

  // Attach Embedded Win32 MPV Hardware Renderer & Named-Pipe Property Stream
  useEffect(() => {
    if (!isMpvEngine || !ready || account.serverType === "demo") {
      setMpvHostMounted(false);
      return;
    }

    let cancelled = false;
    const sessionToken = crypto.randomUUID();
    mpvStartedRef.current = false;
    mpvEofHandledRef.current = false;
    const resumeSec = session.position.current;
    mpvClockRef.current = { baseSec: resumeSec, perfAt: performance.now() };

    setBuffering(true);
    setPlaying(false);
    setPlaybackError(null);

    const urls = buildVideoStreamUrls({
      account,
      proxyPort,
      item,
      mediaSource,
      playSessionId,
    });

    const embeddedAudio = [...audioStreams]
      .filter((s) => !s.IsExternal)
      .sort((a, b) => a.Index - b.Index);
    const targetAudioIdx = displayedAudioIdx;
    const audioPos =
      targetAudioIdx !== undefined
        ? embeddedAudio.findIndex((s) => s.Index === targetAudioIdx)
        : -1;
    const mpvAudioId = audioPos >= 0 ? audioPos + 1 : undefined;

    let mpvSubtitleId: number | undefined;
    let externalSubtitleUrl: string | undefined;
    const disableSubtitles = subIdx === undefined;
    if (!disableSubtitles && activeSubStream && mediaSource) {
      if (activeSubStream.IsExternal) {
        externalSubtitleUrl =
          buildSubtitleVttUrl(
            account,
            proxyPort,
            item.Id,
            mediaSource.Id,
            activeSubStream.Index,
            true
          ) || undefined;
      } else if (activeEmbeddedSubOrdinal >= 0) {
        mpvSubtitleId = activeEmbeddedSubOrdinal + 1;
      }
    }

    let unlistenFn: (() => void) | null = null;

    void (async () => {
      try {
        const unlisten = await subscribeEmbeddedMpvEvents((ev) => {
          if (cancelled || ev.sessionToken !== sessionToken) return;
          if (ev.error) {
            if (!mpvStartedRef.current) {
              setMpvHostMounted(false);
              setEngine("web");
              showOsd({
                kind: "text",
                text: "MPV 内嵌引擎启动异常，已自动切换 Web 内核",
              });
              return;
            }
            failPlayback(ev.error);
            return;
          }

          mpvClockRef.current = {
            baseSec: ev.positionSec,
            perfAt: performance.now(),
          };
          setCurrentTime(ev.positionSec);
          setBufferedEnd(ev.bufferedSec);
          if (ev.durationSec > 0 && Number.isFinite(ev.durationSec)) {
            setDuration(ev.durationSec);
          }
          setBuffering(ev.buffering);
          setPlaying(!ev.paused);

          if (!ev.paused && (ev.videoReady || ev.positionSec > 0)) {
            mpvStartedRef.current = true;
            session.onPlaying(ev.positionSec, "DirectPlay");
          }
          if (mpvStartedRef.current) {
            session.onTimeUpdate(ev.positionSec);
          }

          if (ev.eofReached && !mpvEofHandledRef.current) {
            mpvEofHandledRef.current = true;
            const endedPos = ev.positionSec || ev.durationSec || duration;
            session.stop(endedPos);
            if (playerConfig.autoPlayNext && nextEpisodeRef.current) {
              switchToEpisodeRef.current(nextEpisodeRef.current);
            } else {
              setPlaying(false);
            }
          }
        });

        if (cancelled) {
          unlisten();
          return;
        }
        unlistenFn = unlisten;

        await startEmbeddedMpv(account.id, {
          sessionToken,
          itemId: item.Id,
          title: item.SeriesName ? `${item.SeriesName} - ${item.Name}` : item.Name,
          streamUrl: urls.externalDirectUrl,
          mediaSourceId: mediaSource?.Id,
          playSessionId,
          startSeconds: resumeSec,
          mpvAudioId,
          mpvSubtitleId,
          externalSubtitleUrl,
          disableSubtitles,
          volume,
          muted,
          speed: tempBoostRef.current ? TEMP_BOOST_RATE : playbackRate,
          subScale: subtitleScale,
          subDelay: subtitleOffset,
        });
        if (!cancelled) {
          setMpvHostMounted(true);
        }
      } catch (err: unknown) {
        if (cancelled) return;
        setMpvHostMounted(false);
        setEngine("web");
        showOsd({
          kind: "text",
          text: `MPV 启动失败，已回退 Web 内核`,
        });
        console.warn("Embedded MPV start failed:", err);
      }
    })();

    return () => {
      cancelled = true;
      setMpvHostMounted(false);
      unlistenFn?.();
      void stopEmbeddedMpv(sessionToken);
    };
    // 音轨、字幕、倍速与音量在 MPV 会话内全部走实时 JSON IPC，不重启进程
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMpvEngine, ready, playSessionId, mediaSource?.Id, proxyPort, reload]);

  // 内嵌 MPV 模式下实时同步字幕字号缩放与时间轴偏移到原生 libass
  useEffect(() => {
    if (!isMpvEngine || !mpvHostMounted) return;
    void sendEmbeddedMpvCommand({
      kind: "setSubtitleStyle",
      scale: subtitleScale,
      delaySec: subtitleOffset,
    });
  }, [isMpvEngine, mpvHostMounted, subtitleScale, subtitleOffset]);

  const handleSelectSubtitleStream = useCallback(
    (index: number | undefined, stream?: MediaStream) => {
      userDisabledSubRef.current = index === undefined;
      setSubIdx(index);
      if (isMpvEngine) {
        if (index === undefined) {
          void sendEmbeddedMpvCommand({
            kind: "setSubtitleTrack",
            mpvSubtitleId: null,
            externalUrl: null,
          });
        } else {
          const targetStream = stream ?? subStreams.find((s) => s.Index === index);
          if (targetStream?.IsExternal && mediaSource) {
            const extUrl = buildSubtitleVttUrl(
              account,
              proxyPort,
              item.Id,
              mediaSource.Id,
              index,
              true
            );
            void sendEmbeddedMpvCommand({
              kind: "setSubtitleTrack",
              mpvSubtitleId: null,
              externalUrl: extUrl,
            });
          } else {
            const ord = embeddedSubStreams.findIndex((s) => s.Index === index);
            if (ord >= 0) {
              void sendEmbeddedMpvCommand({
                kind: "setSubtitleTrack",
                mpvSubtitleId: ord + 1,
                externalUrl: null,
              });
            }
          }
        }
        return;
      }
      if (
        index !== undefined &&
        stream &&
        isGraphicalSubtitleCodec(stream.Codec) &&
        account.serverType !== "demo"
      ) {
        setHlsBurnInBlocked(false);
        setStreamMode("hls");
      }
    },
    [
      account,
      embeddedSubStreams,
      isMpvEngine,
      item.Id,
      mediaSource,
      proxyPort,
      setSubIdx,
      setStreamMode,
      subStreams,
    ]
  );

  const handleSelectStreamMode = useCallback(
    (nextMode: "direct" | "hls") => {
      setPlaybackError(null);
      setHlsBurnInBlocked(nextMode === "direct");
      setStreamMode(nextMode);
    },
    [setStreamMode]
  );

  const handleSelectEngine = useCallback(
    (nextEngine: "mpv" | "web", webMode?: "direct" | "hls") => {
      const resumeAt = currentTimeRef.current;
      session.setPosition(resumeAt);
      setPlaybackError(null);
      if (nextEngine === "mpv" && canEmbedMpv) {
        if (engine !== "mpv") {
          setEngine("mpv");
          showOsd({ kind: "text", text: "已切换至 MPV 内嵌原画硬解" });
        }
      } else {
        const targetWebMode = webMode ?? streamMode;
        setHlsBurnInBlocked(targetWebMode === "direct");
        setStreamMode(targetWebMode);
        if (engine !== "web") {
          setEngine("web");
          showOsd({
            kind: "text",
            text:
              targetWebMode === "direct"
                ? "已切换至 Web 原画直连"
                : "已切换至 Web HLS 转码",
          });
        }
      }
    },
    [canEmbedMpv, engine, session, setEngine, setStreamMode, showOsd, streamMode]
  );

  const cycleSubtitleTrack = useCallback(() => {
    if (subStreams.length === 0) {
      showOsd({ kind: "text", text: "当前媒体没有可选字幕轨" });
      return;
    }
    if (subIdx === undefined) {
      const first = subStreams[0];
      handleSelectSubtitleStream(first.Index, first);
      showOsd({
        kind: "text",
        text: `字幕：${first.DisplayTitle || first.Language || `轨道 #${first.Index}`}`,
      });
      return;
    }
    const pos = subStreams.findIndex((s) => s.Index === subIdx);
    if (pos >= 0 && pos + 1 < subStreams.length) {
      const next = subStreams[pos + 1];
      handleSelectSubtitleStream(next.Index, next);
      showOsd({
        kind: "text",
        text: `字幕：${next.DisplayTitle || next.Language || `轨道 #${next.Index}`}`,
      });
    } else {
      handleSelectSubtitleStream(undefined);
      showOsd({ kind: "text", text: "已关闭字幕" });
    }
  }, [handleSelectSubtitleStream, showOsd, subIdx, subStreams]);

  const keyDownHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});
  const keyUpHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});

  keyDownHandlerRef.current = (e: KeyboardEvent) => {
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
      return;
    }
    if (e.key === " ") {
      e.preventDefault();
      if (!e.repeat) togglePlayPause();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      if (e.repeat || rightKeyDownRef.current) return;
      rightKeyDownRef.current = true;
      if (rightKeyHoldTimerRef.current) clearTimeout(rightKeyHoldTimerRef.current);
      rightKeyHoldTimerRef.current = setTimeout(() => {
        rightKeyHoldTimerRef.current = null;
        startTempSpeedBoost();
      }, 230);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      seekRelative(-5);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      adjustVolume(0.05);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      adjustVolume(-0.05);
    } else if (e.key.toLowerCase() === "m") {
      if (!e.repeat) toggleMute();
    } else if (e.key.toLowerCase() === "f") {
      if (!e.repeat) void toggleFullscreen();
    } else if (e.key.toLowerCase() === "d") {
      if (!e.repeat) {
        const nextEnabled = !danmakuConfig.enabled;
        onUpdateDanmakuConfig({
          ...danmakuConfig,
          enabled: nextEnabled,
        });
        showOsd({ kind: "text", text: nextEnabled ? "弹幕已开启" : "弹幕已关闭" });
      }
    } else if (e.key.toLowerCase() === "c") {
      if (!e.repeat) cycleSubtitleTrack();
    } else if (e.key === "]" && nextEpisode) {
      if (!e.repeat) switchToEpisode(nextEpisode);
    } else if (e.key === "[" && prevEpisode) {
      if (!e.repeat) switchToEpisode(prevEpisode);
    } else if (e.key === "Escape") {
      if (activePopover !== "none") {
        setActivePopover("none");
      } else if (isFullscreen) {
        void toggleFullscreen();
      } else {
        onClose();
      }
    }
  };

  keyUpHandlerRef.current = (e: KeyboardEvent) => {
    if (e.key === "ArrowRight" && rightKeyDownRef.current) {
      rightKeyDownRef.current = false;
      if (rightKeyHoldTimerRef.current) {
        clearTimeout(rightKeyHoldTimerRef.current);
        rightKeyHoldTimerRef.current = null;
        seekRelative(5);
      } else {
        stopTempSpeedBoost();
      }
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => keyDownHandlerRef.current(e);
    const onKeyUp = (e: KeyboardEvent) => keyUpHandlerRef.current(e);
    const onWindowBlur = () => {
      rightKeyDownRef.current = false;
      if (rightKeyHoldTimerRef.current) {
        clearTimeout(rightKeyHoldTimerRef.current);
        rightKeyHoldTimerRef.current = null;
      }
      stopTempSpeedBoost();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, [stopTempSpeedBoost]);

  const scheduleHideControls = useCallback(() => {
    if (hideControlsTimer.current) clearTimeout(hideControlsTimer.current);
    hideControlsTimer.current = setTimeout(() => {
      if (playing && !chromeHoveredRef.current && activePopover === "none") {
        setControlsVisible(false);
      }
    }, 2800);
  }, [activePopover, playing]);

  const bumpControls = useCallback(() => {
    setControlsVisible(true);
    scheduleHideControls();
  }, [scheduleHideControls]);

  useEffect(() => {
    if (!playing || activePopover !== "none") {
      setControlsVisible(true);
      if (hideControlsTimer.current) clearTimeout(hideControlsTimer.current);
    } else {
      scheduleHideControls();
    }
  }, [playing, activePopover, scheduleHideControls]);

  const handleChromeHoverChange = useCallback(
    (hovering: boolean) => {
      chromeHoveredRef.current = hovering;
      if (hovering) {
        setControlsVisible(true);
        if (hideControlsTimer.current) clearTimeout(hideControlsTimer.current);
      } else {
        scheduleHideControls();
      }
    },
    [scheduleHideControls]
  );

  // Stage pointer long-press (3.0x speed boost) & single/double click Bilibili logic
  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    pointerBoostTriggeredRef.current = false;
    if (pointerHoldTimerRef.current) clearTimeout(pointerHoldTimerRef.current);
    if (playing && !playbackError) {
      pointerHoldTimerRef.current = setTimeout(() => {
        pointerHoldTimerRef.current = null;
        pointerBoostTriggeredRef.current = true;
        startTempSpeedBoost();
      }, 320);
    }
  };

  const endStagePointerHold = () => {
    if (pointerHoldTimerRef.current) {
      clearTimeout(pointerHoldTimerRef.current);
      pointerHoldTimerRef.current = null;
    }
    if (pointerBoostTriggeredRef.current) {
      stopTempSpeedBoost();
    }
  };

  const handleStageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (pointerBoostTriggeredRef.current) {
      pointerBoostTriggeredRef.current = false;
      return;
    }
    if (activePopover !== "none") {
      setActivePopover("none");
      return;
    }
    // Programmatic .click() (e.detail === 0) or paused state triggers immediately;
    // real mouse single-click while playing waits briefly so double-click fullscreen never stutters audio.
    if (e.detail === 0 || !playing) {
      togglePlayPause();
      return;
    }
    if (e.detail === 1) {
      if (singleClickTimerRef.current) clearTimeout(singleClickTimerRef.current);
      singleClickTimerRef.current = setTimeout(() => {
        singleClickTimerRef.current = null;
        togglePlayPause();
      }, 190);
    }
  };

  const handleStageDoubleClick = () => {
    if (singleClickTimerRef.current) {
      clearTimeout(singleClickTimerRef.current);
      singleClickTimerRef.current = null;
    }
    void toggleFullscreen();
  };

  const syncBufferedRange = (v: HTMLVideoElement) => {
    try {
      const buf = v.buffered;
      if (!buf || buf.length === 0) return;
      const t = v.currentTime;
      for (let i = 0; i < buf.length; i++) {
        if (buf.start(i) <= t + 0.5 && buf.end(i) >= t) {
          setBufferedEnd(buf.end(i));
          return;
        }
      }
      setBufferedEnd(buf.end(buf.length - 1));
    } catch {
      // Ignore synthetic test elements without full TimeRanges support.
    }
  };

  const handOffToMpv = () => {
    const seconds = isMpvEngine
      ? currentTimeRef.current
      : streamRef.current?.started && videoRef.current
        ? videoRef.current.currentTime
        : session.position.current;
    if (canEmbedMpv && !isMpvEngine) {
      handleSelectEngine("mpv");
      return;
    }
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
        setDanmakuStatus(
          `搜索失败: ${error instanceof Error ? error.message : String(error)}`
        );
      } finally {
        setSearchingDanmaku(false);
      }
    },
    [manualSearchText]
  );

  const handleSelectDanmakuMatch = useCallback(
    async (m: DanmakuEpisodeMatch) => {
      try {
        const list = await fetchDanmakuComments(m.episodeId);
        setComments(list);
        const msg = `已加载《${m.animeTitle} · ${m.episodeTitle}》(${list.length} 条)`;
        setDanmakuStatus(msg);
        showOsd({ kind: "text", text: `已装填 ${list.length} 条弹幕` });
      } catch (error) {
        setDanmakuStatus(
          `弹幕加载失败：${error instanceof Error ? error.message : String(error)}`
        );
      }
    },
    [showOsd]
  );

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
        showOsd({ kind: "text", text: `已导入本地弹幕 (${list.length} 条)` });
      }
    } else {
      fallbackFileInputRef.current?.click();
    }
  }, [showOsd]);

  const handleAdjustDanmakuOffset = useCallback((step: number) => {
    setDanmakuOffset((o) => Number((o + step).toFixed(1)));
  }, []);

  const handleResetDanmakuOffset = useCallback(() => {
    setDanmakuOffset(0);
  }, []);

  const handleSelectPlaybackRate = useCallback(
    (r: number) => {
      setPlaybackRate(r);
      if (isMpvEngine) {
        if (!tempBoostRef.current) {
          void sendEmbeddedMpvCommand({ kind: "setSpeed", rate: r });
        }
      } else if (videoRef.current && !tempBoostRef.current) {
        videoRef.current.playbackRate = r;
      }
      showOsd({ kind: "text", text: `播放倍速 ${r}x` });
    },
    [isMpvEngine, setPlaybackRate, showOsd]
  );

  const handleSelectAudioStream = useCallback(
    (index: number) => {
      setAudioIdx(index);
      if (isMpvEngine) {
        const embeddedAudio = [...audioStreams]
          .filter((s) => !s.IsExternal)
          .sort((a, b) => a.Index - b.Index);
        const ord = embeddedAudio.findIndex((s) => s.Index === index);
        if (ord >= 0) {
          void sendEmbeddedMpvCommand({
            kind: "setAudioTrack",
            mpvAudioId: ord + 1,
          });
        }
        const chosen = audioStreams.find((s) => s.Index === index);
        showOsd({
          kind: "text",
          text: `音轨：${chosen?.DisplayTitle || chosen?.Language || `#${index}`}`,
        });
        return;
      }
      if (account.serverType !== "demo") setStreamMode("hls");
    },
    [account.serverType, audioStreams, isMpvEngine, setAudioIdx, setStreamMode, showOsd]
  );

  const handleTogglePiP = useCallback(async () => {
    if (isMpvEngine) return;
    const v = videoRef.current;
    if (!v || typeof document === "undefined") return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (typeof v.requestPictureInPicture === "function") {
        await v.requestPictureInPicture();
      }
    } catch {
      // Ignore if PiP is unsupported by current stream/runtime.
    }
  }, [isMpvEngine]);

  const canPiP =
    !isMpvEngine &&
    typeof document !== "undefined" &&
    Boolean(document.pictureInPictureEnabled);

  const activeVttUrl =
    !isMpvEngine &&
    subIdx !== undefined &&
    mediaSource &&
    !shouldBurnInSub &&
    !(isLocalMkvDirectMode && externalSubFailedRef.current)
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

  const showChrome = controlsVisible || activePopover !== "none" || !playing;
  const transparentForMpv = isMpvEngine && mpvHostMounted;

  return (
    <div
      onMouseMove={bumpControls}
      onWheel={(e) => {
        if (activePopover === "none" && e.deltaY !== 0) {
          adjustVolume(e.deltaY < 0 ? 0.05 : -0.05);
          bumpControls();
        }
      }}
      className={`fixed inset-0 z-50 flex flex-col select-none overflow-hidden ${
        transparentForMpv ? "bg-transparent" : "bg-black"
      } ${!showChrome && playing ? "cursor-none" : ""}`}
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

      {/* Video, Danmaku & Subtitle Stage */}
      <div
        onPointerDown={handleStagePointerDown}
        onPointerUp={endStagePointerHold}
        onPointerCancel={endStagePointerHold}
        onPointerLeave={endStagePointerHold}
        onClick={handleStageClick}
        onDoubleClick={handleStageDoubleClick}
        style={
          transparentForMpv
            ? { backgroundColor: "rgba(0, 0, 0, 0.004)" }
            : undefined
        }
        className={`relative flex-1 w-full h-full flex items-center justify-center ${
          transparentForMpv ? "" : "bg-black"
        }`}
      >
        <video
          ref={videoRef}
          className={isMpvEngine ? "hidden" : "w-full h-full object-contain"}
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
            pollEmbeddedSubRef.current?.();
          }}
          onPause={() => {
            if (hasStream()) setPlaying(false);
          }}
          onCanPlay={() => {
            if (hasStream()) {
              setBuffering(false);
              pollEmbeddedSubRef.current?.();
            }
          }}
          onProgress={(e) => {
            if (hasStream()) {
              syncBufferedRange(e.currentTarget);
              const now = performance.now();
              if (now - lastProgressPollAtRef.current >= 200) {
                lastProgressPollAtRef.current = now;
                pollEmbeddedSubRef.current?.();
              }
            }
          }}
          onTimeUpdate={(e) => {
            if (!streamRef.current?.started) return;
            const t = e.currentTarget.currentTime;
            session.onTimeUpdate(t);
            setCurrentTime(t);
            syncBufferedRange(e.currentTarget);
          }}
          onLoadedMetadata={(e) => {
            if (!hasStream()) return;
            e.currentTarget.playbackRate = tempBoostRef.current
              ? TEMP_BOOST_RATE
              : playbackRate;
            e.currentTarget.volume = volume;
            e.currentTarget.muted = muted;
            if (e.currentTarget.duration && isFinite(e.currentTarget.duration)) {
              setDuration(e.currentTarget.duration);
            }
            syncBufferedRange(e.currentTarget);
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
              shouldBurnInSub &&
              account.serverType !== "demo" &&
              session.canAutoDirect &&
              !failedModes.current.direct
            ) {
              setHlsBurnInBlocked(true);
              setBurnInFallbackSubs([]);
              setPlaybackError(null);
              setSubtitleNotice("当前服务器不支持 HLS 字幕转码，已自动切回原画直连播放");
              setStreamMode("direct");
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
            pollEmbeddedSubRef.current?.();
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

        {/* Built-in ASS / SRT / WebVTT Subtitle Overlay (MPV 内嵌引擎下由底层原生 libass 渲染) */}
        {!isMpvEngine && subIdx !== undefined && !shouldBurnInSub && (
          <SubtitleOverlay
            videoRef={videoRef}
            currentTime={currentTime}
            playing={playing}
            controlsVisible={showChrome}
            cues={subtitleCues}
            loading={subtitleLoading}
            notice={subtitleNotice}
            fontScale={subtitleScale}
            offsetSec={subtitleOffset}
          />
        )}

        {/* Bilibili Top-Center 3.0x Temporary Speed-Boost Pill */}
        {tempSpeedBoosting && (
          <div
            data-testid="bili-speed-boost"
            className="absolute top-14 left-1/2 -translate-x-1/2 z-30 px-4 py-1.5 rounded-full bg-black/75 backdrop-blur-md border border-white/12 flex items-center gap-2 text-xs font-semibold text-white shadow-xl pointer-events-none animate-fade-in"
          >
            <FastForward className="w-3.5 h-3.5 text-[#00AEEC] fill-[#00AEEC] animate-pulse" />
            <span>倍速播放中</span>
            <span className="text-[#00AEEC] font-bold">3.0x</span>
          </div>
        )}

        {/* Bilibili Center Action HUD (Volume / Seek / Toggle Feedback) */}
        {osd && !tempSpeedBoosting && (
          <div
            data-testid="bili-osd"
            className="absolute inset-0 z-30 flex items-center justify-center pointer-events-none"
          >
            {osd.kind === "volume" ? (
              <div className="w-36 px-4 py-3 rounded-xl bg-black/75 backdrop-blur-md border border-white/10 flex flex-col items-center gap-2 text-white shadow-2xl">
                <div className="flex items-center gap-2">
                  {osd.muted || osd.pct === 0 ? (
                    <VolumeX className="w-5 h-5 text-white/80" />
                  ) : osd.pct < 50 ? (
                    <Volume1 className="w-5 h-5 text-[#00AEEC]" />
                  ) : (
                    <Volume2 className="w-5 h-5 text-[#00AEEC]" />
                  )}
                  <span className="text-sm font-mono font-bold tabular-nums">
                    {osd.muted ? "已静音" : `${osd.pct}%`}
                  </span>
                </div>
                <div className="w-full h-1 rounded-full bg-white/20 overflow-hidden">
                  <div
                    style={{ width: `${osd.muted ? 0 : osd.pct}%` }}
                    className="h-full bg-[#00AEEC] transition-[width] duration-100"
                  />
                </div>
              </div>
            ) : (
              <div className="px-4 py-2 rounded-xl bg-black/75 backdrop-blur-md border border-white/10 flex items-center gap-2 text-xs font-semibold text-white shadow-2xl">
                {osd.kind === "seek" &&
                  (osd.forward ? (
                    <FastForward className="w-3.5 h-3.5 text-[#00AEEC] fill-[#00AEEC]" />
                  ) : (
                    <Rewind className="w-3.5 h-3.5 text-[#00AEEC] fill-[#00AEEC]" />
                  ))}
                <span className="font-mono">{osd.text}</span>
              </div>
            )}
          </div>
        )}

        {/* Bilibili Bottom-Right Non-Intrusive Pause Watermark Badge */}
        {!playing && !buffering && !playbackError && (
          <button
            type="button"
            aria-label="继续播放"
            onClick={(e) => {
              e.stopPropagation();
              togglePlayPause();
            }}
            className="absolute right-7 bottom-20 z-[25] w-14 h-14 rounded-2xl bg-black/60 hover:bg-black/75 backdrop-blur-md border border-white/15 flex items-center justify-center text-white/95 hover:text-[#00AEEC] hover:scale-105 active:scale-95 shadow-2xl transition"
          >
            <Play className="w-7 h-7 fill-current ml-0.5" />
          </button>
        )}

        {/* Buffering Spinner */}
        {buffering && !playbackError && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-[25]">
            <div className="px-4 py-2.5 rounded-xl bg-black/72 backdrop-blur-md border border-white/10 flex items-center gap-2.5 text-xs font-medium text-white/90 shadow-xl">
              <Loader2 className="w-4 h-4 animate-spin text-[#00AEEC]" />
              <span>
                正在缓冲媒体流 (
                {isMpvEngine
                  ? "MPV 内嵌原画硬解"
                  : streamMode === "direct"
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

        {/* Fatal Playback Error Panel */}
        {playbackError && (
          <div
            role="alert"
            className="absolute inset-0 flex items-center justify-center px-6 text-center pointer-events-none z-[35]"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="pointer-events-auto flex flex-col items-center gap-3 max-w-lg rounded-2xl bg-[#18191c]/92 backdrop-blur-xl border border-white/12 px-6 py-5 text-slate-100 shadow-2xl"
            >
              <div className="text-sm font-medium">{playbackError}</div>
              <div className="text-xs text-slate-400">
                可尝试切换播放模式：当前为 {streamMode === "direct" ? "原画直连" : "HLS 转码"}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    handleSelectStreamMode(streamMode === "direct" ? "hls" : "direct")
                  }
                  className="px-3.5 py-2 rounded-xl bg-[#00AEEC] hover:bg-[#00b8f8] text-white text-xs font-semibold transition"
                >
                  换一种播放模式重试
                </button>
                <button
                  type="button"
                  onClick={() => setReload((n) => n + 1)}
                  className="px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-medium transition"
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

      {/* Bilibili Top Immersive Header Bar */}
      <div
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onMouseEnter={() => handleChromeHoverChange(true)}
        onMouseLeave={() => handleChromeHoverChange(false)}
        className={`absolute top-0 inset-x-0 z-30 px-4 pt-3 pb-7 bg-gradient-to-b from-black/85 via-black/40 to-transparent flex items-center justify-between gap-4 transition-opacity duration-200 ${
          showChrome ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭播放器"
            title="退出播放 (Esc)"
            className="w-9 h-9 rounded-full hover:bg-white/15 text-white flex items-center justify-center shrink-0 transition"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
          <div className="min-w-0">
            <div className="text-[15px] font-semibold text-white truncate">
              {item.SeriesName
                ? `${item.SeriesName} · EP${item.IndexNumber ?? ""} ${item.Name}`
                : item.Name}
            </div>
            <div className="text-[11px] text-white/70 flex items-center gap-2 mt-0.5 truncate">
              <span className="px-1.5 py-0.5 rounded bg-[#00AEEC]/25 text-[#66d7ff] font-medium shrink-0">
                {isMpvEngine
                  ? "MPV 内嵌原画硬解"
                  : streamMode === "direct"
                    ? "原画直连"
                    : shouldBurnInSub
                      ? "HLS 字幕烧录"
                      : forceSafeHls
                        ? "HLS 兼容转码"
                        : "HLS 实时转码"}
              </span>
              {danmakuStatus && <span className="truncate">{danmakuStatus}</span>}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isMpvEngine ? (
            <button
              type="button"
              onClick={() => handleSelectEngine("web", "direct")}
              className="px-3 py-1.5 rounded-full bg-white/12 hover:bg-white/20 border border-white/15 text-xs text-white font-medium flex items-center gap-1.5 transition"
              title="切换回内置 Web 播放内核并保留当前播放进度"
            >
              <Tv className="w-3.5 h-3.5 text-[#00AEEC]" /> 切换 Web 内核
            </button>
          ) : (
            <button
              type="button"
              onClick={handOffToMpv}
              className="px-3 py-1.5 rounded-full bg-white/12 hover:bg-white/20 border border-white/15 text-xs text-white font-medium flex items-center gap-1.5 transition"
              title={
                canEmbedMpv
                  ? "在当前窗口原地切换至 MPV 内嵌原画硬解引擎（保留同屏弹幕与 B 站控制栏）"
                  : "交接至本地 MPV 引擎并保留当前播放进度"
              }
            >
              <Tv className="w-3.5 h-3.5 text-[#00AEEC]" />{" "}
              {canEmbedMpv ? "切换 MPV 内嵌硬解" : "转至 MPV 播放"}
            </button>
          )}
        </div>
      </div>

      {/* Bilibili Bottom Scrubber & Popover Control Bar */}
      <BiliControlBar
        visible={showChrome}
        playing={playing}
        currentTime={currentTime}
        duration={duration}
        bufferedEnd={bufferedEnd}
        volume={volume}
        muted={muted}
        playbackRate={playbackRate}
        tempSpeedBoosting={tempSpeedBoosting}
        isFullscreen={isFullscreen}
        engine={engine}
        mpvAvailable={canEmbedMpv}
        onSelectEngine={handleSelectEngine}
        streamMode={streamMode}
        shouldBurnInSub={shouldBurnInSub}
        forceSafeHls={forceSafeHls}
        itemId={item.Id}
        nextEpisode={nextEpisode}
        siblingEpisodes={siblingEpisodes}
        danmakuCount={comments.length}
        danmakuStatus={danmakuStatus}
        danmakuConfig={danmakuConfig}
        danmakuOffset={danmakuOffset}
        manualSearchText={manualSearchText}
        searchingDanmaku={searchingDanmaku}
        episodeMatches={episodeMatches}
        audioStreams={audioStreams}
        displayedAudioIdx={displayedAudioIdx}
        subStreams={subStreams}
        subIdx={subIdx}
        subtitleScale={subtitleScale}
        subtitleOffset={subtitleOffset}
        activePopover={activePopover}
        onActivePopoverChange={setActivePopover}
        onChromeHoverChange={handleChromeHoverChange}
        onTogglePlay={togglePlayPause}
        onSeekTo={seekTo}
        onPlayNextEpisode={() => {
          if (nextEpisode) switchToEpisode(nextEpisode);
        }}
        onSelectEpisode={switchToEpisode}
        onToggleMute={toggleMute}
        onVolumeChange={(v) => applyVolume(v, false)}
        onSelectPlaybackRate={handleSelectPlaybackRate}
        onSelectStreamMode={handleSelectStreamMode}
        onReloadStream={() => setReload((n) => n + 1)}
        onSelectAudioStream={handleSelectAudioStream}
        onSelectSubtitleStream={handleSelectSubtitleStream}
        onSubtitleScaleChange={setSubtitleScale}
        onSubtitleOffsetChange={setSubtitleOffset}
        onUpdateDanmakuConfig={onUpdateDanmakuConfig}
        onAdjustDanmakuOffset={handleAdjustDanmakuOffset}
        onResetDanmakuOffset={handleResetDanmakuOffset}
        onManualSearchTextChange={setManualSearchText}
        onManualDanmakuSearch={handleManualDanmakuSearch}
        onSelectDanmakuMatch={handleSelectDanmakuMatch}
        onImportLocalDanmaku={handleImportLocalDanmaku}
        onTogglePiP={handleTogglePiP}
        canPiP={canPiP}
        onToggleFullscreen={toggleFullscreen}
      />
    </div>
  );
};
