import React, { useEffect, useRef, useState } from "react";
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
import {
  MediaItem,
  NavPage,
  PlayerConfig,
  ServerAccount,
  UiConfig,
  VideoLaunchOptions,
} from "../types/media";
import {
  buildImageUrl,
  getEpisodes,
  getItemDetail,
  getItems,
  getSeasons,
  getSimilarItems,
  pickPreferredMediaStream,
  refreshItemMetadata,
  resolveDefaultSubtitleStream,
  toggleFavorite,
  togglePlayed,
} from "../services/jellyfinApi";
import { MediaCard } from "./MediaCard";
import { gridColsByDensity } from "./LibraryViews";

interface ItemDetailViewProps {
  itemId: string;
  initialItem?: MediaItem;
  account: ServerAccount;
  proxyPort: number;
  posterDensity: UiConfig["posterDensity"];
  playerConfig?: PlayerConfig;
  onNavigate: (page: NavPage) => void;
  onPlayVideo: (item: MediaItem, options?: VideoLaunchOptions) => void;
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

/** 剧照缺失时浏览器会画破图图标，隐藏后由渐变遮罩兜底 */
function hideBrokenImage(e: React.SyntheticEvent<HTMLImageElement>) {
  e.currentTarget.style.display = "none";
}

/** 详情页切条目时 backdrop 的 <img> 会被复用，上一次的 display:none 会粘住，加载成功后复位 */
function restoreImage(e: React.SyntheticEvent<HTMLImageElement>) {
  if (e.currentTarget.style.display === "none") e.currentTarget.style.display = "";
}

function CastAvatar({ src, name }: { src: string | null; name: string }) {
  const [failed, setFailed] = useState(false);
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();

  if (src && !failed) {
    return (
      <img
        src={src}
        alt={name}
        onError={() => setFailed(true)}
        className="w-full h-full object-cover group-hover:scale-105 transition duration-300"
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      className="w-full h-full flex items-center justify-center bg-gradient-to-br from-accent/15 via-app-subtle to-app-elevated text-ink-secondary text-lg font-semibold"
    >
      {initials || <User className="w-9 h-9 text-ink-muted" />}
    </span>
  );
}

export const ItemDetailView: React.FC<ItemDetailViewProps> = ({
  itemId,
  initialItem,
  account,
  proxyPort,
  posterDensity,
  playerConfig,
  onNavigate,
  onPlayVideo,
  onPlayAudio,
  onOpenAdminModal,
}) => {
  const [item, setItem] = useState<MediaItem | null>(initialItem || null);
  const [seasons, setSeasons] = useState<MediaItem[]>([]);
  const [selectedSeasonId, setSelectedSeasonId] = useState<string>("");
  const [episodes, setEpisodes] = useState<MediaItem[]>([]);
  /** 切季时清空旧列表并显示占位：否则响应回来前点播放会播上一季的某一集 */
  const [episodesLoading, setEpisodesLoading] = useState(false);
  const [childItems, setChildItems] = useState<MediaItem[]>([]);
  const [similar, setSimilar] = useState<MediaItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshingMsg, setRefreshingMsg] = useState<string | null>(null);
  /** 海报 404 时切到图标占位，避免出现浏览器「裂图」图标 */
  const [posterError, setPosterError] = useState(false);
  const requestIdRef = useRef(0);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 记录已拉取剧集的季 Id，避免 reloadDetail 取完首季后 effect 再重复请求一次 */
  const loadedSeasonRef = useRef<string | null>(null);

  const [selectedSourceId, setSelectedSourceId] = useState<string>("");
  const [selectedAudioIdx, setSelectedAudioIdx] = useState<number | undefined>(undefined);
  const [selectedSubIdx, setSelectedSubIdx] = useState<number | null | undefined>(undefined);

  // 换条目时海报重新尝试加载（上一次的 404 不该影响新条目）
  useEffect(() => {
    setPosterError(false);
  }, [itemId]);

  const reloadDetail = async () => {
    const requestId = ++requestIdRef.current;
    setLoading(true);
    setDetailError(null);
    try {
      const full = await getItemDetail(account, itemId);
      if (requestId !== requestIdRef.current) return;
      setItem(full);

      const firstSource = full.MediaSources?.[0];
      if (firstSource) {
        setSelectedSourceId(firstSource.Id);
        const aList = firstSource.MediaStreams?.filter((s) => s.Type === "Audio") || [];
        const sListStreams = firstSource.MediaStreams?.filter((s) => s.Type === "Subtitle") || [];
        const defAudio =
          pickPreferredMediaStream(aList, playerConfig?.defaultAudioLang) ||
          aList.find((s) => s.IsDefault) ||
          aList[0];
        setSelectedAudioIdx(defAudio?.Index);
        const defSub = resolveDefaultSubtitleStream(
          sListStreams,
          playerConfig?.defaultSubtitleLang
        );
        setSelectedSubIdx(defSub ? defSub.Index : null);
      }

      if (full.Type === "Series") {
        const sList = await getSeasons(account, full.Id);
        if (requestId !== requestIdRef.current) return;
        setSeasons(sList);
        const firstSeason = sList[0]?.Id || "";
        setSelectedSeasonId(firstSeason);
        const eps = await getEpisodes(account, full.Id, firstSeason || undefined);
        if (requestId !== requestIdRef.current) return;
        setEpisodes(eps);
        loadedSeasonRef.current = firstSeason;
      } else if (full.Type === "BoxSet" || full.Type === "MusicAlbum") {
        const children = await getItems(account, {
          parentId: full.Id,
          recursive: full.Type === "MusicAlbum",
          sortBy: full.Type === "MusicAlbum" ? "IndexNumber" : "ProductionYear",
          sortOrder: "Ascending",
        });
        if (requestId !== requestIdRef.current) return;
        setChildItems(children.Items);
      } else {
        setSeasons([]);
        setEpisodes([]);
        setChildItems([]);
      }

      const sim = await getSimilarItems(account, full.Id, 12);
      if (requestId === requestIdRef.current) setSimilar(sim);
    } catch (error) {
      if (requestId === requestIdRef.current) {
        console.error("Failed to load item detail", error);
        setDetailError(
          `读取媒体详情失败：${error instanceof Error ? error.message : String(error)}`
        );
      }
    } finally {
      if (requestId === requestIdRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    setItem(initialItem || null);
    void reloadDetail();
    return () => {
      requestIdRef.current += 1;
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    };
  }, [itemId, account.id]);

  useEffect(() => {
    if (!item || item.Type !== "Series" || !selectedSeasonId) return;
    if (loadedSeasonRef.current === selectedSeasonId) {
      // 上一轮请求被切走打断时 loading 会停在 true，这里复位一次（值为 false 时 React 会跳过重渲染）
      setEpisodesLoading(false);
      return;
    }
    let cancelled = false;
    setEpisodesError(null);
    setEpisodesLoading(true);
    // 换季时先清空：旧季的卡片留在屏幕上时点播放，会播成上一季的某一集
    setEpisodes([]);
    getEpisodes(account, item.Id, selectedSeasonId)
      .then((result) => {
        if (cancelled) return;
        loadedSeasonRef.current = selectedSeasonId;
        setEpisodes(result);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        console.error("Failed to load season episodes", error);
        setEpisodes([]);
        setEpisodesError(
          `读取剧集列表失败：${error instanceof Error ? error.message : String(error)}`
        );
      })
      .finally(() => {
        if (!cancelled) setEpisodesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedSeasonId, item?.Id, account.id]);

  const [favBusy, setFavBusy] = useState(false);
  const [watchedBusy, setWatchedBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [episodesError, setEpisodesError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);

  if (loading && !item) {
    return (
      <div className="p-16 flex items-center justify-center text-ink-secondary gap-2">
        <Loader2 className="w-5 h-5 animate-spin text-accent" /> 正在读取媒体详情...
      </div>
    );
  }
  if (!item) {
    if (detailError) {
      return (
        <div className="p-16 flex flex-col items-center gap-3 text-center">
          <div role="alert" className="text-sm text-status-danger font-medium">
            {detailError}
          </div>
          <button
            type="button"
            onClick={() => void reloadDetail()}
            className="px-4 py-2 rounded-full bg-accent text-white text-sm font-semibold shadow-glow hover:opacity-95 active:scale-95 transition"
          >
            重试加载
          </button>
        </div>
      );
    }
    return null;
  }

  const posterUrl = buildImageUrl(account, proxyPort, item, "Primary", 600);
  const backdropUrl =
    buildImageUrl(account, proxyPort, item, "Backdrop", 1400) || posterUrl;

  const activeSource =
    item.MediaSources?.find((s) => s.Id === selectedSourceId) || item.MediaSources?.[0];
  const videoStream = activeSource?.MediaStreams?.find((s) => s.Type === "Video");
  const audioStreams = activeSource?.MediaStreams?.filter((s) => s.Type === "Audio") || [];
  const subStreams = activeSource?.MediaStreams?.filter((s) => s.Type === "Subtitle") || [];

  // 切换媒体版本后旧的音轨/字幕索引可能在新源里不存在，提交前必须校验
  const effectiveAudioIdx = audioStreams.some((s) => s.Index === selectedAudioIdx)
    ? selectedAudioIdx
    : undefined;
  const displayedAudioIdx =
    effectiveAudioIdx ??
    audioStreams.find((stream) => stream.IsDefault)?.Index ??
    audioStreams[0]?.Index;
  const effectiveSubIdx: number | null =
    selectedSubIdx !== null &&
    selectedSubIdx !== undefined &&
    subStreams.some((s) => s.Index === selectedSubIdx)
      ? selectedSubIdx
      : null;

  const handleSelectSource = (sourceId: string) => {
    setSelectedSourceId(sourceId);
    const next = item.MediaSources?.find((s) => s.Id === sourceId);
    const aList = next?.MediaStreams?.filter((s) => s.Type === "Audio") || [];
    const sList = next?.MediaStreams?.filter((s) => s.Type === "Subtitle") || [];
    const nextAudio =
      pickPreferredMediaStream(aList, playerConfig?.defaultAudioLang) ||
      aList.find((s) => s.IsDefault) ||
      aList[0];
    const nextSub = resolveDefaultSubtitleStream(sList, playerConfig?.defaultSubtitleLang);
    setSelectedAudioIdx(nextAudio?.Index);
    setSelectedSubIdx(nextSub ? nextSub.Index : null);
  };

  const isPlayableVideo =
    item.Type === "Movie" || item.Type === "Episode" || item.Type === "Video";
  const resumeSec = (item.UserData?.PlaybackPositionTicks || 0) / 10_000_000;

  const handleToggleFav = async () => {
    if (favBusy) return;
    const nextVal = !item.UserData?.IsFavorite;
    setFavBusy(true);
    setActionError(null);
    try {
      await toggleFavorite(account, item.Id, nextVal);
      setItem({ ...item, UserData: { ...item.UserData, IsFavorite: nextVal } });
    } catch (e: unknown) {
      setActionError(`更新收藏状态失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setFavBusy(false);
    }
  };

  const handleToggleWatched = async () => {
    if (watchedBusy) return;
    const nextVal = !item.UserData?.Played;
    setWatchedBusy(true);
    setActionError(null);
    try {
      await togglePlayed(account, item.Id, nextVal);
      setItem({ ...item, UserData: { ...item.UserData, Played: nextVal } });
    } catch (e: unknown) {
      setActionError(`更新观看状态失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setWatchedBusy(false);
    }
  };

  const handleServerRefresh = async () => {
    setRefreshingMsg("已向服务器发送元数据扫描刷新请求...");
    try {
      await refreshItemMetadata(account, item.Id, false, false);
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = setTimeout(() => {
        setRefreshingMsg(null);
        refreshTimerRef.current = null;
      }, 3000);
    } catch (e: unknown) {
      setRefreshingMsg(`刷新失败: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return (
    <div className="pb-28 animate-fade-in">
      {/* Seamless Day/Night Atmospheric Backdrop Hero */}
      <div className="relative min-h-[390px] py-6 sm:py-10 flex items-end overflow-hidden">
        {backdropUrl && (
          <img
            src={backdropUrl}
            alt={item.Name}
            onError={hideBrokenImage}
            onLoad={restoreImage}
            className="absolute inset-0 w-full h-full object-cover opacity-35 blur-[2px] scale-105"
          />
        )}
        <div
          className="absolute inset-0"
          style={{
            background:
              "linear-gradient(to top, var(--bg-app) 4%, var(--hero-fade-via) 62%, transparent 100%)",
          }}
        />

        <div className="relative z-10 flex flex-col md:flex-row gap-7 items-start md:items-end w-full max-w-6xl mx-auto px-6 sm:px-10">
          {/* Floating Poster */}
          <div
            className={`${
              item.Type === "MusicAlbum" ? "w-48 h-48" : "w-44 sm:w-52 aspect-[2/3]"
            } rounded-2xl overflow-hidden bg-app-elevated border border-line shadow-float shrink-0`}
          >
            {posterUrl && !posterError ? (
              <img
                src={posterUrl}
                alt={item.Name}
                onError={() => setPosterError(true)}
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center">
                <Film className="w-12 h-12 text-ink-muted" />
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
                className="text-xs font-bold text-accent hover:underline"
              >
                {item.SeriesName} · 第 {item.ParentIndexNumber ?? 1} 季 第 {item.IndexNumber ?? 1} 集
              </button>
            )}

            <h1 className="text-2xl sm:text-4xl font-extrabold text-ink tracking-tight">
              {item.Name}
            </h1>
            {item.OriginalTitle && item.OriginalTitle !== item.Name && (
              <div className="text-sm text-ink-secondary font-medium">{item.OriginalTitle}</div>
            )}

            {/* Metadata Chips */}
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {item.CommunityRating && (
                <span className="flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-500/15 text-status-warn border border-amber-500/25 font-bold">
                  <Star className="w-3.5 h-3.5 fill-current" />
                  {item.CommunityRating.toFixed(1)}
                </span>
              )}
              {item.ProductionYear && (
                <span className="px-2.5 py-1 rounded-full bg-app-elevated/90 border border-line-subtle text-ink font-medium shadow-soft">
                  {item.ProductionYear}
                </span>
              )}
              {item.OfficialRating && (
                <span className="px-2.5 py-1 rounded-full bg-app-elevated/90 border border-line text-ink-secondary font-semibold">
                  {item.OfficialRating}
                </span>
              )}
              {item.RunTimeTicks && (
                <span className="flex items-center gap-1 px-2.5 py-1 rounded-full bg-app-elevated/90 border border-line-subtle text-ink-secondary">
                  <Clock className="w-3 h-3" />
                  {ticksToMinutes(item.RunTimeTicks)}
                </span>
              )}
              {videoStream?.Width && (
                <span className="px-2.5 py-1 rounded-full bg-accent/15 text-accent font-bold uppercase">
                  {videoStream.Width >= 3800
                    ? "4K UHD"
                    : videoStream.Width >= 1900
                      ? "1080P"
                      : `${videoStream.Height}P`}{" "}
                  · {videoStream.Codec}
                </span>
              )}
              {videoStream?.VideoRange && videoStream.VideoRange !== "SDR" && (
                <span className="px-2.5 py-1 rounded-full bg-amber-500/15 text-status-warn font-bold">
                  {videoStream.VideoRangeType || videoStream.VideoRange}
                </span>
              )}
            </div>

            {item.Genres && item.Genres.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {item.Genres.map((g) => (
                  <span
                    key={g}
                    className="text-[11px] px-2.5 py-0.5 rounded-full bg-app-subtle text-ink-secondary border border-line-subtle font-medium"
                  >
                    {g}
                  </span>
                ))}
              </div>
            )}

            {item.Overview && (
              <p className="text-sm text-ink-secondary leading-relaxed max-w-3xl line-clamp-4">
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
                        mediaSourceId: activeSource?.Id,
                        audioStreamIndex: effectiveAudioIdx,
                        subtitleStreamIndex: effectiveSubIdx,
                      })
                    }
                    className="px-6 py-2.5 rounded-full bg-accent hover:opacity-95 active:scale-95 text-white font-semibold text-sm flex items-center gap-2 shadow-glow transition-all"
                  >
                    <Play className="w-4 h-4 fill-white" />
                    {resumeSec > 15
                      ? `继续播放 (${Math.floor(resumeSec / 60)}:${String(
                          Math.floor(resumeSec % 60)
                        ).padStart(2, "0")})`
                      : playerConfig?.defaultPlayer === "mpv"
                        ? "MPV 内嵌硬解播放"
                        : "立即播放"}
                  </button>

                  {playerConfig?.defaultPlayer === "mpv" ? (
                    <button
                      onClick={() =>
                        onPlayVideo(item, {
                          target: "builtin",
                          mediaSourceId: activeSource?.Id,
                          audioStreamIndex: effectiveAudioIdx,
                          subtitleStreamIndex: effectiveSubIdx,
                        })
                      }
                      className="px-4 py-2.5 rounded-full bg-app-elevated hover:bg-app-hover border border-line-subtle text-ink font-semibold text-sm flex items-center gap-2 transition active:scale-95"
                      title="使用内置 Web 播放内核播放"
                    >
                      <Tv className="w-4 h-4 text-accent" />
                      Web 内核播放
                    </button>
                  ) : (
                    <button
                      onClick={() =>
                        onPlayVideo(item, {
                          target: "mpv",
                          mediaSourceId: activeSource?.Id,
                          audioStreamIndex: effectiveAudioIdx,
                          subtitleStreamIndex: effectiveSubIdx,
                        })
                      }
                      className="px-4 py-2.5 rounded-full bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-700 dark:text-amber-200 font-semibold text-sm flex items-center gap-2 transition active:scale-95"
                      title="在主窗口内启用 MPV 原画硬解引擎（支持同屏弹幕、B 站控制栏与全特效字幕）"
                    >
                      <Tv className="w-4 h-4" />
                      MPV 内嵌硬解
                    </button>
                  )}
                </>
              )}

              {item.Type === "Series" && episodes.length > 0 && (
                <button
                  onClick={() => {
                    const targetEp =
                      episodes.find((e) => !e.UserData?.Played) || episodes[0];
                    onPlayVideo(targetEp);
                  }}
                  className="px-6 py-2.5 rounded-full bg-accent hover:opacity-95 active:scale-95 text-white font-semibold text-sm flex items-center gap-2 shadow-glow transition"
                >
                  <Play className="w-4 h-4 fill-white" />
                  播放剧集
                </button>
              )}

              {item.Type === "MusicAlbum" && childItems.length > 0 && (
                <button
                  onClick={() => onPlayAudio(childItems[0], childItems)}
                  className="px-6 py-2.5 rounded-full bg-accent hover:opacity-95 active:scale-95 text-white font-semibold text-sm flex items-center gap-2 shadow-glow transition"
                >
                  <Disc3 className="w-4 h-4" />
                  播放整张专辑
                </button>
              )}

              <button
                onClick={handleToggleFav}
                disabled={favBusy}
                aria-busy={favBusy}
                aria-pressed={!!item.UserData?.IsFavorite}
                className={`p-2.5 rounded-full border transition active:scale-95 disabled:opacity-60 disabled:cursor-progress ${
                  item.UserData?.IsFavorite
                    ? "bg-rose-500/15 border-rose-500/35 text-rose-500"
                    : "bg-app-elevated border-line text-ink-secondary hover:text-ink shadow-soft"
                }`}
                title={favBusy ? "正在更新收藏状态…" : "收藏 / 取消收藏"}
              >
                {favBusy ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Heart
                    className={`w-4 h-4 ${item.UserData?.IsFavorite ? "fill-rose-500" : ""}`}
                  />
                )}
              </button>

              <button
                onClick={handleToggleWatched}
                disabled={watchedBusy}
                aria-busy={watchedBusy}
                aria-pressed={!!item.UserData?.Played}
                className={`p-2.5 rounded-full border transition active:scale-95 disabled:opacity-60 disabled:cursor-progress ${
                  item.UserData?.Played
                    ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-600 dark:text-emerald-400"
                    : "bg-app-elevated border-line text-ink-secondary hover:text-ink shadow-soft"
                }`}
                title={watchedBusy ? "正在更新观看状态…" : "标记为已观看 / 未观看"}
              >
                {watchedBusy ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Check className="w-4 h-4" />
                )}
              </button>

              {/* Metadata & Scraping Admin Tools */}
              {account.isAdmin && (
                <div className="flex flex-wrap items-center gap-1.5 sm:ml-1 sm:pl-3 sm:border-l border-line">
                  <button
                    onClick={() => onOpenAdminModal("edit", item, reloadDetail)}
                    className="px-3 py-2 rounded-full bg-app-elevated hover:bg-app-hover border border-line-subtle text-xs font-medium text-ink flex items-center gap-1.5 shadow-soft transition"
                  >
                    <Edit3 className="w-3.5 h-3.5 text-accent" /> 编辑元数据
                  </button>
                  <button
                    onClick={() => onOpenAdminModal("identify", item, reloadDetail)}
                    className="px-3 py-2 rounded-full bg-app-elevated hover:bg-app-hover border border-line-subtle text-xs font-medium text-ink flex items-center gap-1.5 shadow-soft transition"
                  >
                    <SearchCheck className="w-3.5 h-3.5 text-emerald-500" /> 识别刮削
                  </button>
                  <button
                    onClick={() => onOpenAdminModal("images", item, reloadDetail)}
                    className="px-3 py-2 rounded-full bg-app-elevated hover:bg-app-hover border border-line-subtle text-xs font-medium text-ink flex items-center gap-1.5 shadow-soft transition"
                  >
                    <ImageIcon className="w-3.5 h-3.5 text-amber-500" /> 海报管理
                  </button>
                  <button
                    onClick={handleServerRefresh}
                    className="p-2 rounded-full bg-app-elevated hover:bg-app-hover border border-line-subtle text-ink-secondary hover:text-ink shadow-soft transition"
                    title="重新扫描刷新此条目元数据"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>

            {actionError && (
              <div
                role="alert"
                className="mt-2 rounded-xl bg-status-danger/10 border border-status-danger/25 px-3 py-2 text-xs text-status-danger font-medium"
              >
                {actionError}
              </div>
            )}

            {refreshingMsg && (
              <div className="text-xs text-accent font-medium pt-1">{refreshingMsg}</div>
            )}
          </div>
        </div>
      </div>

      <div className="w-full max-w-6xl mx-auto px-6 sm:px-10 space-y-9">
        {/* Stream Selection & Media Technical Specs */}
        {isPlayableVideo && activeSource && (
          <section className="rounded-2xl bg-app-elevated border border-line-subtle shadow-card p-5 grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <label className="block text-[11px] font-semibold text-ink-muted mb-1.5">
                媒体版本 / 文件源
              </label>
              <select
                value={selectedSourceId}
                onChange={(e) => handleSelectSource(e.target.value)}
                className="w-full h-9 px-3 rounded-xl bg-app-subtle border border-line-subtle text-xs font-medium text-ink outline-none focus:border-accent"
              >
                {(item.MediaSources || []).map((ms) => (
                  <option key={ms.Id} value={ms.Id}>
                    {ms.Name || ms.Container || ms.Id} ({formatBytes(ms.Size)})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-ink-muted mb-1.5">
                默认音轨
              </label>
              <select
                value={displayedAudioIdx ?? ""}
                onChange={(e) =>
                  setSelectedAudioIdx(e.target.value ? Number(e.target.value) : undefined)
                }
                className="w-full h-9 px-3 rounded-xl bg-app-subtle border border-line-subtle text-xs font-medium text-ink outline-none focus:border-accent"
              >
                {audioStreams.map((a) => (
                  <option key={a.Index} value={a.Index}>
                    {a.DisplayTitle || `${a.Language || "Audio"} (${a.Codec})`}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-ink-muted mb-1.5">
                外挂 / 内封字幕
              </label>
              <select
                value={effectiveSubIdx ?? -1}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setSelectedSubIdx(v >= 0 ? v : null);
                }}
                className="w-full h-9 px-3 rounded-xl bg-app-subtle border border-line-subtle text-xs font-medium text-ink outline-none focus:border-accent"
              >
                <option value={-1}>关闭字幕</option>
                {subStreams.map((s) => (
                  <option key={s.Index} value={s.Index}>
                    {s.DisplayTitle || `${s.Language || "Sub"} (${s.Codec})`}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col justify-center text-xs text-ink-secondary space-y-1">
              <div className="flex items-center gap-1.5 font-semibold text-ink truncate">
                <HardDrive className="w-3.5 h-3.5 text-accent shrink-0" />
                <span>
                  {activeSource.Container?.toUpperCase()} · {formatBytes(activeSource.Size)}
                  {activeSource.Bitrate
                    ? ` · ${(activeSource.Bitrate / 1_000_000).toFixed(1)} Mbps`
                    : ""}
                </span>
              </div>
              {activeSource.Path && (
                <div className="text-[11px] text-ink-muted truncate" title={activeSource.Path}>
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
              <div className="flex items-center gap-2">
                <span className="w-1 h-4 rounded-full bg-accent" />
                <h2 className="text-lg font-bold text-ink">分季与剧集选集</h2>
              </div>
              <div className="flex flex-wrap gap-1.5 bg-app-subtle p-1 rounded-2xl border border-line-subtle">
                {seasons.map((s) => (
                  <button
                    key={s.Id}
                    onClick={() => setSelectedSeasonId(s.Id)}
                    className={`px-4 py-1.5 rounded-xl text-xs font-semibold transition ${
                      selectedSeasonId === s.Id
                        ? "bg-accent text-white shadow-sm"
                        : "text-ink-secondary hover:text-ink"
                    }`}
                  >
                    {s.Name}
                  </button>
                ))}
              </div>
            </div>

            {episodesError && (
              <div
                role="alert"
                className="mb-3 rounded-xl bg-status-danger/10 border border-status-danger/25 px-3 py-2 text-xs text-status-danger font-medium"
              >
                {episodesError}
              </div>
            )}

            {episodesLoading && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5" aria-hidden="true">
                {[0, 1].map((i) => (
                  <div
                    key={i}
                    className="h-[104px] rounded-2xl bg-app-subtle border border-line-subtle animate-pulse"
                  />
                ))}
              </div>
            )}

            {episodesLoading ? null : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
              {episodes.map((ep) => {
                const epThumb =
                  buildImageUrl(account, proxyPort, ep, "Primary", 420) || posterUrl;
                const epPct = ep.UserData?.PlayedPercentage || 0;
                return (
                  <div
                    key={ep.Id}
                    className="group flex gap-4 p-3 rounded-2xl bg-app-elevated hover:bg-app-hover/60 border border-line-subtle hover:border-accent/40 shadow-soft transition-all"
                  >
                    <button
                      type="button"
                      onClick={() => onPlayVideo(ep)}
                      aria-label={`播放「${ep.Name}」`}
                      className="relative w-36 sm:w-44 aspect-video rounded-xl overflow-hidden bg-app-subtle shrink-0 cursor-pointer border border-line-subtle focus-visible:ring-2 focus-visible:ring-accent outline-none"
                    >
                      {epThumb && (
                        <img
                          src={epThumb}
                          alt={ep.Name}
                          className="w-full h-full object-cover group-hover:scale-105 transition duration-300"
                        />
                      )}
                      <div className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 flex items-center justify-center transition">
                        <div className="w-10 h-10 rounded-full bg-accent text-white flex items-center justify-center shadow">
                          <Play className="w-4 h-4 fill-white ml-0.5" />
                        </div>
                      </div>
                      {epPct > 0 && (
                        <div className="absolute bottom-0 inset-x-0 h-1 bg-black/50">
                          <div
                            className="h-full bg-accent"
                            style={{ width: `${Math.min(100, epPct)}%` }}
                          />
                        </div>
                      )}
                    </button>

                    <div className="flex-1 min-w-0 flex flex-col justify-between py-0.5">
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <button
                            onClick={() =>
                              onNavigate({ kind: "item", itemId: ep.Id, initialItem: ep })
                            }
                            className="text-sm font-bold text-ink hover:text-accent text-left truncate transition-colors"
                          >
                            {ep.IndexNumber ? `${ep.IndexNumber}. ` : ""}
                            {ep.Name}
                          </button>
                          {ep.UserData?.Played && (
                            <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-status-success font-semibold shrink-0">
                              已看
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-ink-secondary line-clamp-2 mt-1 leading-relaxed">
                          {ep.Overview || "暂无单集简介"}
                        </p>
                      </div>

                      <div className="flex items-center justify-between pt-2 text-[11px] text-ink-muted">
                        <span>{ticksToMinutes(ep.RunTimeTicks)}</span>
                        <div className="flex items-center gap-2.5">
                          <button
                            onClick={() => onPlayVideo(ep, { target: "builtin" })}
                            className="text-accent hover:underline font-semibold"
                          >
                            内置播放
                          </button>
                          <button
                            onClick={() => onPlayVideo(ep, { target: "mpv" })}
                            className="text-status-warn hover:underline font-semibold"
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
            )}
          </section>
        )}

        {/* Music Album Tracklist */}
        {item.Type === "MusicAlbum" && childItems.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-lg font-bold text-ink">专辑曲目 ({childItems.length})</h2>
            <div className="rounded-2xl bg-app-elevated border border-line-subtle shadow-card divide-y divide-line-subtle overflow-hidden">
              {childItems.map((track, idx) => (
                <button
                  type="button"
                  key={track.Id}
                  onClick={() => onPlayAudio(track, childItems)}
                  aria-label={`播放「${track.Name}」`}
                  className="relative w-full flex items-center justify-between px-4 py-3 text-left hover:bg-app-hover focus-visible:bg-app-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent transition outline-none"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <span className="w-6 text-xs text-ink-muted font-mono text-right">
                      {track.IndexNumber ?? idx + 1}
                    </span>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-ink truncate">
                        {track.Name}
                      </div>
                      <div className="text-xs text-ink-secondary truncate">
                        {track.Artists?.join(" / ") || item.AlbumArtist}
                      </div>
                    </div>
                  </div>
                  <span className="text-xs text-ink-muted font-mono tabular-nums">
                    {ticksToMinutes(track.RunTimeTicks) || "--:--"}
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}

        {/* BoxSet Items */}
        {item.Type === "BoxSet" && childItems.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-lg font-bold text-ink">合集收录影片 ({childItems.length})</h2>
            <div className={`grid ${gridColsByDensity(posterDensity)} gap-4`}>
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
          <section className="space-y-3.5">
            <div className="flex items-center gap-2">
              <span className="w-1 h-4 rounded-full bg-accent" />
              <h2 className="text-base font-bold text-ink">演职员表</h2>
            </div>
            <div className="flex gap-4 overflow-x-auto pb-2">
              {item.People.slice(0, 18).map((p) => {
                const pImg = p.PrimaryImageTag
                  ? buildImageUrl(account, proxyPort, p.Id, "Primary", 240, p.PrimaryImageTag)
                  : null;
                return (
                  <button
                    key={`${p.Id}-${p.Role}`}
                    onClick={() =>
                      onNavigate({ kind: "person", personId: p.Id, personName: p.Name })
                    }
                    className="w-28 shrink-0 text-left group"
                  >
                    <div className="w-28 h-28 rounded-2xl overflow-hidden bg-app-elevated border border-line-subtle group-hover:border-accent/50 shadow-soft flex items-center justify-center mb-2 transition">
                      <CastAvatar key={pImg ?? "fallback"} src={pImg} name={p.Name} />
                    </div>
                    <div className="text-xs font-semibold text-ink truncate group-hover:text-accent transition-colors">
                      {p.Name}
                    </div>
                    <div className="text-[11px] text-ink-muted truncate">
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
          <section className="space-y-3.5">
            <div className="flex items-center gap-2">
              <span className="w-1 h-4 rounded-full bg-accent" />
              <h2 className="text-base font-bold text-ink">相似推荐</h2>
            </div>
            <div className={`grid ${gridColsByDensity(posterDensity)} gap-4`}>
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
