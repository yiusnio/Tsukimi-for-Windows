import React, { useEffect, useRef, useState } from "react";
import type Hls from "hls.js";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import {
  ArrowLeft,
  Captions,
  FastForward,
  FileUp,
  Languages,
  ListVideo,
  Loader2,
  Maximize,
  MessageSquare,
  MessageSquareOff,
  Minimize,
  Pause,
  Play,
  Search,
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
  MediaSource,
  PlayerConfig,
  ServerAccount,
} from "../types/media";
import {
  buildSubtitleVttUrl,
  buildVideoStreamUrls,
  getEpisodes,
  getPlaybackInfo,
  reportPlaybackProgress,
} from "../services/jellyfinApi";
import {
  fetchDanmakuComments,
  isTauriEnv,
  loadLocalDanmakuFile,
  searchDanmakuEpisodes,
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
  initialSubtitleIndex?: number;
  /** 交接（如从 MPV 回退内置播放器）时指定的续播秒数，优先于条目历史进度 */
  initialPositionSec?: number;
  onUpdateDanmakuConfig: (next: DanmakuConfig) => void;
  onSwitchItem: (nextItem: MediaItem) => void;
  onHandOffToMpv: (item: MediaItem, resumeSec: number) => void;
  onClose: () => void;
}

interface ActiveBullet {
  id: number;
  text: string;
  colorHex: string;
  mode: number; // 1 scroll, 4 bottom, 5 top
  track: number;
  x: number;
  width: number;
  bornAt: number;
  duration: number;
}

