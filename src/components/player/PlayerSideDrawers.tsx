import React from "react";
import { Captions, FileUp, Languages, Loader2, Search } from "lucide-react";
import type {
  DanmakuConfig,
  DanmakuEpisodeMatch,
  MediaItem,
  MediaStream,
} from "../../types/media";
import { isGraphicalSubtitleCodec } from "../../services/jellyfinApi";

interface PlayerSideDrawersProps {
  sideDrawer: "none" | "danmaku" | "streams" | "episodes";
  itemId: string;
  danmakuConfig: DanmakuConfig;
  onUpdateDanmakuConfig: (next: DanmakuConfig) => void;
  danmakuOffset: number;
  onAdjustDanmakuOffset: (step: number) => void;
  manualSearchText: string;
  onManualSearchTextChange: (text: string) => void;
  onManualDanmakuSearch: (e: React.FormEvent) => void;
  searchingDanmaku: boolean;
  episodeMatches: DanmakuEpisodeMatch[];
  onSelectDanmakuMatch: (match: DanmakuEpisodeMatch) => void;
  onImportLocalDanmaku: () => void;
  playbackRate: number;
  onSelectPlaybackRate: (rate: number) => void;
  audioStreams: MediaStream[];
  displayedAudioIdx: number | undefined;
  onSelectAudioStream: (index: number) => void;
  subStreams: MediaStream[];
  subIdx: number | undefined;
  onSelectSubtitleStream: (index: number | undefined, stream?: MediaStream) => void;
  siblingEpisodes: MediaItem[];
  onSelectEpisode: (episode: MediaItem) => void;
}

export const PlayerSideDrawers: React.FC<PlayerSideDrawersProps> = React.memo(
  ({
    sideDrawer,
    itemId,
    danmakuConfig,
    onUpdateDanmakuConfig,
    danmakuOffset,
    onAdjustDanmakuOffset,
    manualSearchText,
    onManualSearchTextChange,
    onManualDanmakuSearch,
    searchingDanmaku,
    episodeMatches,
    onSelectDanmakuMatch,
    onImportLocalDanmaku,
    playbackRate,
    onSelectPlaybackRate,
    audioStreams,
    displayedAudioIdx,
    onSelectAudioStream,
    subStreams,
    subIdx,
    onSelectSubtitleStream,
    siblingEpisodes,
    onSelectEpisode,
  }) => {
    if (sideDrawer === "none") return null;

    return (
      <div
        onClick={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
        className="absolute top-16 bottom-24 right-4 w-88 max-w-[360px] rounded-2xl bg-[#131722]/95 backdrop-blur-xl border border-white/15 p-4 overflow-y-auto space-y-4 z-30 shadow-2xl"
      >
        {sideDrawer === "danmaku" && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">弹幕匹配与渲染设置</h3>
              <button
                type="button"
                onClick={onImportLocalDanmaku}
                className="px-2.5 py-1 rounded-lg bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-200 text-xs flex items-center gap-1"
              >
                <FileUp className="w-3.5 h-3.5" /> 导入 XML/JSON
              </button>
            </div>

            <form onSubmit={onManualDanmakuSearch} className="flex gap-1.5">
              <input
                value={manualSearchText}
                onChange={(e) => onManualSearchTextChange(e.target.value)}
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
                    type="button"
                    onClick={() => onSelectDanmakuMatch(m)}
                    className="w-full text-left px-3 py-1.5 hover:bg-indigo-500/20 text-xs text-slate-200 truncate block"
                  >
                    {m.animeTitle} - {m.episodeTitle}
                  </button>
                ))}
              </div>
            )}

            <div className="space-y-1">
              <div className="flex justify-between text-xs text-slate-300">
                <span>时间轴偏移</span>
                <span className="font-mono text-indigo-300">
                  {danmakuOffset > 0
                    ? `+${danmakuOffset.toFixed(1)}s`
                    : `${danmakuOffset.toFixed(1)}s`}
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1.5 text-xs">
                {[-2, -0.5, 0.5, 2].map((step) => (
                  <button
                    key={step}
                    type="button"
                    onClick={() => onAdjustDanmakuOffset(step)}
                    className="py-1 rounded bg-white/10 hover:bg-white/15 text-slate-200"
                  >
                    {step > 0 ? `+${step}s` : `${step}s`}
                  </button>
                ))}
              </div>
            </div>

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
                      type="button"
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
                    type="button"
                    onClick={() => onSelectPlaybackRate(r)}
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
                      type="button"
                      onClick={() => onSelectAudioStream(a.Index)}
                      className={`w-full text-left px-3 py-2 rounded-lg ${
                        displayedAudioIdx === a.Index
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
                  type="button"
                  onClick={() => onSelectSubtitleStream(undefined)}
                  className={`w-full text-left px-3 py-2 rounded-lg ${
                    subIdx === undefined
                      ? "bg-indigo-500/25 text-indigo-200"
                      : "bg-white/5 text-slate-300"
                  }`}
                >
                  关闭外挂字幕
                </button>
                {subStreams.map((s) => {
                  const graphical = isGraphicalSubtitleCodec(s.Codec);
                  return (
                    <button
                      key={s.Index}
                      type="button"
                      onClick={() => onSelectSubtitleStream(s.Index, s)}
                      className={`w-full text-left px-3 py-2 rounded-lg ${
                        subIdx === s.Index
                          ? "bg-indigo-500/25 text-indigo-200"
                          : "bg-white/5 text-slate-300 hover:bg-white/10"
                      }`}
                    >
                      <span>{s.DisplayTitle || `${s.Language} (${s.Codec})`}</span>
                      {graphical && (
                        <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-200">
                          图形烧录
                        </span>
                      )}
                    </button>
                  );
                })}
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
                type="button"
                onClick={() => onSelectEpisode(ep)}
                className={`w-full text-left px-3 py-2 rounded-xl text-xs transition ${
                  ep.Id === itemId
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
    );
  }
);
