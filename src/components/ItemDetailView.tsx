import React, { useEffect, useState } from "react";
import {
  Check,
  Clock,
  Disc3,
  Edit3,
  Film,
  HardDrive,
  Heart,
  Image as ImageIcon,
  Loader2,
  Play,
  RefreshCw,
  SearchCheck,
  Star,
  Tv,
  User,
} from "lucide-react";
import { MediaItem, NavPage, ServerAccount } from "../types/media";
import {
  buildImageUrl,
  getEpisodes,
  getItemDetail,
  getItems,
  getSeasons,
  getSimilarItems,
  refreshItemMetadata,
  toggleFavorite,
  togglePlayed,
} from "../services/jellyfinApi";
import { MediaCard } from "./MediaCard";

interface ItemDetailViewProps {
  itemId: string;
  initialItem?: MediaItem;
  account: ServerAccount;
  proxyPort: number;
  onNavigate: (page: NavPage) => void;
  onPlayVideo: (
    item: MediaItem,
    options?: {
      preferMpv?: boolean;
      useExternal?: boolean;
      mediaSourceId?: string;
      audioStreamIndex?: number;
      subtitleStreamIndex?: number;
    }
  ) => void;
  onPlayAudio: (track: MediaItem, queue: MediaItem[]) => void;
  onOpenAdminModal: (
    mode: "edit" | "identify" | "images",
    targetItem: MediaItem,
    onSaved: () => void
  ) => void;
}

function ticksToMinutes(ticks?: number): string {
  if (!ticks) return "";
  const mins = Math.round(ticks / 10_000_000 / 60);
  if (mins < 60) return `${mins} 分钟`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
}