function intColorToHex(color: number, blockColor: boolean): string {
  if (blockColor || !color) return "#ffffff";
  return `#${(color & 0xffffff).toString(16).padStart(6, "0")}`;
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

export const VideoPlayerOverlay: React.FC<VideoPlayerOverlayProps> = ({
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
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const danmakuCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const fallbackFileInputRef = useRef<HTMLInputElement | null>(null);

  const [mediaSource, setMediaSource] = useState<MediaSource | undefined>(
    item.MediaSources?.find((s) => s.Id === initialMediaSourceId) || item.MediaSources?.[0]
  );
  const [playSessionId, setPlaySessionId] = useState<string>(`tsukimi-${Date.now()}`);
  const [streamMode, setStreamMode] = useState<"direct" | "hls">(
    playerConfig.preferDirectPlay ? "direct" : "hls"
  );
  const [audioIdx, setAudioIdx] = useState<number | undefined>(initialAudioIndex);
  const [subIdx, setSubIdx] = useState<number | undefined>(initialSubtitleIndex);

  const [playing, setPlaying] = useState(true);
  const [buffering, setBuffering] = useState(true);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(
    (item.UserData?.PlaybackPositionTicks || 0) / 10_000_000
  );
  const [duration, setDuration] = useState(
    item.RunTimeTicks ? item.RunTimeTicks / 10_000_000 : 0
  );
  const [volume, setVolume] = useState(0.9);
  const [muted, setMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1.0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const hideControlsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentTimeRef = useRef(currentTime);
  const progressSnapshotRef = useRef({
    account, itemId: item.Id, mediaSourceId: mediaSource?.Id, playSessionId,
    streamMode, playing, currentTime,
  });
  const itemProgressSnapshotsRef = useRef(new Map<string, typeof progressSnapshotRef.current>());
  /** 逐条目记录真实播放进度：切集 / 切换直连↔HLS 时不能被清成 0 */
  const itemTimeRef = useRef(new Map<string, number>());
  const livePosRef = useRef({ itemId: item.Id, pos: 0 });
  currentTimeRef.current = currentTime;
  progressSnapshotRef.current = {
    account, itemId: item.Id, mediaSourceId: mediaSource?.Id, playSessionId,
    streamMode, playing, currentTime,
  };
  itemProgressSnapshotsRef.current.set(item.Id, progressSnapshotRef.current);

  // Sibling episodes for quick episode switching
  const [siblingEpisodes, setSiblingEpisodes] = useState<MediaItem[]>([]);

  // Danmaku States
  const [comments, setComments] = useState<DanmakuComment[]>([]);
  const [danmakuOffset, setDanmakuOffset] = useState(0); // seconds
  const [danmakuStatus, setDanmakuStatus] = useState<string>("");
  const [sideDrawer, setSideDrawer] = useState<
    "none" | "danmaku" | "streams" | "episodes"
  >("none");
  const [manualSearchText, setManualSearchText] = useState(
    item.SeriesName || item.Name
  );
  const [episodeMatches, setEpisodeMatches] = useState<DanmakuEpisodeMatch[]>([]);
  const [searchingDanmaku, setSearchingDanmaku] = useState(false);

  // 自动连播切换集数时组件被复用：把会话状态整体切到新条目，避免沿用上一集的源/音轨/时间
  useEffect(() => {
    setMediaSource(
      item.MediaSources?.find((s) => s.Id === initialMediaSourceId) || item.MediaSources?.[0]
    );
    setPlaySessionId(`tsukimi-${Date.now()}`);
    setPlaybackError(null);
    setAudioIdx(initialAudioIndex);
    setSubIdx(initialSubtitleIndex);
    setStreamMode(playerConfig.preferDirectPlay ? "direct" : "hls");
    setCurrentTime((item.UserData?.PlaybackPositionTicks || 0) / 10_000_000);
    setDuration(item.RunTimeTicks ? item.RunTimeTicks / 10_000_000 : 0);
    setPlaying(true);
    setBuffering(true);
  }, [item.Id]);

  // Fetch PlaybackInfo & Sibling Episodes
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const pb = await getPlaybackInfo(account, item.Id, {
          audioStreamIndex: audioIdx,
          subtitleStreamIndex: subIdx,
          maxStreamingBitrate: playerConfig.maxStreamingBitrate,
        });
        if (!cancelled) {
          if (pb.PlaySessionId) setPlaySessionId(pb.PlaySessionId);
          const chosen =
            pb.MediaSources?.find((s) => s.Id === initialMediaSourceId) ||
            pb.MediaSources?.[0];
          if (chosen) {
            setMediaSource(chosen);
            if (
              chosen.SupportsDirectPlay === false &&
              chosen.SupportsDirectStream === false
            ) {
              setStreamMode("hls");
            }
          }
        }
      } catch {
        // fallback to item.MediaSources
      }

      if (item.Type === "Episode" && item.SeriesId) {
        try {
          const eps = await getEpisodes(account, item.SeriesId, item.SeasonId);
          if (!cancelled) setSiblingEpisodes(eps);
        } catch {
          if (!cancelled) setSiblingEpisodes([]);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [item.Id, item.Type, item.SeriesId, item.SeasonId, account.id, audioIdx, subIdx, initialMediaSourceId, playerConfig.maxStreamingBitrate]);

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
          item.Type === "Episode" && item.IndexNumber
            ? String(item.IndexNumber)
            : "movie";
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

  // Attach Media Stream (Demo Canvas Stream OR Direct Play OR HLS.js)
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    const storedSec = (item.UserData?.PlaybackPositionTicks || 0) / 10_000_000;
    const live = livePosRef.current;
    const liveSec = live.itemId === item.Id && live.pos > 1 ? live.pos : 0;
    const resumeSec =
      liveSec > 0 ? liveSec : initialPositionSec && initialPositionSec > 1 ? initialPositionSec : storedSec;

    // Demo Mode: Animated Starry Sky Stream so everything works 100% offline!
    if (account.serverType === "demo") {
      const offCanvas = document.createElement("canvas");
      offCanvas.width = 1280;
      offCanvas.height = 720;
      const ctx = offCanvas.getContext("2d");
      let animFrame = 0;
      let startTs = performance.now();

      const meteors = Array.from({ length: 14 }, (_, i) => ({
        x: (i * 173) % 1280,
        y: (i * 97) % 520,
        speed: 3 + (i % 4) * 1.4,
        len: 70 + (i % 3) * 45,
      }));

      const drawDemoFrame = (now: number) => {
        if (ctx) {
          const t = (now - startTs) / 1000;
          const grad = ctx.createLinearGradient(0, 0, 0, 720);
          grad.addColorStop(0, "#090d1c");
          grad.addColorStop(0.55, "#162044");
          grad.addColorStop(1, "#232949");
          ctx.fillStyle = grad;
          ctx.fillRect(0, 0, 1280, 720);

          // Crescent Moon
          ctx.fillStyle = "rgba(246, 211, 134, 0.92)";
          ctx.beginPath();
          ctx.arc(980, 175, 64, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = "#111936";
          ctx.beginPath();
          ctx.arc(1004, 158, 56, 0, Math.PI * 2);
          ctx.fill();

          // Shooting meteors
          ctx.strokeStyle = "rgba(186, 230, 253, 0.72)";
          ctx.lineWidth = 2.2;
          for (const m of meteors) {
            const mx = (m.x + t * m.speed * 60) % 1400;
            const my = (m.y + t * m.speed * 28) % 680;
            ctx.beginPath();
            ctx.moveTo(mx, my);
            ctx.lineTo(mx - m.len, my - m.len * 0.46);
            ctx.stroke();
          }

          ctx.fillStyle = "rgba(255,255,255,0.88)";
          ctx.font = "bold 28px 'Segoe UI', 'Microsoft YaHei', sans-serif";
          ctx.fillText(`Tsukimi 演示播放 · ${item.Name}`, 64, 620);
          ctx.fillStyle = "rgba(199,210,254,0.75)";
          ctx.font = "18px 'Segoe UI', 'Microsoft YaHei', sans-serif";
          ctx.fillText(
            "内置播放器 + 60fps Canvas 弹幕引擎实时预览（连接真实 Emby / Jellyfin 后直连原盘或 HLS 串流）",
            64,
            656
          );
        }
        animFrame = requestAnimationFrame(drawDemoFrame);
      };
      animFrame = requestAnimationFrame(drawDemoFrame);

      const stream = offCanvas.captureStream(30);
      if (stream) {
        video.srcObject = stream;
        video.play().catch(() => {});
      }
      setBuffering(false);
      setDuration(18);
      setCurrentTime(0);

      const demoTimer = setInterval(() => {
        setCurrentTime((prev) => (prev >= 18 ? 0 : prev + 0.25));
      }, 250);

      return () => {
        cancelAnimationFrame(animFrame);
        clearInterval(demoTimer);
        video.srcObject = null;
      };
    }

    const urls = buildVideoStreamUrls({
      account,
      proxyPort,
      item,
      mediaSource,
      playSessionId,
      audioStreamIndex: audioIdx,
      subtitleStreamIndex: subIdx,
      maxBitrate: playerConfig.maxStreamingBitrate,
    });

    setBuffering(true);
    setPlaybackError(null);
    let cancelled = false;

    // 自动播放被系统策略拦下时，用户看到的是「一直缓冲/黑屏」，必须说明原因
    const attemptPlay = (v: HTMLVideoElement) => {
      v.play()
        .then(() => {
          if (!cancelled) setPlaying(true);
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          if ((err as DOMException | undefined)?.name === "NotAllowedError") {
            setPlaying(false);
            setPlaybackError("系统阻止了自动播放：点画面切换播放，或按空格键、底部播放按钮");
          }
        });
    };

    if (streamMode === "direct") {
      video.src = urls.webDirectUrl;
      video.currentTime = resumeSec > 5 ? resumeSec : 0;
      attemptPlay(video);
    } else {
      void import("hls.js")
        .then(({ default: Hls }) => {
          if (cancelled) return;
          if (Hls.isSupported()) {
            const hls = new Hls({
              enableWorker: true,
              startPosition: resumeSec > 5 ? resumeSec : 0,
            });
            hlsRef.current = hls;
            hls.loadSource(urls.webHlsUrl);
            hls.attachMedia(video);
            hls.on(Hls.Events.MANIFEST_PARSED, () => {
              if (cancelled) return;
              setBuffering(false);
              attemptPlay(video);
            });
            // 致命错误（清单 404 / 分片连续失败）不会触发 video.onError，必须单独暴露
            hls.on(Hls.Events.ERROR, (_evt, data) => {
              if (cancelled || !data.fatal) return;
              setBuffering(false);
              setPlaying(false);
              setPlaybackError(`HLS 播放失败：${data.details || data.type}`);
            });
          } else {
            video.src = urls.webHlsUrl;
            attemptPlay(video);
          }
        })
        .catch(() => {
          if (cancelled) return;
          video.src = urls.webHlsUrl;
          attemptPlay(video);
        });
    }

    reportPlaybackProgress(account, "start", {
      itemId: item.Id,
      mediaSourceId: mediaSource?.Id,
      playSessionId,
      positionSec: resumeSec,
      playMethod: streamMode === "direct" ? "DirectPlay" : "Transcode",
    });

    return () => {
      cancelled = true;
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
  }, [item.Id, streamMode, mediaSource?.Id, audioIdx, subIdx]);

  // Periodic progress sync; the session teardown below is the sole stop reporter.
  useEffect(() => {
    const interval = setInterval(() => {
      const snapshot = progressSnapshotRef.current;
      const pos = videoRef.current?.currentTime ?? snapshot.currentTime;
      reportPlaybackProgress(snapshot.account, "progress", {
        itemId: snapshot.itemId,
        mediaSourceId: snapshot.mediaSourceId,
        playSessionId: snapshot.playSessionId,
        positionSec: pos,
        isPaused: !snapshot.playing,
        playMethod: snapshot.streamMode === "direct" ? "DirectPlay" : "Transcode",
      });
    }, 10000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    const itemIdForEffect = item.Id;
    const initialSnapshot = progressSnapshotRef.current;
    return () => {
      // 切集时 React 复用本组件，进度快照可能已被新条目覆盖；
      // 因此优先取「该条目」的记录，并使用逐条目实时位置，避免向服务器上报 0。
      const snapshot =
        itemProgressSnapshotsRef.current.get(itemIdForEffect) ?? initialSnapshot;
      const liveTime = itemTimeRef.current.get(itemIdForEffect);
      const liveVideoTime = videoRef.current?.currentTime;
      const positionSec =
        liveTime && liveTime > 1
          ? liveTime
          : typeof liveVideoTime === "number" && isFinite(liveVideoTime)
            ? liveVideoTime
            : snapshot.currentTime;
      reportPlaybackProgress(snapshot.account, "stop", {
        itemId: snapshot.itemId,
        mediaSourceId: snapshot.mediaSourceId,
        playSessionId: snapshot.playSessionId,
        positionSec,
      });
    };
  }, [item.Id]);

  // Codec watchdog: WebView2 (Chromium) 无 HEVC / AC3 / DTS 解码能力。
  // 直连 HEVC 10bit 片源时表现为「只有声音没有画面」，且不一定触发 onError，
  // 因此这里检测 videoWidth 长时间为 0（元数据已就绪、已在播放）后自动转 HLS 转码。
  useEffect(() => {
    if (streamMode !== "direct" || account.serverType === "demo") return;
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
        setStreamMode("hls");
      }
    }, 500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [streamMode, item.Id, mediaSource?.Id, account.serverType]);

  // High-FPS Canvas Danmaku Renderer
  const activeBulletsRef = useRef<ActiveBullet[]>([]);
  const cursorIdxRef = useRef<number>(0);
  const lastMediaTimeRef = useRef<number>(0);
  const bulletIdSeq = useRef<number>(1);

  useEffect(() => {
    const canvas = danmakuCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;
    let lastFrameTs = performance.now();

    const syncSize = () => {
      if (!canvas.parentElement) return;
      const rect = canvas.parentElement.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    syncSize();
    window.addEventListener("resize", syncSize);

    const renderLoop = (now: number) => {
      const dt = Math.min(0.1, (now - lastFrameTs) / 1000);
      lastFrameTs = now;

      const width = canvas.width / (window.devicePixelRatio || 1);
      const height = canvas.height / (window.devicePixelRatio || 1);
      ctx.clearRect(0, 0, width, height);

      if (danmakuConfig.enabled && comments.length > 0) {
        const mediaTime =
          (account.serverType === "demo"
            ? currentTimeRef.current
            : videoRef.current?.currentTime || 0) - danmakuOffset;

        // Detect seek jump
        if (Math.abs(mediaTime - lastMediaTimeRef.current) > 1.8) {
          activeBulletsRef.current = [];
          // Binary/linear reposition cursor
          let idx = 0;
          while (idx < comments.length && comments[idx].time < mediaTime) idx++;
          cursorIdxRef.current = idx;
        }
        lastMediaTimeRef.current = mediaTime;

        const fontSize = danmakuConfig.fontSize || 24;
        const lineHeight = fontSize + 10;
        // 顶部标题栏与底部控制条是常驻浮层：弹幕轨道要避开它们，
        // 否则文字会压在标题、进度条和按钮上
        const topInset = 64;
        const bottomInset = 96;
        const usableHeight = Math.max(lineHeight * 2, height - topInset - bottomInset);
        const maxTracks = Math.max(
          2,
          Math.floor((usableHeight * danmakuConfig.displayArea) / lineHeight)
        );
        ctx.font = `600 ${fontSize}px "Microsoft YaHei UI", "Segoe UI", sans-serif`;

        // Spawn newly reached comments
        if (playing) {
          while (
            cursorIdxRef.current < comments.length &&
            comments[cursorIdxRef.current].time <= mediaTime + 0.08
          ) {
            const c = comments[cursorIdxRef.current];
            cursorIdxRef.current++;

            if (mediaTime - c.time > 1.2) continue;
            if (c.mode === 5 && danmakuConfig.blockTop) continue;
            if (c.mode === 4 && danmakuConfig.blockBottom) continue;
            if (
              danmakuConfig.blockKeywords.some(
                (kw) => kw.trim() && c.text.includes(kw.trim())
              )
            ) {
              continue;
            }

            const textWidth = ctx.measureText(c.text).width;
            // Pick non-overlapping track（轨道独占，跨模式也互斥：
            // 顶部/底部固定弹幕与滚动弹幕共用同一轨道会导致文字直接叠在一起）
            let chosenTrack = -1;
            for (let t = 0; t < maxTracks; t++) {
              const occupied = activeBulletsRef.current.some((b) => {
                if (b.track !== t) return false;
                // 固定弹幕（顶部/底部）停留原地，整条轨道视为占用
                if (b.mode !== 1 || c.mode !== 1) return true;
                return b.x + b.width > width - 36;
              });
              if (!occupied) {
                chosenTrack = t;
                break;
              }
            }

            if (chosenTrack >= 0) {
              activeBulletsRef.current.push({
                id: bulletIdSeq.current++,
                text: c.text,
                colorHex: intColorToHex(c.color, danmakuConfig.blockColor),
                mode: c.mode,
                track: chosenTrack,
                x: c.mode === 1 ? width : (width - textWidth) / 2,
                width: textWidth,
                bornAt: now,
                duration: c.mode === 1 ? 8.5 / danmakuConfig.speed : 4.2,
              });
            }
          }
        }

        // Update & Paint active bullets
        ctx.globalAlpha = danmakuConfig.opacity;
        ctx.lineJoin = "round";
        ctx.lineWidth = 3.2;
        ctx.strokeStyle = "rgba(0, 0, 0, 0.82)";

        const survivors: ActiveBullet[] = [];
        for (const b of activeBulletsRef.current) {
          if (b.mode === 1) {
            if (playing) {
              const pxPerSec = ((width + b.width) / b.duration) * playbackRate;
              b.x -= pxPerSec * dt;
            }
            if (b.x + b.width < -20) continue;
            const y = topInset + (b.track + 1) * lineHeight;
            ctx.strokeText(b.text, b.x, y);
            ctx.fillStyle = b.colorHex;
            ctx.fillText(b.text, b.x, y);
            survivors.push(b);
          } else {
            const age = (now - b.bornAt) / 1000;
            if (age > b.duration) continue;
            const y =
              b.mode === 4
                ? height - bottomInset - b.track * lineHeight
                : topInset + (b.track + 1) * lineHeight;
            const cx = (width - b.width) / 2;
            ctx.strokeText(b.text, cx, y);
            ctx.fillStyle = b.colorHex;
            ctx.fillText(b.text, cx, y);
            survivors.push(b);
          }
        }
        activeBulletsRef.current = survivors;
      }

      rafId = requestAnimationFrame(renderLoop);
    };

    rafId = requestAnimationFrame(renderLoop);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", syncSize);
    };
  }, [
    comments,
    danmakuConfig,
    danmakuOffset,
    playing,
    playbackRate,
    account.serverType,
  ]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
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
      } else if (e.key.toLowerCase() === "f") {
        toggleFullscreen();
      } else if (e.key.toLowerCase() === "d") {
        onUpdateDanmakuConfig({
          ...danmakuConfig,
          enabled: !danmakuConfig.enabled,
        });
      } else if (e.key === "Escape") {
        if (isFullscreen) toggleFullscreen();
        else onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [playing, isFullscreen, danmakuConfig]);

  const bumpControls = () => {
    setControlsVisible(true);
    if (hideControlsTimer.current) clearTimeout(hideControlsTimer.current);
    hideControlsTimer.current = setTimeout(() => {
      if (playing && sideDrawer === "none") setControlsVisible(false);
    }, 3200);
  };

  const togglePlayPause = () => {
    const v = videoRef.current;
    if (!v) return;
    if (playing) {
      v.pause();
      setPlaying(false);
    } else {
      v.play().catch(() => {});
      setPlaying(true);
    }
  };

  const seekRelative = (delta: number) => {
    const v = videoRef.current;
    if (!v) return;
    const next = Math.max(0, Math.min(duration || 999999, v.currentTime + delta));
    v.currentTime = next;
    setCurrentTime(next);
  };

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

  const handleManualDanmakuSearch = async (e: React.FormEvent) => {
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
  };

  const handleImportLocalDanmaku = async () => {
    if (isTauriEnv()) {
      const selected = await openFileDialog({
        multiple: false,
        filters: [{ name: "弹幕文件 (XML / JSON)", extensions: ["xml", "json"] }],
      });
      if (typeof selected === "string") {
        const list = await loadLocalDanmakuFile(selected);
        setComments(list);
        activeBulletsRef.current = [];
        cursorIdxRef.current = 0;
        setDanmakuStatus(`已导入本地弹幕 (${list.length} 条)`);
      }
    } else {
      fallbackFileInputRef.current?.click();
    }
  };

  const audioStreams =
    mediaSource?.MediaStreams?.filter((s) => s.Type === "Audio") || [];
  const subStreams =
    mediaSource?.MediaStreams?.filter((s) => s.Type === "Subtitle") || [];
  const activeVttUrl =
    subIdx !== undefined && mediaSource
      ? buildSubtitleVttUrl(account, proxyPort, item.Id, mediaSource.Id, subIdx, false)
      : "";

  const currentEpIdx = siblingEpisodes.findIndex((e) => e.Id === item.Id);
  const nextEpisode =
    currentEpIdx >= 0 && currentEpIdx + 1 < siblingEpisodes.length
      ? siblingEpisodes[currentEpIdx + 1]
      : null;

  return (
    <div
      ref={containerRef}
      onMouseMove={bumpControls}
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
          // Quick browser XML fallback parser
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
          onWaiting={() => setBuffering(true)}
          onPlaying={() => {
            setBuffering(false);
            setPlaying(true);
          }}
          onCanPlay={() => setBuffering(false)}
          onTimeUpdate={(e) => {
            const t = e.currentTarget.currentTime;
            itemTimeRef.current.set(item.Id, t);
            livePosRef.current = { itemId: item.Id, pos: t };
            if (account.serverType !== "demo") {
              setCurrentTime(t);
            }
          }}
          onLoadedMetadata={(e) => {
            if (e.currentTarget.duration && isFinite(e.currentTarget.duration)) {
              setDuration(e.currentTarget.duration);
            }
          }}
          onError={() => {
            const code = videoRef.current?.error?.code;
            // 直连解码失败时先自动回退 HLS 转码（仅一次）
            if (streamMode === "direct" && account.serverType !== "demo") {
              setStreamMode("hls");
              return;
            }
            setBuffering(false);
            setPlaying(false);
            setPlaybackError(`媒体流加载失败（错误码 ${code ?? "未知"}）`);
          }}
          onEnded={() => {
            const endedPosition =
              videoRef.current?.currentTime ||
              videoRef.current?.duration ||
              duration;
            itemTimeRef.current.set(item.Id, endedPosition);
            // 先结算本集进度，再切下一集：否则切集后的 stop 上报可能把位置写成 0
            reportPlaybackProgress(account, "stop", {
              itemId: item.Id,
              mediaSourceId: mediaSource?.Id,
              playSessionId,
              positionSec: endedPosition,
              playMethod: streamMode === "direct" ? "DirectPlay" : "Transcode",
            });
            if (playerConfig.autoPlayNext && nextEpisode) {
              onSwitchItem(nextEpisode);
            } else {
              setPlaying(false);
            }
          }}
        >
          {activeVttUrl && (
            <track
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

        {buffering && !playbackError && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <div className="px-4 py-3 rounded-2xl bg-black/70 backdrop-blur-md flex items-center gap-2.5 text-sm text-slate-200">
              <Loader2 className="w-5 h-5 animate-spin text-indigo-400" />
              <span>正在缓冲媒体流 ({streamMode === "direct" ? "原画直连" : "HLS 转码"})...</span>
            </div>
          </div>
        )}

        {playbackError && (
          <div
            role="alert"
            // 只让卡片本身吃掉点击：遮罩层若铺满并拦截事件，画面上的「点击暂停/播放」就彻底失灵
            className="absolute inset-0 flex items-center justify-center px-6 text-center pointer-events-none"
          >
            <div className="pointer-events-auto flex flex-col items-center gap-3 max-w-lg rounded-2xl bg-black/78 backdrop-blur-md px-6 py-5 text-slate-100 shadow-2xl">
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
                onClick={() => {
                  setPlaybackError(null);
                  const el = videoRef.current;
                  if (el && el.src) {
                    el.load();
                    // 再失败也要有反馈，否则按钮看起来像没生效
                    void el.play().catch((err: unknown) => {
                      setPlaybackError(
                        `重新加载失败：${err instanceof Error ? err.message : String(err)}`
                      );
                    });
                  } else {
                    setStreamMode((mode) => (mode === "direct" ? "hls" : "direct"));
                  }
                }}
                className="px-3.5 py-2 rounded-xl bg-white/6 hover:bg-white/14 text-xs font-medium transition"
              >
                重新加载
              </button>
              {/* 浏览器解不了这条流时（编码/容器不支持），交给本地播放器是最快的出路 */}
              <button
                type="button"
                onClick={() => {
                  const sec = videoRef.current?.currentTime ?? currentTime;
                  onClose();
                  onHandOffToMpv(item, sec);
                }}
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
            onClick={() => {
              // 退出全屏失败也必须能关掉播放器，否则返回按钮会像“卡死”
              void (async () => {
                try {
                  if (isFullscreen && isTauriEnv()) {
                    await getCurrentWindow().setFullscreen(false);
                  }
                } catch {
                  // 窗口已失去全屏能力时忽略，直接关闭
                } finally {
                  onClose();
                }
              })();
            }}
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
                {streamMode === "direct" ? "Direct Play 原画直连" : "HLS 实时转码"}
              </span>
              {danmakuStatus && <span>· {danmakuStatus}</span>}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() =>
              setStreamMode((m) => (m === "direct" ? "hls" : "direct"))
            }
            className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs text-slate-100 font-medium transition"
            title="如果遇到浏览器不支持的杜比/HEVC音视频封装，可一键切换 HLS 服务端转码"
          >
            切换 {streamMode === "direct" ? "HLS 转码兼容" : "Direct 原画"}
          </button>

          <button
            onClick={() => {
              const sec = videoRef.current?.currentTime || currentTime;
              onClose();
              onHandOffToMpv(item, sec);
            }}
            className="px-3 py-1.5 rounded-xl bg-amber-500/25 hover:bg-amber-500/35 border border-amber-400/40 text-xs text-amber-200 font-medium flex items-center gap-1.5 transition"
          >
            <Tv className="w-3.5 h-3.5" /> 转至 MPV 播放
          </button>
        </div>
      </div>

      {/* Right Side Settings / Danmaku / Episodes Drawer */}
      {sideDrawer !== "none" && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="absolute top-16 bottom-24 right-4 w-88 max-w-[360px] rounded-2xl bg-[#131722]/95 backdrop-blur-xl border border-white/15 p-4 overflow-y-auto space-y-4 z-30 shadow-2xl"
        >
          {sideDrawer === "danmaku" && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-white">弹幕匹配与渲染设置</h3>
                <button
                  onClick={handleImportLocalDanmaku}
                  className="px-2.5 py-1 rounded-lg bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-200 text-xs flex items-center gap-1"
                >
                  <FileUp className="w-3.5 h-3.5" /> 导入 XML/JSON
                </button>
              </div>

              {/* Manual DandanPlay Search */}
              <form onSubmit={handleManualDanmakuSearch} className="flex gap-1.5">
                <input
                  value={manualSearchText}
                  onChange={(e) => setManualSearchText(e.target.value)}
                  placeholder="输入番剧/电影名匹配弹幕..."
                  className="flex-1 h-8 px-2.5 rounded-lg bg-black/40 border border-white/10 text-xs text-white outline-none"
                />
                <button
                  type="submit"
                  disabled={searchingDanmaku}
                  className="px-2.5 h-8 rounded-lg bg-indigo-500 text-white text-xs flex items-center gap-1"
                >
                  {searchingDanmaku ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Search className="w-3.5 h-3.5" />
                  )}
                  匹配
                </button>
              </form>

              {episodeMatches.length > 0 && (
                <div className="max-h-36 overflow-y-auto rounded-xl bg-black/30 border border-white/10 divide-y divide-white/5">
                  {episodeMatches.slice(0, 20).map((m) => (
                    <button
                      key={m.episodeId}
                      onClick={async () => {
                        try {
                          const list = await fetchDanmakuComments(m.episodeId);
                          setComments(list);
                          activeBulletsRef.current = [];
                          cursorIdxRef.current = 0;
                          setDanmakuStatus(
                            `已加载《${m.animeTitle} · ${m.episodeTitle}》(${list.length} 条)`
                          );
                        } catch (error) {
                          setDanmakuStatus(
                            `弹幕加载失败：${error instanceof Error ? error.message : String(error)}`
                          );
                        }
                      }}
                      className="w-full text-left px-3 py-1.5 hover:bg-indigo-500/20 text-xs text-slate-200 truncate block"
                    >
                      {m.animeTitle} - {m.episodeTitle}
                    </button>
                  ))}
                </div>
              )}

              {/* Time Offset */}
              <div className="space-y-1">
                <div className="flex justify-between text-xs text-slate-300">
                  <span>时间轴偏移</span>
                  <span className="font-mono text-indigo-300">
                    {danmakuOffset > 0 ? `+${danmakuOffset.toFixed(1)}s` : `${danmakuOffset.toFixed(1)}s`}
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-1.5 text-xs">
                  {[-2, -0.5, 0.5, 2].map((step) => (
                    <button
                      key={step}
                      onClick={() => setDanmakuOffset((o) => Number((o + step).toFixed(1)))}
                      className="py-1 rounded bg-white/10 hover:bg-white/15 text-slate-200"
                    >
                      {step > 0 ? `+${step}s` : `${step}s`}
                    </button>
                  ))}
                </div>
              </div>

              {/* Opacity, Font Size, Speed, Area */}
              <div className="space-y-2.5 text-xs">
                <div>
                  <div className="flex justify-between text-slate-300 mb-1">
                    <span>不透明度</span>
                    <span>{Math.round(danmakuConfig.opacity * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0.15}
                    max={1}
                    step={0.05}
                    value={danmakuConfig.opacity}
                    onChange={(e) =>
                      onUpdateDanmakuConfig({
                        ...danmakuConfig,
                        opacity: Number(e.target.value),
                      })
                    }
                    className="w-full accent-indigo-400"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-slate-300 mb-1">
                    <span>弹幕字号</span>
                    <span>{danmakuConfig.fontSize}px</span>
                  </div>
                  <input
                    type="range"
                    min={16}
                    max={40}
                    step={2}
                    value={danmakuConfig.fontSize}
                    onChange={(e) =>
                      onUpdateDanmakuConfig({
                        ...danmakuConfig,
                        fontSize: Number(e.target.value),
                      })
                    }
                    className="w-full accent-indigo-400"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-slate-300 mb-1">
                    <span>滚动速度</span>
                    <span>{danmakuConfig.speed.toFixed(1)}x</span>
                  </div>
                  <input
                    type="range"
                    min={0.5}
                    max={2.0}
                    step={0.1}
                    value={danmakuConfig.speed}
                    onChange={(e) =>
                      onUpdateDanmakuConfig({
                        ...danmakuConfig,
                        speed: Number(e.target.value),
                      })
                    }
                    className="w-full accent-indigo-400"
                  />
                </div>

                <div>
                  <span className="text-slate-300 block mb-1">显示区域比例</span>
                  <div className="grid grid-cols-4 gap-1.5">
                    {[
                      [0.25, "1/4屏"],
                      [0.5, "半屏"],
                      [0.75, "3/4屏"],
                      [1.0, "满屏"],
                    ].map(([area, label]) => (
                      <button
                        key={String(area)}
                        onClick={() =>
                          onUpdateDanmakuConfig({
                            ...danmakuConfig,
                            displayArea: Number(area),
                          })
                        }
                        className={`py-1 rounded ${
                          danmakuConfig.displayArea === area
                            ? "bg-indigo-500 text-white"
                            : "bg-white/10 text-slate-300"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}

          {sideDrawer === "streams" && (
            <div className="space-y-4 text-xs">
              <h3 className="text-sm font-bold text-white">音轨、字幕与倍速</h3>

              <div>
                <label className="text-slate-400 block mb-1">倍速播放</label>
                <div className="grid grid-cols-5 gap-1">
                  {[0.75, 1.0, 1.25, 1.5, 2.0].map((r) => (
                    <button
                      key={r}
                      onClick={() => {
                        setPlaybackRate(r);
                        if (videoRef.current) videoRef.current.playbackRate = r;
                      }}
                      className={`py-1.5 rounded ${
                        playbackRate === r
                          ? "bg-indigo-500 text-white font-semibold"
                          : "bg-white/10 text-slate-300"
                      }`}
                    >
                      {r}x
                    </button>
                  ))}
                </div>
              </div>

              {audioStreams.length > 0 && (
                <div>
                  <label className="text-slate-400 block mb-1 flex items-center gap-1">
                    <Languages className="w-3.5 h-3.5" /> 音轨选择 (切换自动走 HLS 混流)
                  </label>
                  <div className="space-y-1">
                    {audioStreams.map((a) => (
                      <button
                        key={a.Index}
                        onClick={() => {
                          setAudioIdx(a.Index);
                          if (account.serverType !== "demo") setStreamMode("hls");
                        }}
                        className={`w-full text-left px-3 py-2 rounded-lg ${
                          audioIdx === a.Index
                            ? "bg-indigo-500/25 text-indigo-200 border border-indigo-400/30"
                            : "bg-white/5 text-slate-300 hover:bg-white/10"
                        }`}
                      >
                        {a.DisplayTitle || `${a.Language} (${a.Codec})`}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <label className="text-slate-400 block mb-1 flex items-center gap-1">
                  <Captions className="w-3.5 h-3.5" /> 字幕轨道
                </label>
                <div className="space-y-1">
                  <button
                    onClick={() => setSubIdx(undefined)}
                    className={`w-full text-left px-3 py-2 rounded-lg ${
                      subIdx === undefined
                        ? "bg-indigo-500/25 text-indigo-200"
                        : "bg-white/5 text-slate-300"
                    }`}
                  >
                    关闭外挂字幕
                  </button>
                  {subStreams.map((s) => (
                    <button
                      key={s.Index}
                      onClick={() => setSubIdx(s.Index)}
                      className={`w-full text-left px-3 py-2 rounded-lg ${
                        subIdx === s.Index
                          ? "bg-indigo-500/25 text-indigo-200"
                          : "bg-white/5 text-slate-300 hover:bg-white/10"
                      }`}
                    >
                      {s.DisplayTitle || `${s.Language} (${s.Codec})`}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {sideDrawer === "episodes" && (
            <div className="space-y-2">
              <h3 className="text-sm font-bold text-white">剧集快速切集</h3>
              {siblingEpisodes.map((ep) => (
                <button
                  key={ep.Id}
                  onClick={() => {
                    setSideDrawer("none");
                    onSwitchItem(ep);
                  }}
                  className={`w-full text-left px-3 py-2 rounded-xl text-xs transition ${
                    ep.Id === item.Id
                      ? "bg-indigo-500 text-white font-semibold"
                      : "bg-white/5 hover:bg-white/10 text-slate-200"
                  }`}
                >
                  EP{ep.IndexNumber ?? ""} · {ep.Name}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Bottom Transport Controls */}
      <div
        className={`absolute bottom-0 inset-x-0 p-4 pt-8 bg-gradient-to-t from-black/90 via-black/55 to-transparent space-y-2.5 transition-opacity duration-200 ${
          controlsVisible ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}
      >
        {/* Seek Bar */}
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
              setCurrentTime(v);
              if (videoRef.current) videoRef.current.currentTime = v;
            }}
            className="flex-1 h-1.5 accent-indigo-400 cursor-pointer"
          />
          <span>{fmtTime(duration)}</span>
        </div>

        <div className="flex items-center justify-between">
          {/* Left Transport */}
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
                onClick={() => onSwitchItem(nextEpisode)}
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

          {/* Right Feature Toggles */}
          <div className="flex items-center gap-2">
            {/* Quick Danmaku Toggle */}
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
              onClick={() =>
                setSideDrawer((d) => (d === "danmaku" ? "none" : "danmaku"))
              }
              className={`px-2.5 py-1.5 rounded-xl text-xs transition ${
                sideDrawer === "danmaku"
                  ? "bg-indigo-500 text-white"
                  : "bg-white/10 hover:bg-white/20 text-slate-200"
              }`}
            >
              弹幕设置
            </button>

            <button
              onClick={() =>
                setSideDrawer((d) => (d === "streams" ? "none" : "streams"))
              }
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
                onClick={() =>
                  setSideDrawer((d) => (d === "episodes" ? "none" : "episodes"))
                }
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
              {isFullscreen ? (
                <Minimize className="w-4 h-4" />
              ) : (
                <Maximize className="w-4 h-4" />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
