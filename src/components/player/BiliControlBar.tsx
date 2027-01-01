import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Captions,
  Check,
  FileUp,
  Layers,
  ListVideo,
  Loader2,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  Search,
  SlidersHorizontal,
  SkipForward,
  Volume1,
  Volume2,
  VolumeX,
} from "lucide-react";
import type {
  DanmakuConfig,
  DanmakuEpisodeMatch,
  MediaItem,
  MediaStream,
} from "../../types/media";
import { isGraphicalSubtitleCodec } from "../../services/jellyfinApi";

export type ActivePopover =
  | "none"
  | "danmakuSettings"
  | "danmakuMatch"
  | "episodes"
  | "quality"
  | "audio"
  | "subtitle"
  | "speed"
  | "volume";

interface BiliControlBarProps {
  visible: boolean;
  playing: boolean;
  currentTime: number;
  duration: number;
  bufferedEnd: number;
  volume: number;
  muted: boolean;
  playbackRate: number;
  tempSpeedBoosting: boolean;
  isFullscreen: boolean;
  engine?: "mpv" | "web";
  mpvAvailable?: boolean;
  onSelectEngine?: (engine: "mpv" | "web", webMode?: "direct" | "hls") => void;
  streamMode: "direct" | "hls";
  shouldBurnInSub: boolean;
  forceSafeHls: boolean;
  itemId: string;
  nextEpisode: MediaItem | null;
  siblingEpisodes: MediaItem[];
  danmakuCount: number;
  danmakuStatus: string;
  danmakuConfig: DanmakuConfig;
  danmakuOffset: number;
  manualSearchText: string;
  searchingDanmaku: boolean;
  episodeMatches: DanmakuEpisodeMatch[];
  audioStreams: MediaStream[];
  displayedAudioIdx: number | undefined;
  subStreams: MediaStream[];
  subIdx: number | undefined;
  subtitleScale: number;
  subtitleOffset: number;
  activePopover: ActivePopover;
  onActivePopoverChange: (next: ActivePopover) => void;
  onChromeHoverChange: (hovering: boolean) => void;
  onTogglePlay: () => void;
  onSeekTo: (seconds: number) => void;
  onPlayNextEpisode: () => void;
  onSelectEpisode: (ep: MediaItem) => void;
  onToggleMute: () => void;
  onVolumeChange: (next: number) => void;
  onSelectPlaybackRate: (rate: number) => void;
  onSelectStreamMode: (mode: "direct" | "hls") => void;
  onReloadStream: () => void;
  onSelectAudioStream: (index: number) => void;
  onSelectSubtitleStream: (index: number | undefined, stream?: MediaStream) => void;
  onSubtitleScaleChange: (scale: number) => void;
  onSubtitleOffsetChange: (offset: number) => void;
  onUpdateDanmakuConfig: (next: DanmakuConfig) => void;
  onAdjustDanmakuOffset: (delta: number) => void;
  onResetDanmakuOffset: () => void;
  onManualSearchTextChange: (text: string) => void;
  onManualDanmakuSearch: (e: React.FormEvent) => void;
  onSelectDanmakuMatch: (match: DanmakuEpisodeMatch) => void;
  onImportLocalDanmaku: () => void;
  onTogglePiP?: () => void;
  canPiP: boolean;
  onToggleFullscreen: () => void;
}

export function formatPlayerTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "00:00";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

const SPEED_OPTIONS = [3.0, 2.0, 1.5, 1.25, 1.0, 0.75, 0.5] as const;
const SUBTITLE_SCALES = [
  { value: 0.85, label: "小" },
  { value: 1.0, label: "标准" },
  { value: 1.18, label: "大" },
  { value: 1.35, label: "特大" },
] as const;