function formatBytes(bytes?: number): string {
  if (!bytes) return "";
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const ItemDetailView: React.FC<ItemDetailViewProps> = ({
  itemId,
  initialItem,
  account,
  proxyPort,
  onNavigate,
  onPlayVideo,
  onPlayAudio,
  onOpenAdminModal,
}) => {
  const [item, setItem] = useState<MediaItem | null>(initialItem || null);
  const [seasons, setSeasons] = useState<MediaItem[]>([]);
  const [selectedSeasonId, setSelectedSeasonId] = useState<string>("");
  const [episodes, setEpisodes] = useState<MediaItem[]>([]);
  const [childItems, setChildItems] = useState<MediaItem[]>([]); // For BoxSet or MusicAlbum
  const [similar, setSimilar] = useState<MediaItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshingMsg, setRefreshingMsg] = useState<string | null>(null);

  const [selectedSourceId, setSelectedSourceId] = useState<string>("");
  const [selectedAudioIdx, setSelectedAudioIdx] = useState<number | undefined>(undefined);
  const [selectedSubIdx, setSelectedSubIdx] = useState<number | undefined>(undefined);

  const reloadDetail = async () => {
    setLoading(true);
    try {
      const full = await getItemDetail(account, itemId);
      setItem(full);

      const firstSource = full.MediaSources?.[0];
      if (firstSource) {
        setSelectedSourceId(firstSource.Id);
        const defAudio = firstSource.MediaStreams?.find(
          (s) => s.Type === "Audio" && s.IsDefault
        ) || firstSource.MediaStreams?.find((s) => s.Type === "Audio");
        setSelectedAudioIdx(defAudio?.Index);
        const defSub = firstSource.MediaStreams?.find(
          (s) => s.Type === "Subtitle" && s.IsDefault
        ) || firstSource.MediaStreams?.find((s) => s.Type === "Subtitle");
        setSelectedSubIdx(defSub?.Index);
      }

      if (full.Type === "Series") {
        const sList = await getSeasons(account, full.Id);
        setSeasons(sList);
        const firstSeason = sList[0]?.Id || "";
        setSelectedSeasonId(firstSeason);
        const eps = await getEpisodes(account, full.Id, firstSeason || undefined);
        setEpisodes(eps);
      } else if (full.Type === "BoxSet" || full.Type === "MusicAlbum") {
        const children = await getItems(account, {
          parentId: full.Id,
          recursive: full.Type === "MusicAlbum",
          sortBy: full.Type === "MusicAlbum" ? "IndexNumber" : "ProductionYear",
          sortOrder: "Ascending",
        });
        setChildItems(children.Items);
      }

      const sim = await getSimilarItems(account, full.Id, 12);
      setSimilar(sim);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    reloadDetail();
  }, [itemId, account.id]);

  useEffect(() => {
    if (!item || item.Type !== "Series" || !selectedSeasonId) return;
    getEpisodes(account, item.Id, selectedSeasonId).then(setEpisodes);
  }, [selectedSeasonId]);

  if (loading && !item) {
    return (
      <div className="p-16 flex items-center justify-center text-slate-400 gap-2">
        <Loader2 className="w-5 h-5 animate-spin text-indigo-400" /> 正在读取媒体详情...
      </div>
    );
  }
  if (!item) return null;

  const posterUrl = buildImageUrl(account, proxyPort, item, "Primary", 600);
  const backdropUrl =
    buildImageUrl(account, proxyPort, item, "Backdrop", 1400) || posterUrl;

  const activeSource =
    item.MediaSources?.find((s) => s.Id === selectedSourceId) || item.MediaSources?.[0];
  const videoStream = activeSource?.MediaStreams?.find((s) => s.Type === "Video");
  const audioStreams = activeSource?.MediaStreams?.filter((s) => s.Type === "Audio") || [];
  const subStreams = activeSource?.MediaStreams?.filter((s) => s.Type === "Subtitle") || [];

  const isPlayableVideo = item.Type === "Movie" || item.Type === "Episode" || item.Type === "Video";
  const resumeSec = (item.UserData?.PlaybackPositionTicks || 0) / 10_000_000;

  const handleToggleFav = async () => {
    const nextVal = !item.UserData?.IsFavorite;
    await toggleFavorite(account, item.Id, nextVal);
    setItem({ ...item, UserData: { ...item.UserData, IsFavorite: nextVal } });
  };

  const handleToggleWatched = async () => {
    const nextVal = !item.UserData?.Played;
    await togglePlayed(account, item.Id, nextVal);
    setItem({ ...item, UserData: { ...item.UserData, Played: nextVal } });
  };

  const handleServerRefresh = async () => {
    setRefreshingMsg("已向服务器发送元数据扫描刷新请求...");
    try {
      await refreshItemMetadata(account, item.Id, false, false);
      setTimeout(() => setRefreshingMsg(null), 3000);
    } catch (e: any) {
      setRefreshingMsg(`刷新失败: ${e?.message || e}`);
    }
  };

  return (
    <div className="pb-28 animate-fade-in">
      {/* Backdrop Hero Header */}
      <div className="relative min-h-[380px] p-6 sm:p-8 flex items-end border-b border-white/[0.06]">
        {backdropUrl && (
          <img
            src={backdropUrl}
            alt={item.Name}
            className="absolute inset-0 w-full h-full object-cover opacity-30 blur-[2px]"
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-[#0f1117] via-[#0f1117]/80 to-[#0f1117]/30" />

        <div className="relative z-10 flex flex-col md:flex-row gap-7 items-start md:items-end w-full max-w-6xl">
          {/* Poster */}
          <div
            className={`${
              item.Type === "MusicAlbum" ? "w-48 h-48" : "w-44 sm:w-52 aspect-[2/3]"
            } rounded-2xl overflow-hidden bg-[#1a1f2e] border border-white/15 shadow-2xl shrink-0`}
          >
            {posterUrl ? (
              <img src={posterUrl} alt={item.Name} className="w-full h-full object-cover" />
            ) : (
              <div className="w-full h-full flex items-center justify-center">
                <Film className="w-12 h-12 text-slate-600" />
              </div>
            )}
          </div>

          {/* Info & Primary Actions */}
          <div className="flex-1 space-y-3.5 min-w-0">
            {item.SeriesName && (
              <button
                onClick={() =>
                  item.SeriesId && onNavigate({ kind: "item", itemId: item.SeriesId })
                }
                className="text-xs font-semibold text-indigo-300 hover:underline"
              >
                {item.SeriesName} · 第 {item.ParentIndexNumber ?? 1} 季 第 {item.IndexNumber ?? 1} 集
              </button>
            )}

            <h1 className="text-2xl sm:text-4xl font-bold text-white tracking-tight">
              {item.Name}
            </h1>
            {item.OriginalTitle && item.OriginalTitle !== item.Name && (
              <div className="text-sm text-slate-400">{item.OriginalTitle}</div>
            )}

            {/* Metadata Chips */}
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
              {item.CommunityRating && (
                <span className="flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/20 text-amber-300 font-semibold">
                  <Star className="w-3.5 h-3.5 fill-amber-300" />
                  {item.CommunityRating.toFixed(1)}
                </span>
              )}
              {item.ProductionYear && (
                <span className="px-2 py-0.5 rounded-md bg-white/[0.07]">{item.ProductionYear}</span>
              )}
              {item.OfficialRating && (
                <span className="px-2 py-0.5 rounded-md border border-white/15 font-medium">
                  {item.OfficialRating}
                </span>
              )}
              {item.RunTimeTicks && (
                <span className="flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/[0.07]">
                  <Clock className="w-3 h-3" />
                  {ticksToMinutes(item.RunTimeTicks)}
                </span>
              )}
              {videoStream?.Width && (
                <span className="px-2 py-0.5 rounded-md bg-indigo-500/20 text-indigo-200 font-semibold uppercase">
                  {videoStream.Width >= 3800
                    ? "4K UHD"
                    : videoStream.Width >= 1900
                      ? "1080P"
                      : `${videoStream.Height}P`}{" "}
                  · {videoStream.Codec}
                </span>
              )}
              {videoStream?.VideoRange && videoStream.VideoRange !== "SDR" && (
                <span className="px-2 py-0.5 rounded-md bg-amber-500/20 text-amber-200 font-semibold">
                  {videoStream.VideoRangeType || videoStream.VideoRange}
                </span>
              )}
            </div>

            {item.Genres && item.Genres.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {item.Genres.map((g) => (
                  <span
                    key={g}
                    className="text-[11px] px-2.5 py-0.5 rounded-full bg-white/[0.05] text-slate-300 border border-white/[0.06]"
                  >
                    {g}
                  </span>
                ))}
              </div>
            )}

            {item.Overview && (
              <p className="text-sm text-slate-300 leading-relaxed max-w-3xl line-clamp-4">
                {item.Overview}
              </p>
            )}

            {/* Action Buttons */}
            <div className="flex flex-wrap items-center gap-2.5 pt-2">
              {isPlayableVideo && (
                <>
                  <button
                    onClick={() =>
                      onPlayVideo(item, {
                        preferMpv: false,
                        mediaSourceId: activeSource?.Id,
                        audioStreamIndex: selectedAudioIdx,
                        subtitleStreamIndex: selectedSubIdx,
                      })
                    }
                    className="px-5 py-2.5 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white font-semibold text-sm flex items-center gap-2 shadow-lg shadow-indigo-950/60 transition"
                  >
                    <Play className="w-4 h-4 fill-white" />
                    {resumeSec > 15
                      ? `继续播放 (${Math.floor(resumeSec / 60)}:${String(
                          Math.floor(resumeSec % 60)
                        ).padStart(2, "0")})`
                      : "内置播放器播放"}
                  </button>

                  <button
                    onClick={() =>
                      onPlayVideo(item, {
                        preferMpv: true,
                        mediaSourceId: activeSource?.Id,
                        audioStreamIndex: selectedAudioIdx,
                        subtitleStreamIndex: selectedSubIdx,
                      })
                    }
                    className="px-4 py-2.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/30 text-amber-200 font-medium text-sm flex items-center gap-2 transition"
                    title="调用本地 MPV 播放器并通过 Windows 命名管道自动回传播放进度"
                  >
                    <Tv className="w-4 h-4 text-amber-300" />
                    调用 MPV 播放
                  </button>
                </>
              )}

              {item.Type === "Series" && episodes.length > 0 && (
                <button
                  onClick={() => {
                    const targetEp =
                      episodes.find((e) => !e.UserData?.Played) || episodes[0];
                    onPlayVideo(targetEp, { preferMpv: false });
                  }}
                  className="px-5 py-2.5 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white font-semibold text-sm flex items-center gap-2 shadow-lg transition"
                >
                  <Play className="w-4 h-4 fill-white" />
                  播放剧集
                </button>
              )}

              {item.Type === "MusicAlbum" && childItems.length > 0 && (
                <button
                  onClick={() => onPlayAudio(childItems[0], childItems)}
                  className="px-5 py-2.5 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white font-semibold text-sm flex items-center gap-2 shadow-lg transition"
                >
                  <Disc3 className="w-4 h-4" />
                  播放整张专辑
                </button>
              )}

              <button
                onClick={handleToggleFav}
                className={`p-2.5 rounded-xl border transition ${
                  item.UserData?.IsFavorite
                    ? "bg-rose-500/20 border-rose-400/40 text-rose-300"
                    : "bg-white/[0.06] border-white/10 text-slate-300 hover:bg-white/[0.12]"
                }`}
                title="收藏 / 取消收藏"
              >
                <Heart
                  className={`w-4 h-4 ${item.UserData?.IsFavorite ? "fill-rose-400" : ""}`}
                />
              </button>

              <button
                onClick={handleToggleWatched}
                className={`p-2.5 rounded-xl border transition ${
                  item.UserData?.Played
                    ? "bg-emerald-500/20 border-emerald-400/40 text-emerald-300"
                    : "bg-white/[0.06] border-white/10 text-slate-300 hover:bg-white/[0.12]"
                }`}
                title="标记为已观看 / 未观看"
              >
                <Check className="w-4 h-4" />
              </button>

              {/* Metadata & Scraping Admin Tools */}
              {account.isAdmin && (
                <div className="flex items-center gap-1.5 ml-1 pl-2.5 border-l border-white/10">
                  <button
                    onClick={() => onOpenAdminModal("edit", item, reloadDetail)}
                    className="px-3 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-xs text-slate-200 flex items-center gap-1.5 transition"
                    title="修改标题、简介、评分、标签与年份"
                  >
                    <Edit3 className="w-3.5 h-3.5 text-indigo-300" /> 编辑元数据
                  </button>
                  <button
                    onClick={() => onOpenAdminModal("identify", item, reloadDetail)}
                    className="px-3 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-xs text-slate-200 flex items-center gap-1.5 transition"
                    title="远程匹配刮削 TMDB / Bangumi 等元数据"
                  >
                    <SearchCheck className="w-3.5 h-3.5 text-emerald-300" /> 识别刮削
                  </button>
                  <button
                    onClick={() => onOpenAdminModal("images", item, reloadDetail)}
                    className="px-3 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-xs text-slate-200 flex items-center gap-1.5 transition"
                    title="更换海报、背景图或上传本地图片"
                  >
                    <ImageIcon className="w-3.5 h-3.5 text-amber-300" /> 海报管理
                  </button>
                  <button
                    onClick={handleServerRefresh}
                    className="p-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-slate-300 transition"
                    title="重新扫描刷新此条目元数据"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>

            {refreshingMsg && (
              <div className="text-xs text-indigo-300 pt-1">{refreshingMsg}</div>
            )}
          </div>
        </div>
      </div>

      <div className="p-6 sm:px-8 space-y-8 max-w-7xl">
        {/* Stream Selection & Media Technical Specs */}
        {isPlayableVideo && activeSource && (
          <section className="rounded-2xl bg-[#151824] border border-white/[0.06] p-4 grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">媒体版本 / 文件源</label>
              <select
                value={selectedSourceId}
                onChange={(e) => setSelectedSourceId(e.target.value)}
                className="w-full h-9 px-2.5 rounded-lg bg-[#0f1117] border border-white/10 text-xs text-slate-200 outline-none"
              >
                {(item.MediaSources || []).map((ms) => (
                  <option key={ms.Id} value={ms.Id}>
                    {ms.Name || ms.Container || ms.Id} ({formatBytes(ms.Size)})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] text-slate-400 mb-1">默认音轨</label>
              <select
                value={selectedAudioIdx ?? ""}
                onChange={(e) =>
                  setSelectedAudioIdx(e.target.value ? Number(e.target.value) : undefined)
                }
                className="w-full h-9 px-2.5 rounded-lg bg-[#0f1117] border border-white/10 text-xs text-slate-200 outline-none"
              >
                {audioStreams.map((a) => (
                  <option key={a.Index} value={a.Index}>
                    {a.DisplayTitle || `${a.Language || "Audio"} (${a.Codec})`}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] text-slate-400 mb-1">外挂 / 内封字幕</label>
              <select
                value={selectedSubIdx ?? -1}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setSelectedSubIdx(v >= 0 ? v : undefined);
                }}
                className="w-full h-9 px-2.5 rounded-lg bg-[#0f1117] border border-white/10 text-xs text-slate-200 outline-none"
              >
                <option value={-1}>关闭字幕</option>
                {subStreams.map((s) => (
                  <option key={s.Index} value={s.Index}>
                    {s.DisplayTitle || `${s.Language || "Sub"} (${s.Codec})`}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col justify-center text-xs text-slate-400 space-y-1">
              <div className="flex items-center gap-1.5 text-slate-300 truncate">
                <HardDrive className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                <span>
                  {activeSource.Container?.toUpperCase()} · {formatBytes(activeSource.Size)}
                  {activeSource.Bitrate
                    ? ` · ${(activeSource.Bitrate / 1_000_000).toFixed(1)} Mbps`
                    : ""}
                </span>
              </div>
              {activeSource.Path && (
                <div className="text-[11px] text-slate-500 truncate" title={activeSource.Path}>
                  {activeSource.Path}
                </div>
              )}
            </div>
          </section>
        )}

        {/* TV Series Seasons & Episodes */}
        {item.Type === "Series" && (
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-bold text-slate-100">分季与剧集选集</h2>
              <div className="flex flex-wrap gap-1.5">
                {seasons.map((s) => (
                  <button
                    key={s.Id}
                    onClick={() => setSelectedSeasonId(s.Id)}
                    className={`px-3.5 py-1.5 rounded-xl text-xs font-medium transition ${
                      selectedSeasonId === s.Id
                        ? "bg-indigo-500 text-white shadow"
                        : "bg-white/[0.06] text-slate-300 hover:bg-white/[0.12]"
                    }`}
                  >
                    {s.Name}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {episodes.map((ep) => {
                const epThumb =
                  buildImageUrl(account, proxyPort, ep, "Primary", 420) || posterUrl;
                const epPct = ep.UserData?.PlayedPercentage || 0;
                return (
                  <div
                    key={ep.Id}
                    className="group flex gap-3.5 p-3 rounded-2xl bg-[#161925] hover:bg-[#1c2030] border border-white/[0.06] hover:border-indigo-400/30 transition"
                  >
                    <div
                      onClick={() => onPlayVideo(ep, { preferMpv: false })}
                      className="relative w-36 sm:w-44 aspect-video rounded-xl overflow-hidden bg-slate-800 shrink-0 cursor-pointer"
                    >
                      {epThumb && (
                        <img
                          src={epThumb}
                          alt={ep.Name}
                          className="w-full h-full object-cover group-hover:scale-105 transition"
                        />
                      )}
                      <div className="absolute inset-0 bg-black/35 opacity-0 group-hover:opacity-100 flex items-center justify-center transition">
                        <Play className="w-7 h-7 text-white fill-white" />
                      </div>
                      {epPct > 0 && (
                        <div className="absolute bottom-0 inset-x-0 h-1 bg-black/60">
                          <div
                            className="h-full bg-indigo-400"
                            style={{ width: `${Math.min(100, epPct)}%` }}
                          />
                        </div>
                      )}
                    </div>

                    <div className="flex-1 min-w-0 flex flex-col justify-between">
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <button
                            onClick={() =>
                              onNavigate({ kind: "item", itemId: ep.Id, initialItem: ep })
                            }
                            className="text-sm font-semibold text-slate-100 hover:text-indigo-300 text-left truncate"
                          >
                            {ep.IndexNumber ? `${ep.IndexNumber}. ` : ""}
                            {ep.Name}
                          </button>
                          {ep.UserData?.Played && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 shrink-0">
                              已看
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-400 line-clamp-2 mt-1">
                          {ep.Overview || "暂无单集简介"}
                        </p>
                      </div>

                      <div className="flex items-center justify-between pt-2 text-[11px] text-slate-500">
                        <span>{ticksToMinutes(ep.RunTimeTicks)}</span>
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => onPlayVideo(ep, { preferMpv: false })}
                            className="text-indigo-300 hover:text-indigo-200 font-medium"
                          >
                            内置播放
                          </button>
                          <button
                            onClick={() => onPlayVideo(ep, { preferMpv: true })}
                            className="text-amber-300 hover:text-amber-200 font-medium"
                          >
                            MPV
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Music Album Tracklist */}
        {item.Type === "MusicAlbum" && childItems.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-lg font-bold text-slate-100">专辑曲目 ({childItems.length})</h2>
            <div className="rounded-2xl bg-[#161925] border border-white/[0.06] divide-y divide-white/[0.05]">
              {childItems.map((track, idx) => (
                <div
                  key={track.Id}
                  onClick={() => onPlayAudio(track, childItems)}
                  className="flex items-center justify-between px-4 py-3 hover:bg-white/[0.04] cursor-pointer transition"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <span className="w-6 text-xs text-slate-500 font-mono text-right">
                      {track.IndexNumber ?? idx + 1}
                    </span>
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-100 truncate">
                        {track.Name}
                      </div>
                      <div className="text-xs text-slate-400 truncate">
                        {track.Artists?.join(" / ") || item.AlbumArtist}
                      </div>
                    </div>
                  </div>
                  <span className="text-xs text-slate-400 font-mono">
                    {ticksToMinutes(track.RunTimeTicks) || "03:45"}
                  </span>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* BoxSet Items */}
        {item.Type === "BoxSet" && childItems.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-lg font-bold text-slate-100">合集收录影片 ({childItems.length})</h2>
            <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-4">
              {childItems.map((ci) => (
                <MediaCard
                  key={ci.Id}
                  item={ci}
                  account={account}
                  proxyPort={proxyPort}
                  onClick={(it) => onNavigate({ kind: "item", itemId: it.Id, initialItem: it })}
                />
              ))}
            </div>
          </section>
        )}

        {/* Cast & Crew */}
        {item.People && item.People.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-base font-semibold text-slate-100">演职员表</h2>
            <div className="flex gap-3.5 overflow-x-auto pb-2">
              {item.People.slice(0, 18).map((p) => {
                const pImg = p.PrimaryImageTag
                  ? proxyPort > 0
                    ? `http://127.0.0.1:${proxyPort}/proxy/${account.id}/Items/${p.Id}/Images/Primary?maxWidth=240&tag=${p.PrimaryImageTag}`
                    : `${account.serverUrl}/Items/${p.Id}/Images/Primary?maxWidth=240&api_key=${account.accessToken}`
                  : null;
                return (
                  <button
                    key={`${p.Id}-${p.Role}`}
                    onClick={() =>
                      onNavigate({ kind: "person", personId: p.Id, personName: p.Name })
                    }
                    className="w-28 shrink-0 text-left group"
                  >
                    <div className="w-28 h-28 rounded-2xl overflow-hidden bg-[#1a1f2e] border border-white/[0.07] group-hover:border-indigo-400/50 flex items-center justify-center mb-2">
                      {pImg ? (
                        <img src={pImg} alt={p.Name} className="w-full h-full object-cover" />
                      ) : (
                        <User className="w-9 h-9 text-slate-500" />
                      )}
                    </div>
                    <div className="text-xs font-medium text-slate-200 truncate group-hover:text-indigo-300">
                      {p.Name}
                    </div>
                    <div className="text-[11px] text-slate-500 truncate">
                      {p.Role || p.Type}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* Similar Recommendations */}
        {similar.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-base font-semibold text-slate-100">相似推荐</h2>
            <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-4">
              {similar.map((sim) => (
                <MediaCard
                  key={sim.Id}
                  item={sim}
                  account={account}
                  proxyPort={proxyPort}
                  onClick={(it) => onNavigate({ kind: "item", itemId: it.Id, initialItem: it })}
                />
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
};