export const BiliControlBar: React.FC<BiliControlBarProps> = React.memo((props) => {
  const {
    visible,
    playing,
    currentTime,
    duration,
    bufferedEnd,
    volume,
    muted,
    playbackRate,
    isFullscreen,
    engine = "web",
    mpvAvailable = false,
    onSelectEngine,
    streamMode,
    shouldBurnInSub,
    forceSafeHls,
    itemId,
    nextEpisode,
    siblingEpisodes,
    danmakuCount,
    danmakuStatus,
    danmakuConfig,
    danmakuOffset,
    manualSearchText,
    searchingDanmaku,
    episodeMatches,
    audioStreams,
    displayedAudioIdx,
    subStreams,
    subIdx,
    subtitleScale,
    subtitleOffset,
    activePopover,
    onActivePopoverChange,
    onChromeHoverChange,
    onTogglePlay,
    onSeekTo,
    onPlayNextEpisode,
    onSelectEpisode,
    onToggleMute,
    onVolumeChange,
    onSelectPlaybackRate,
    onSelectStreamMode,
    onReloadStream,
    onSelectAudioStream,
    onSelectSubtitleStream,
    onSubtitleScaleChange,
    onSubtitleOffsetChange,
    onUpdateDanmakuConfig,
    onAdjustDanmakuOffset,
    onResetDanmakuOffset,
    onManualSearchTextChange,
    onManualDanmakuSearch,
    onSelectDanmakuMatch,
    onImportLocalDanmaku,
    onTogglePiP,
    canPiP,
    onToggleFullscreen,
  } = props;

  const progressTrackRef = useRef<HTMLDivElement | null>(null);
  const volumeTrackRef = useRef<HTMLDivElement | null>(null);
  const hoverCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [hoverProgressRatio, setHoverProgressRatio] = useState<number | null>(null);
  const [scrubRatio, setScrubRatio] = useState<number | null>(null);

  useEffect(
    () => () => {
      if (hoverCloseTimerRef.current) clearTimeout(hoverCloseTimerRef.current);
    },
    []
  );

  const openMenu = useCallback(
    (menu: ActivePopover) => {
      if (hoverCloseTimerRef.current) {
        clearTimeout(hoverCloseTimerRef.current);
        hoverCloseTimerRef.current = null;
      }
      onActivePopoverChange(menu);
    },
    [onActivePopoverChange]
  );

  const scheduleCloseMenu = useCallback(
    (menu: ActivePopover) => {
      if (hoverCloseTimerRef.current) clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = setTimeout(() => {
        onActivePopoverChange(activePopover === menu ? "none" : activePopover);
      }, 170);
    },
    [activePopover, onActivePopoverChange]
  );

  const toggleMenuClick = useCallback(
    (menu: ActivePopover) => {
      if (hoverCloseTimerRef.current) {
        clearTimeout(hoverCloseTimerRef.current);
        hoverCloseTimerRef.current = null;
      }
      onActivePopoverChange(activePopover === menu ? "none" : menu);
    },
    [activePopover, onActivePopoverChange]
  );

  const computeProgressRatio = (clientX: number): number => {
    const el = progressTrackRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const handleProgressPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const effectiveDuration = duration > 0 ? duration : 100;
    const initialRatio = computeProgressRatio(e.clientX);
    setScrubRatio(initialRatio);
    onSeekTo(initialRatio * effectiveDuration);

    const onMove = (ev: PointerEvent) => {
      const r = computeProgressRatio(ev.clientX);
      setScrubRatio(r);
      setHoverProgressRatio(r);
      onSeekTo(r * effectiveDuration);
    };
    const onUp = (ev: PointerEvent) => {
      const r = computeProgressRatio(ev.clientX);
      onSeekTo(r * effectiveDuration);
      setScrubRatio(null);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const handleVolumePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const updateFromY = (clientY: number) => {
      const el = volumeTrackRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.height <= 0) return;
      const ratio = 1 - Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
      onVolumeChange(Number(ratio.toFixed(2)));
    };
    updateFromY(e.clientY);

    const onMove = (ev: PointerEvent) => updateFromY(ev.clientY);
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const safeDuration = duration > 0 ? duration : 0;
  const displayedRatio =
    scrubRatio !== null
      ? scrubRatio
      : safeDuration > 0
        ? Math.max(0, Math.min(1, currentTime / safeDuration))
        : 0;
  const bufferedRatio =
    safeDuration > 0 ? Math.max(0, Math.min(1, bufferedEnd / safeDuration)) : 0;
  const previewRatio = scrubRatio ?? hoverProgressRatio;
  const isBarActive = scrubRatio !== null || hoverProgressRatio !== null;

  const effectiveVolPct = muted ? 0 : Math.round(volume * 100);
  const isMpvEngine = engine === "mpv";
  const qualityLabel = isMpvEngine
    ? "MPV 硬解"
    : streamMode === "direct"
      ? "原画直连"
      : shouldBurnInSub
        ? "HLS 烧录"
        : forceSafeHls
          ? "兼容转码"
          : "HLS 转码";

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onMouseEnter={() => onChromeHoverChange(true)}
      onMouseLeave={() => onChromeHoverChange(false)}
      className={`absolute bottom-0 inset-x-0 z-30 pt-10 pb-2.5 px-4 bg-gradient-to-t from-black/90 via-black/55 to-transparent transition-opacity duration-200 ${
        visible || activePopover !== "none" || scrubRatio !== null
          ? "opacity-100"
          : "opacity-0 pointer-events-none"
      }`}
    >
      {/* 1. Bilibili Full-Width Expanding Progress Scrubber */}
      <div
        ref={progressTrackRef}
        role="slider"
        aria-label="播放进度"
        aria-valuemin={0}
        aria-valuemax={Math.round(safeDuration || 100)}
        aria-valuenow={Math.round(currentTime)}
        tabIndex={0}
        onPointerDown={handleProgressPointerDown}
        onMouseMove={(e) => setHoverProgressRatio(computeProgressRatio(e.clientX))}
        onMouseLeave={() => setHoverProgressRatio(null)}
        className="group/progress relative w-full py-2.5 cursor-pointer select-none"
      >
        {/* Floating Time Tooltip on Hover / Scrub */}
        {previewRatio !== null && safeDuration > 0 && (
          <div
            style={{
              left: `clamp(28px, ${(previewRatio * 100).toFixed(2)}%, calc(100% - 28px))`,
            }}
            className="absolute -top-7 -translate-x-1/2 px-2 py-0.5 rounded-md bg-[#18191c]/95 border border-white/10 text-[11px] font-mono font-semibold text-white shadow-lg pointer-events-none whitespace-nowrap"
          >
            {formatPlayerTime(previewRatio * safeDuration)}
          </div>
        )}

        {/* Base Track */}
        <div
          className={`relative w-full rounded-full bg-white/20 transition-[height] duration-150 overflow-visible ${
            isBarActive ? "h-[6px]" : "h-[3.5px] group-hover/progress:h-[6px]"
          }`}
        >
          {/* Buffered Segment */}
          <div
            style={{ width: `${(bufferedRatio * 100).toFixed(2)}%` }}
            className="absolute inset-y-0 left-0 rounded-full bg-white/35 transition-[width] duration-200 pointer-events-none"
          />

          {/* Hover Ghost Cursor Tick */}
          {hoverProgressRatio !== null && (
            <div
              style={{ left: `${(hoverProgressRatio * 100).toFixed(2)}%` }}
              className="absolute -top-0.5 -bottom-0.5 w-[2px] -translate-x-1/2 bg-white/75 rounded-full pointer-events-none"
            />
          )}

          {/* Played #00AEEC Progress Fill */}
          <div
            style={{ width: `${(displayedRatio * 100).toFixed(3)}%` }}
            className="absolute inset-y-0 left-0 rounded-full bg-[#00AEEC] pointer-events-none"
          />

          {/* Bilibili Glowing Scrubber Thumb */}
          <div
            style={{ left: `${(displayedRatio * 100).toFixed(3)}%` }}
            className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-3.5 h-3.5 rounded-full bg-[#00AEEC] border-2 border-white shadow-[0_0_10px_rgba(0,174,236,0.85)] transition-transform duration-150 pointer-events-none ${
              isBarActive ? "scale-100" : "scale-0 group-hover/progress:scale-100"
            }`}
          />
        </div>
      </div>

      {/* 2. Three-Zone Bilibili Control Row */}
      <div className="h-10 flex items-center justify-between gap-3 text-white">
        {/* LEFT: Play/Pause, Next Episode, Time Counter */}
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onTogglePlay}
            aria-label={playing ? "暂停 (空格)" : "播放 (空格)"}
            title={playing ? "暂停 (空格)" : "播放 (空格)"}
            className="w-9 h-9 rounded-lg flex items-center justify-center text-white/95 hover:text-[#00AEEC] hover:bg-white/10 active:scale-95 transition"
          >
            {playing ? (
              <Pause className="w-5 h-5 fill-current" />
            ) : (
              <Play className="w-5 h-5 fill-current ml-0.5" />
            )}
          </button>

          {nextEpisode && (
            <button
              type="button"
              onClick={onPlayNextEpisode}
              aria-label={`下一集：${nextEpisode.Name}`}
              title={`下一集：${nextEpisode.Name} (快捷键 ])`}
              className="w-8 h-8 rounded-lg flex items-center justify-center text-white/90 hover:text-[#00AEEC] hover:bg-white/10 active:scale-95 transition"
            >
              <SkipForward className="w-[18px] h-[18px] fill-current" />
            </button>
          )}

          <div className="ml-1 text-xs font-mono tabular-nums tracking-tight select-none">
            <span className="text-white font-medium">{formatPlayerTime(currentTime)}</span>
            <span className="mx-1 text-white/45">/</span>
            <span className="text-white/65">{formatPlayerTime(safeDuration)}</span>
          </div>
        </div>

        {/* CENTER: Bilibili Signature Danmaku Capsule ("弹" Switch + Settings + Match/Import) */}
        <div className="hidden sm:flex items-center justify-center flex-1 max-w-md mx-2">
          <div className="flex items-center h-8 rounded-full bg-white/12 hover:bg-white/15 backdrop-blur-md border border-white/10 px-1.5 gap-0.5 w-full max-w-[360px] transition">
            {/* "弹" Switch */}
            <button
              type="button"
              onClick={() =>
                onUpdateDanmakuConfig({
                  ...danmakuConfig,
                  enabled: !danmakuConfig.enabled,
                })
              }
              title={danmakuConfig.enabled ? "关闭弹幕 (D)" : "开启弹幕 (D)"}
              className="relative h-6 px-2 rounded-full flex items-center gap-1 text-xs font-bold transition hover:bg-white/10 shrink-0"
            >
              <span
                className={`w-5 h-5 rounded-[6px] flex items-center justify-center text-[11px] font-extrabold leading-none transition ${
                  danmakuConfig.enabled
                    ? "bg-[#00AEEC] text-white shadow-[0_0_8px_rgba(0,174,236,0.55)]"
                    : "bg-white/15 text-white/50 line-through"
                }`}
              >
                弹
              </span>
            </button>

            {/* Danmaku Style & Filter Settings Popover Trigger */}
            <div
              className="relative shrink-0"
              onMouseEnter={() => openMenu("danmakuSettings")}
              onMouseLeave={() => scheduleCloseMenu("danmakuSettings")}
            >
              <button
                type="button"
                onClick={() => toggleMenuClick("danmakuSettings")}
                title="弹幕显示与屏蔽设置"
                aria-label="弹幕设置"
                className={`h-6 w-7 rounded-full flex items-center justify-center transition ${
                  activePopover === "danmakuSettings"
                    ? "text-[#00AEEC] bg-white/10"
                    : "text-white/80 hover:text-[#00AEEC] hover:bg-white/10"
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
              </button>

              {activePopover === "danmakuSettings" && (
                <div className="absolute bottom-full left-1/2 -translate-x-1/2 pb-3 z-40">
                  <div className="w-[304px] rounded-xl bg-[#18191c]/95 backdrop-blur-xl border border-white/12 p-4 shadow-2xl space-y-3.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-white">弹幕显示设置</span>
                      <span className="text-[11px] text-white/50">
                        已装填 {danmakuCount} 条
                      </span>
                    </div>

                    {/* Bilibili Block-by-Type Row */}
                    <div>
                      <div className="text-white/60 mb-1.5 text-[11px]">按类型屏蔽</div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {[
                          {
                            key: "blockTop" as const,
                            active: danmakuConfig.blockTop,
                            label: "顶部弹幕",
                          },
                          {
                            key: "blockBottom" as const,
                            active: danmakuConfig.blockBottom,
                            label: "底部弹幕",
                          },
                          {
                            key: "blockColor" as const,
                            active: danmakuConfig.blockColor,
                            label: "彩色弹幕",
                          },
                        ].map((item) => (
                          <button
                            key={item.key}
                            type="button"
                            onClick={() =>
                              onUpdateDanmakuConfig({
                                ...danmakuConfig,
                                [item.key]: !item.active,
                              })
                            }
                            className={`py-1.5 px-2 rounded-lg border text-[11px] font-medium transition ${
                              item.active
                                ? "bg-rose-500/20 border-rose-400/45 text-rose-200"
                                : "bg-white/5 border-white/10 text-white/80 hover:bg-white/12"
                            }`}
                          >
                            {item.active ? `已禁${item.label.slice(0, 2)}` : item.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Display Area */}
                    <div>
                      <div className="text-white/60 mb-1.5 text-[11px]">显示区域</div>
                      <div className="grid grid-cols-4 gap-1 bg-white/5 p-0.5 rounded-lg">
                        {(
                          [
                            [0.25, "1/4屏"],
                            [0.5, "半屏"],
                            [0.75, "3/4屏"],
                            [1.0, "满屏"],
                          ] as const
                        ).map(([area, label]) => (
                          <button
                            key={area}
                            type="button"
                            onClick={() =>
                              onUpdateDanmakuConfig({
                                ...danmakuConfig,
                                displayArea: area,
                              })
                            }
                            className={`py-1 rounded-md text-[11px] transition ${
                              danmakuConfig.displayArea === area
                                ? "bg-[#00AEEC] text-white font-semibold"
                                : "text-white/75 hover:text-white"
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Sliders: Opacity, Font Size, Speed */}
                    <div className="space-y-2.5">
                      <div className="flex items-center gap-3">
                        <span className="w-14 text-white/65 shrink-0">不透明度</span>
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
                          className="flex-1 accent-[#00AEEC] cursor-pointer"
                        />
                        <span className="w-9 text-right font-mono text-white/80">
                          {Math.round(danmakuConfig.opacity * 100)}%
                        </span>
                      </div>

                      <div className="flex items-center gap-3">
                        <span className="w-14 text-white/65 shrink-0">弹幕字号</span>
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
                          className="flex-1 accent-[#00AEEC] cursor-pointer"
                        />
                        <span className="w-9 text-right font-mono text-white/80">
                          {danmakuConfig.fontSize}px
                        </span>
                      </div>

                      <div className="flex items-center gap-3">
                        <span className="w-14 text-white/65 shrink-0">弹幕速度</span>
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
                          className="flex-1 accent-[#00AEEC] cursor-pointer"
                        />
                        <span className="w-9 text-right font-mono text-white/80">
                          {danmakuConfig.speed.toFixed(1)}x
                        </span>
                      </div>
                    </div>

                    {/* Timeline Offset */}
                    <div className="pt-2 border-t border-white/10">
                      <div className="flex items-center justify-between text-[11px] mb-1.5">
                        <span className="text-white/60">时间轴同步偏移</span>
                        <button
                          type="button"
                          onClick={onResetDanmakuOffset}
                          className="font-mono text-[#00AEEC] hover:underline"
                        >
                          {danmakuOffset > 0
                            ? `+${danmakuOffset.toFixed(1)}s`
                            : `${danmakuOffset.toFixed(1)}s`}{" "}
                          (重置)
                        </button>
                      </div>
                      <div className="grid grid-cols-4 gap-1.5">
                        {[-2, -0.5, 0.5, 2].map((step) => (
                          <button
                            key={step}
                            type="button"
                            onClick={() => onAdjustDanmakuOffset(step)}
                            className="py-1 rounded-md bg-white/10 hover:bg-white/15 text-white/85 font-mono text-[11px]"
                          >
                            {step > 0 ? `+${step}s` : `${step}s`}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="h-3.5 w-[1px] bg-white/15 mx-0.5 shrink-0" />

            {/* Danmaku Source Search / XML Import Capsule */}
            <div
              className="relative flex-1 min-w-0"
              onMouseEnter={() => openMenu("danmakuMatch")}
              onMouseLeave={() => scheduleCloseMenu("danmakuMatch")}
            >
              <button
                type="button"
                onClick={() => toggleMenuClick("danmakuMatch")}
                className="w-full h-6 px-2 rounded-full text-left text-[11px] text-white/70 hover:text-white truncate flex items-center justify-between gap-1.5"
              >
                <span className="truncate">
                  {danmakuCount > 0
                    ? `已装填 ${danmakuCount} 条弹幕 · 换源`
                    : danmakuStatus || "搜索匹配 / 导入本地弹幕…"}
                </span>
                <Search className="w-3 h-3 opacity-65 shrink-0" />
              </button>

              {activePopover === "danmakuMatch" && (
                <div className="absolute bottom-full left-1/2 -translate-x-1/2 pb-3 z-40">
                  <div className="w-80 rounded-xl bg-[#18191c]/95 backdrop-blur-xl border border-white/12 p-4 shadow-2xl space-y-3 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-white">弹幕源匹配与导入</span>
                      <button
                        type="button"
                        onClick={onImportLocalDanmaku}
                        className="px-2.5 py-1 rounded-lg bg-[#00AEEC]/20 hover:bg-[#00AEEC]/30 text-[#5fd4ff] text-[11px] font-medium flex items-center gap-1 transition"
                      >
                        <FileUp className="w-3 h-3" /> 导入 XML/JSON
                      </button>
                    </div>

                    <form onSubmit={onManualDanmakuSearch} className="flex gap-1.5">
                      <input
                        value={manualSearchText}
                        onChange={(e) => onManualSearchTextChange(e.target.value)}
                        placeholder="输入番剧/影片名搜索弹弹Play..."
                        className="flex-1 h-8 px-2.5 rounded-lg bg-black/45 border border-white/12 focus:border-[#00AEEC] text-xs text-white outline-none"
                      />
                      <button
                        type="submit"
                        disabled={searchingDanmaku}
                        className="px-3 h-8 rounded-lg bg-[#00AEEC] hover:bg-[#00b8f8] text-white text-xs font-semibold flex items-center gap-1 shrink-0 transition"
                      >
                        {searchingDanmaku ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Search className="w-3.5 h-3.5" />
                        )}
                        搜索
                      </button>
                    </form>

                    {danmakuStatus && (
                      <div className="text-[11px] text-white/60 leading-snug">
                        {danmakuStatus}
                      </div>
                    )}

                    {episodeMatches.length > 0 && (
                      <div className="max-h-44 overflow-y-auto rounded-lg bg-black/35 border border-white/10 divide-y divide-white/5">
                        {episodeMatches.slice(0, 25).map((m) => (
                          <button
                            key={m.episodeId}
                            type="button"
                            onClick={() => {
                              onSelectDanmakuMatch(m);
                              onActivePopoverChange("none");
                            }}
                            className="w-full text-left px-3 py-2 hover:bg-[#00AEEC]/20 text-xs text-white/85 hover:text-white truncate block transition"
                          >
                            {m.animeTitle} · {m.episodeTitle}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* RIGHT: Bilibili Bottom-Up Hover Menus (Episodes, Quality, Audio, Subtitle, Speed, Volume, PiP, Fullscreen) */}
        <div className="flex items-center gap-1 shrink-0 text-xs font-medium">
          {/* Episodes Anthology Menu */}
          {siblingEpisodes.length > 1 && (
            <div
              className="relative"
              onMouseEnter={() => openMenu("episodes")}
              onMouseLeave={() => scheduleCloseMenu("episodes")}
            >
              <button
                type="button"
                onClick={() => toggleMenuClick("episodes")}
                className={`h-8 px-2.5 rounded-lg flex items-center gap-1 transition ${
                  activePopover === "episodes"
                    ? "text-[#00AEEC] bg-white/10"
                    : "text-white/90 hover:text-[#00AEEC] hover:bg-white/10"
                }`}
              >
                <ListVideo className="w-3.5 h-3.5" />
                <span>选集</span>
              </button>

              {activePopover === "episodes" && (
                <div className="absolute bottom-full right-0 pb-3 z-40">
                  <div className="w-72 max-h-72 overflow-y-auto rounded-xl bg-[#18191c]/95 backdrop-blur-xl border border-white/12 p-2 shadow-2xl space-y-1">
                    <div className="px-2.5 py-1.5 text-[11px] font-bold text-white/60">
                      剧集选集 ({siblingEpisodes.length})
                    </div>
                    {siblingEpisodes.map((ep) => {
                      const current = ep.Id === itemId;
                      return (
                        <button
                          key={ep.Id}
                          type="button"
                          onClick={() => {
                            onSelectEpisode(ep);
                            onActivePopoverChange("none");
                          }}
                          className={`w-full text-left px-3 py-2 rounded-lg text-xs flex items-center justify-between gap-2 transition ${
                            current
                              ? "bg-[#00AEEC]/20 text-[#00AEEC] font-semibold"
                              : "text-white/85 hover:bg-white/10 hover:text-white"
                          }`}
                        >
                          <span className="truncate">
                            EP{ep.IndexNumber ?? ""} · {ep.Name}
                          </span>
                          {current && <span className="text-[10px] shrink-0">播放中</span>}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Stream Mode / Quality Menu */}
          <div
            className="relative"
            onMouseEnter={() => openMenu("quality")}
            onMouseLeave={() => scheduleCloseMenu("quality")}
          >
            <button
              type="button"
              onClick={() => toggleMenuClick("quality")}
              className={`h-8 px-2.5 rounded-lg flex items-center gap-1 transition ${
                activePopover === "quality"
                  ? "text-[#00AEEC] bg-white/10"
                  : "text-white/90 hover:text-[#00AEEC] hover:bg-white/10"
              }`}
            >
              <span>{qualityLabel}</span>
            </button>

            {activePopover === "quality" && (
              <div className="absolute bottom-full right-0 pb-3 z-40">
                <div className="w-60 rounded-xl bg-[#18191c]/95 backdrop-blur-xl border border-white/12 p-2 shadow-2xl space-y-1">
                  {(mpvAvailable || isMpvEngine) && onSelectEngine && (
                    <button
                      type="button"
                      onClick={() => {
                        onSelectEngine("mpv");
                        onActivePopoverChange("none");
                      }}
                      className={`w-full text-left px-3 py-2 rounded-lg transition ${
                        isMpvEngine
                          ? "bg-[#00AEEC]/20 text-[#00AEEC]"
                          : "text-white/85 hover:bg-white/10"
                      }`}
                    >
                      <div className="text-xs font-semibold flex items-center justify-between">
                        <span>MPV 内嵌硬解 (推荐)</span>
                        {isMpvEngine && <Check className="w-3.5 h-3.5" />}
                      </div>
                      <div className="text-[10px] text-white/50 mt-0.5">
                        全格式硬解 · 原生特效字幕 · 零转码
                      </div>
                    </button>
                  )}
                  {(
                    [
                      {
                        mode: "direct" as const,
                        title: "Web 原画直连 (Direct)",
                        desc: "浏览器内核原盘零损耗直连",
                      },
                      {
                        mode: "hls" as const,
                        title: "HLS 转码兼容",
                        desc: "服务端实时转码与降码率串流",
                      },
                    ]
                  ).map((opt) => {
                    const active = !isMpvEngine && streamMode === opt.mode;
                    return (
                      <button
                        key={opt.mode}
                        type="button"
                        onClick={() => {
                          if (onSelectEngine) {
                            onSelectEngine("web", opt.mode);
                          } else {
                            onSelectStreamMode(opt.mode);
                          }
                          onActivePopoverChange("none");
                        }}
                        className={`w-full text-left px-3 py-2 rounded-lg transition ${
                          active
                            ? "bg-[#00AEEC]/20 text-[#00AEEC]"
                            : "text-white/85 hover:bg-white/10"
                        }`}
                      >
                        <div className="text-xs font-semibold flex items-center justify-between">
                          <span>{opt.title}</span>
                          {active && <Check className="w-3.5 h-3.5" />}
                        </div>
                        <div className="text-[10px] text-white/50 mt-0.5">{opt.desc}</div>
                      </button>
                    );
                  })}
                  <div className="pt-1 border-t border-white/10">
                    <button
                      type="button"
                      onClick={() => {
                        onReloadStream();
                        onActivePopoverChange("none");
                      }}
                      className="w-full text-left px-3 py-1.5 rounded-lg text-[11px] text-white/70 hover:text-white hover:bg-white/10 flex items-center gap-1.5 transition"
                    >
                      <RotateCcw className="w-3 h-3" /> 重新加载当前媒体流
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Audio Track Menu */}
          {audioStreams.length > 0 && (
            <div
              className="relative"
              onMouseEnter={() => openMenu("audio")}
              onMouseLeave={() => scheduleCloseMenu("audio")}
            >
              <button
                type="button"
                onClick={() => toggleMenuClick("audio")}
                className={`h-8 px-2.5 rounded-lg flex items-center gap-1 transition ${
                  activePopover === "audio"
                    ? "text-[#00AEEC] bg-white/10"
                    : "text-white/90 hover:text-[#00AEEC] hover:bg-white/10"
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                <span>音轨</span>
              </button>

              {activePopover === "audio" && (
                <div className="absolute bottom-full right-0 pb-3 z-40">
                  <div className="w-60 max-h-64 overflow-y-auto rounded-xl bg-[#18191c]/95 backdrop-blur-xl border border-white/12 p-2 shadow-2xl space-y-1">
                    <div className="px-2.5 py-1 text-[11px] text-white/55">
                      {isMpvEngine ? "音轨选择（MPV 原画无缝切换）" : "音轨选择（切换走 HLS 混流）"}
                    </div>
                    {audioStreams.map((a) => {
                      const active = displayedAudioIdx === a.Index;
                      return (
                        <button
                          key={a.Index}
                          type="button"
                          onClick={() => {
                            onSelectAudioStream(a.Index);
                            onActivePopoverChange("none");
                          }}
                          className={`w-full text-left px-3 py-2 rounded-lg text-xs flex items-center justify-between gap-2 transition ${
                            active
                              ? "bg-[#00AEEC]/20 text-[#00AEEC] font-semibold"
                              : "text-white/85 hover:bg-white/10"
                          }`}
                        >
                          <span className="truncate">
                            {a.DisplayTitle || `${a.Language || "音轨"} (${a.Codec || ""})`}
                          </span>
                          {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Subtitle CC Menu */}
          <div
            className="relative"
            onMouseEnter={() => openMenu("subtitle")}
            onMouseLeave={() => scheduleCloseMenu("subtitle")}
          >
            <button
              type="button"
              onClick={() => toggleMenuClick("subtitle")}
              title="字幕选择与样式 (C)"
              className={`relative h-8 px-2.5 rounded-lg flex items-center gap-1 transition ${
                activePopover === "subtitle"
                  ? "text-[#00AEEC] bg-white/10"
                  : subIdx !== undefined
                    ? "text-white hover:text-[#00AEEC] hover:bg-white/10"
                    : "text-white/80 hover:text-[#00AEEC] hover:bg-white/10"
              }`}
            >
              <Captions className="w-3.5 h-3.5" />
              <span>字幕</span>
              {subIdx !== undefined && (
                <span className="w-1.5 h-1.5 rounded-full bg-[#00AEEC]" />
              )}
            </button>

            {activePopover === "subtitle" && (
              <div className="absolute bottom-full right-0 pb-3 z-40">
                <div className="w-[272px] rounded-xl bg-[#18191c]/95 backdrop-blur-xl border border-white/12 p-3 shadow-2xl space-y-2.5">
                  <div className="text-[11px] font-bold text-white/65 px-1">
                    字幕轨道 {subStreams.length > 0 ? `(${subStreams.length})` : ""}
                  </div>

                  <div className="max-h-48 overflow-y-auto space-y-1">
                    <button
                      type="button"
                      onClick={() => {
                        onSelectSubtitleStream(undefined);
                        onActivePopoverChange("none");
                      }}
                      className={`w-full text-left px-3 py-1.5 rounded-lg text-xs flex items-center justify-between transition ${
                        subIdx === undefined
                          ? "bg-[#00AEEC]/20 text-[#00AEEC] font-semibold"
                          : "text-white/80 hover:bg-white/10"
                      }`}
                    >
                      <span>关闭外挂字幕</span>
                      {subIdx === undefined && <Check className="w-3.5 h-3.5" />}
                    </button>

                    {subStreams.map((s) => {
                      const active = subIdx === s.Index;
                      const graphical = isGraphicalSubtitleCodec(s.Codec);
                      return (
                        <button
                          key={s.Index}
                          type="button"
                          onClick={() => {
                            onSelectSubtitleStream(s.Index, s);
                            onActivePopoverChange("none");
                          }}
                          className={`w-full text-left px-3 py-1.5 rounded-lg text-xs flex items-center justify-between gap-2 transition ${
                            active
                              ? "bg-[#00AEEC]/20 text-[#00AEEC] font-semibold"
                              : "text-white/85 hover:bg-white/10"
                          }`}
                        >
                          <span className="truncate">
                            {s.DisplayTitle || `${s.Language || "字幕"} (${s.Codec || ""})`}
                          </span>
                          <span className="flex items-center gap-1 shrink-0">
                            {graphical && (
                              <span
                                className={`text-[10px] px-1.5 py-0.5 rounded ${
                                  isMpvEngine
                                    ? "bg-[#00AEEC]/20 text-[#66d7ff]"
                                    : "bg-amber-500/20 text-amber-200"
                                }`}
                              >
                                {isMpvEngine ? "原生" : "烧录"}
                              </span>
                            )}
                            {active && <Check className="w-3.5 h-3.5" />}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Bilibili Subtitle Size & Sync Adjustment */}
                  {subIdx !== undefined && (isMpvEngine || !shouldBurnInSub) && (
                    <div className="pt-2 border-t border-white/10 space-y-2 text-[11px]">
                      <div>
                        <div className="text-white/55 mb-1">字幕字号</div>
                        <div className="grid grid-cols-4 gap-1 bg-white/5 p-0.5 rounded-lg">
                          {SUBTITLE_SCALES.map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() => onSubtitleScaleChange(opt.value)}
                              className={`py-1 rounded-md transition ${
                                subtitleScale === opt.value
                                  ? "bg-[#00AEEC] text-white font-semibold"
                                  : "text-white/75 hover:text-white"
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-white/55">字幕时间偏移</span>
                          <button
                            type="button"
                            onClick={() => onSubtitleOffsetChange(0)}
                            className="font-mono text-[#00AEEC] hover:underline"
                          >
                            {subtitleOffset > 0
                              ? `+${subtitleOffset.toFixed(1)}s`
                              : `${subtitleOffset.toFixed(1)}s`}{" "}
                            (重置)
                          </button>
                        </div>
                        <div className="grid grid-cols-4 gap-1">
                          {[-1, -0.5, 0.5, 1].map((step) => (
                            <button
                              key={step}
                              type="button"
                              onClick={() =>
                                onSubtitleOffsetChange(
                                  Number((subtitleOffset + step).toFixed(1))
                                )
                              }
                              className="py-1 rounded bg-white/10 hover:bg-white/15 text-white/85 font-mono"
                            >
                              {step > 0 ? `+${step}s` : `${step}s`}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Bilibili Playback Speed Vertical Menu ("倍速" at 1.0x, "1.5x" otherwise) */}
          <div
            className="relative"
            onMouseEnter={() => openMenu("speed")}
            onMouseLeave={() => scheduleCloseMenu("speed")}
          >
            <button
              type="button"
              onClick={() => toggleMenuClick("speed")}
              className={`h-8 px-2.5 rounded-lg transition ${
                activePopover === "speed" || playbackRate !== 1
                  ? "text-[#00AEEC] font-semibold hover:bg-white/10"
                  : "text-white/90 hover:text-[#00AEEC] hover:bg-white/10"
              }`}
            >
              {playbackRate === 1 ? "倍速" : `${playbackRate}x`}
            </button>

            {activePopover === "speed" && (
              <div className="absolute bottom-full left-1/2 -translate-x-1/2 pb-3 z-40">
                <div className="w-20 rounded-xl bg-[#18191c]/95 backdrop-blur-xl border border-white/12 py-1.5 shadow-2xl flex flex-col items-center">
                  {SPEED_OPTIONS.map((r) => {
                    const active = playbackRate === r;
                    return (
                      <button
                        key={r}
                        type="button"
                        onClick={() => {
                          onSelectPlaybackRate(r);
                          onActivePopoverChange("none");
                        }}
                        className={`w-full py-1.5 text-center text-xs transition ${
                          active
                            ? "text-[#00AEEC] font-bold bg-[#00AEEC]/12"
                            : "text-white/85 hover:bg-white/10 hover:text-white"
                        }`}
                      >
                        {r.toFixed(r % 1 === 0 ? 1 : r * 10 % 1 === 0 ? 1 : 2)}x
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Bilibili Vertical Hover Volume Bar */}
          <div
            className="relative"
            onMouseEnter={() => openMenu("volume")}
            onMouseLeave={() => scheduleCloseMenu("volume")}
          >
            <button
              type="button"
              onClick={onToggleMute}
              title={muted || volume === 0 ? "取消静音 (M)" : "静音 (M)"}
              aria-label={muted || volume === 0 ? "取消静音" : "静音"}
              className="w-8 h-8 rounded-lg flex items-center justify-center text-white/90 hover:text-[#00AEEC] hover:bg-white/10 transition"
            >
              {muted || volume === 0 ? (
                <VolumeX className="w-[18px] h-[18px]" />
              ) : volume < 0.5 ? (
                <Volume1 className="w-[18px] h-[18px]" />
              ) : (
                <Volume2 className="w-[18px] h-[18px]" />
              )}
            </button>

            {activePopover === "volume" && (
              <div className="absolute bottom-full left-1/2 -translate-x-1/2 pb-3 z-40">
                <div className="w-10 py-3 rounded-xl bg-[#18191c]/95 backdrop-blur-xl border border-white/12 shadow-2xl flex flex-col items-center gap-2">
                  <span className="text-[11px] font-mono font-semibold text-white/90 tabular-nums">
                    {effectiveVolPct}
                  </span>
                  <div
                    ref={volumeTrackRef}
                    onPointerDown={handleVolumePointerDown}
                    className="relative w-4 h-[88px] flex justify-center cursor-pointer select-none"
                  >
                    <div className="relative w-1 h-full rounded-full bg-white/25">
                      <div
                        style={{ height: `${effectiveVolPct}%` }}
                        className="absolute bottom-0 inset-x-0 rounded-full bg-[#00AEEC]"
                      />
                      <div
                        style={{ bottom: `calc(${effectiveVolPct}% - 5px)` }}
                        className="absolute left-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full bg-[#00AEEC] border border-white shadow"
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Picture-in-Picture */}
          {canPiP && onTogglePiP && (
            <button
              type="button"
              onClick={onTogglePiP}
              title="画中画小窗"
              aria-label="画中画"
              className="w-8 h-8 rounded-lg flex items-center justify-center text-white/90 hover:text-[#00AEEC] hover:bg-white/10 transition"
            >
              <PictureInPicture2 className="w-4 h-4" />
            </button>
          )}

          {/* Fullscreen */}
          <button
            type="button"
            onClick={onToggleFullscreen}
            title={isFullscreen ? "退出全屏 (F / 双击)" : "进入全屏 (F / 双击)"}
            aria-label={isFullscreen ? "退出全屏" : "进入全屏"}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-white/90 hover:text-[#00AEEC] hover:bg-white/10 transition"
          >
            {isFullscreen ? (
              <Minimize className="w-[18px] h-[18px]" />
            ) : (
              <Maximize className="w-[18px] h-[18px]" />
            )}
          </button>
        </div>
      </div>
    </div>
  );
});
