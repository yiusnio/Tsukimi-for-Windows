import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  FolderKanban,
  Heart,
  Info,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Star,
  Tv,
  User,
} from "lucide-react";
import { MediaItem, NavPage, ServerAccount, UiConfig, VideoLaunchOptions } from "../types/media";
import {
  buildImageUrl,
  getItemDetail,
  getItems,
  getLatestMedia,
  getNextUpItems,
  getResumeItems,
} from "../services/jellyfinApi";
import { MediaCard } from "./MediaCard";
import { SegmentedTabs } from "./ui";

/**
 * 图片 404 时浏览器会画一个「裂开的图」图标，比没有图更难看得多。
 * 这里直接隐藏，让卡片底层的渐变/占位兜底（MediaCard 用状态切换占位，这里更轻量）。
 */
function hideBrokenImage(e: React.SyntheticEvent<HTMLImageElement>) {
  e.currentTarget.style.display = "none";
}

/**
 * 同一个 <img> 节点会被复用（首页 hero 轮播、切库后的封面），上一次 onError 写的
 * display:none 是内联样式，React 只更新 src 不会清掉它 —— 换了一张能用的图也仍然不显示。
 * 成功加载后复位，让复用的节点恢复可见。
 */
function restoreImage(e: React.SyntheticEvent<HTMLImageElement>) {
  if (e.currentTarget.style.display === "none") e.currentTarget.style.display = "";
}

export function gridColsByDensity(density: UiConfig["posterDensity"], landscape = false): string {
  if (landscape) {
    return "grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5";
  }
  switch (density) {
    case "compact":
      return "grid-cols-3 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8 xl:grid-cols-9";
    case "spacious":
      return "grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6";
    default:
      return "grid-cols-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7";
  }
}

/* ==================== HOME VIEW ==================== */
interface HomeViewProps {
  account: ServerAccount;
  proxyPort: number;
  libraries: MediaItem[];
  uiConfig: UiConfig;
  onNavigate: (page: NavPage) => void;
  onPlayItem: (item: MediaItem, options?: VideoLaunchOptions) => void;
}

export const HomeView: React.FC<HomeViewProps> = ({
  account,
  proxyPort,
  libraries,
  uiConfig,
  onNavigate,
  onPlayItem,
}) => {
  const [resumeList, setResumeList] = useState<MediaItem[]>([]);
  const [nextUpList, setNextUpList] = useState<MediaItem[]>([]);
  const [latestSections, setLatestSections] = useState<{ lib: MediaItem; items: MediaItem[] }[]>(
    []
  );
  const [heroIdx, setHeroIdx] = useState(0);
  const [heroBackdropFailed, setHeroBackdropFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [homeError, setHomeError] = useState<string | null>(null);
  const [homeReloadToken, setHomeReloadToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setHomeError(null);
    (async () => {
      try {
        const [resumes, nextUps] = await Promise.all([
          getResumeItems(account, 10),
          getNextUpItems(account, 10),
        ]);
        const sections = (await Promise.all(
          libraries.slice(0, 5).map(async (lib) => {
            try {
              const items = await getLatestMedia(account, lib.Id, 14);
              return items.length > 0 ? { lib, items } : null;
            } catch {
              // Ignore an unavailable individual library.
              return null;
            }
          })
        )).filter((section): section is { lib: MediaItem; items: MediaItem[] } => section !== null);
        if (!cancelled) {
          setResumeList(resumes);
          setNextUpList(nextUps);
          setLatestSections(sections);
          setHeroIdx(0);
        }
      } catch (error) {
        if (!cancelled) {
          console.error("Failed to load home media", error);
          setResumeList([]);
          setNextUpList([]);
          setLatestSections([]);
          setHomeError(error instanceof Error ? error.message : String(error));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [account.id, libraries, homeReloadToken]);

  const heroPool = [
    ...resumeList,
    ...latestSections.flatMap((s) => s.items).filter((i) => i.Type !== "MusicAlbum"),
  ].slice(0, 6);

  useEffect(() => {
    if (heroPool.length <= 1) return;
    const timer = setInterval(() => {
      setHeroIdx((prev) => (prev + 1) % heroPool.length);
    }, 7500);
    return () => clearInterval(timer);
  }, [heroPool.length]);

  const heroItem = heroPool[heroIdx % Math.max(1, heroPool.length)];
  const heroBackdropUrl = heroItem
    ? buildImageUrl(account, proxyPort, heroItem, "Backdrop", 1400) ||
      buildImageUrl(account, proxyPort, heroItem, "Primary", 900)
    : null;
  const hasHeroBackdrop = Boolean(heroBackdropUrl) && !heroBackdropFailed;

  const handleOpenItem = useCallback(
    (it: MediaItem) => onNavigate({ kind: "item", itemId: it.Id, initialItem: it }),
    [onNavigate]
  );

  useEffect(() => {
    setHeroBackdropFailed(false);
  }, [heroItem?.Id]);

  if (loading) {
    return (
      <div className="h-full flex items-center justify-center text-ink-secondary gap-2.5">
        <Loader2 className="w-5 h-5 animate-spin text-accent" />
        <span className="text-sm font-medium">正在同步媒体库内容...</span>
      </div>
    );
  }

  return (
    <div className="p-6 lg:px-8 space-y-9 pb-28 animate-fade-in">
      {homeError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-2xl border border-rose-300/60 dark:border-rose-400/30 bg-rose-50/80 dark:bg-rose-500/10 text-sm text-rose-700 dark:text-rose-200"
        >
          <span className="font-medium">首页内容加载失败：{homeError}</span>
          <button
            type="button"
            onClick={() => setHomeReloadToken((n) => n + 1)}
            className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg border border-rose-300/70 dark:border-rose-400/40 text-xs font-semibold hover:bg-rose-100/70 dark:hover:bg-rose-500/20 transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" /> 重新加载
          </button>
        </div>
      )}
      {/* Cinematic Featured Spotlight Hero (Always rich cinema frame in both Day & Night modes) */}
      {heroItem && (
        <div className={`group relative rounded-3xl overflow-hidden border border-line-subtle ${hasHeroBackdrop ? "bg-slate-950" : "bg-gradient-to-br from-app-elevated via-app-surface to-accent/10"} min-h-[380px] sm:min-h-[420px] flex items-end shadow-card`}>
          {/* 背景图缺失/加载失败时的兜底氛围，避免整块死黑 */}
          <div className="absolute inset-0 bg-[radial-gradient(120%_120%_at_20%_0%,rgba(0,122,255,0.26),transparent_60%),radial-gradient(90%_90%_at_85%_20%,rgba(255,159,10,0.16),transparent_55%)]" />
          {heroBackdropUrl && (
            <img
              src={heroBackdropUrl}
              alt={heroItem.Name}
              key={heroBackdropUrl}
              onError={(e) => {
                setHeroBackdropFailed(true);
                hideBrokenImage(e);
              }}
              onLoad={restoreImage}
              className="absolute inset-0 w-full h-full object-cover opacity-70 scale-[1.035] group-hover:scale-100 transition-transform duration-300 ease-[cubic-bezier(0.2,0,0,1)]"
            />
          )}
          {hasHeroBackdrop ? (
            <>
              <div className="absolute inset-0 bg-gradient-to-t from-slate-950 via-slate-950/65 to-slate-950/15" />
              <div className="absolute inset-0 bg-gradient-to-r from-slate-950/95 via-slate-950/60 to-transparent" />
            </>
          ) : (
            <div className="absolute inset-0 bg-[radial-gradient(110%_120%_at_10%_0%,rgb(var(--accent-rgb)_/_0.12),transparent_60%)]" />
          )}

          <div className="relative z-10 p-8 sm:p-12 max-w-2xl space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full backdrop-blur-md border text-xs font-semibold ${hasHeroBackdrop ? "bg-white/12 border-white/15 text-white" : "bg-accent/10 border-accent/20 text-accent"}`}>
                <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                焦点推荐
              </span>
              {heroItem.ProductionYear && (
                <span className={`px-2.5 py-1 rounded-full backdrop-blur-md text-xs font-medium border ${hasHeroBackdrop ? "bg-black/45 text-slate-200 border-white/10" : "bg-app-elevated/75 text-ink-secondary border-line-subtle"}`}>
                  {heroItem.ProductionYear}
                </span>
              )}
              {heroItem.CommunityRating && (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-500/20 backdrop-blur-md text-xs text-amber-700 dark:text-amber-300 font-bold border border-amber-400/25">
                  <Star className="w-3 h-3 fill-amber-300" />
                  {heroItem.CommunityRating.toFixed(1)}
                </span>
              )}
              {heroItem.Genres?.slice(0, 2).map((g) => (
                <span
                  key={g}
                  className={`px-2.5 py-1 rounded-full backdrop-blur-md text-xs ${hasHeroBackdrop ? "bg-white/10 text-slate-200" : "bg-app-elevated/75 text-ink-secondary border border-line-subtle"}`}
                >
                  {g}
                </span>
              ))}
            </div>

            <h1 className={`text-3xl sm:text-5xl font-semibold tracking-tight leading-[1.08] ${hasHeroBackdrop ? "text-white drop-shadow-sm" : "text-ink"}`}>
              {heroItem.SeriesName ? `${heroItem.SeriesName} · ${heroItem.Name}` : heroItem.Name}
            </h1>

            {heroItem.Overview && (
              <p className={`text-xs sm:text-sm line-clamp-2 leading-relaxed max-w-xl ${hasHeroBackdrop ? "text-slate-200/90" : "text-ink-secondary"}`}>
                {heroItem.Overview}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2.5 pt-2">
              <button
                onClick={() =>
                  heroItem.Type === "Series"
                    ? onNavigate({ kind: "item", itemId: heroItem.Id, initialItem: heroItem })
                    : onPlayItem(heroItem)
                }
                className="px-5 py-2.5 rounded-full bg-accent hover:opacity-95 active:scale-95 text-white text-sm font-semibold flex items-center gap-2 shadow-glow transition-all"
              >
                <Play className="w-4 h-4 fill-white" />
                {heroItem.Type === "Series" ? "进入选集" : "立即播放"}
              </button>

              {heroItem.Type !== "Series" && (
                <button
                  onClick={() => onPlayItem(heroItem, { target: "mpv" })}
                  className={`px-4 py-2.5 rounded-full backdrop-blur-md border text-sm font-medium flex items-center gap-2 transition active:scale-95 ${hasHeroBackdrop ? "bg-white/15 hover:bg-white/25 border-white/20 text-white" : "bg-app-elevated/75 hover:bg-app-hover border-line text-ink"}`}
                >
                  <Tv className="w-4 h-4 text-amber-300" />
                  MPV 播放
                </button>
              )}

              <button
                onClick={() =>
                  onNavigate({ kind: "item", itemId: heroItem.Id, initialItem: heroItem })
                }
                className={`px-4 py-2.5 rounded-full backdrop-blur-md text-sm font-medium flex items-center gap-1.5 transition ${hasHeroBackdrop ? "bg-white/10 hover:bg-white/20 text-slate-100" : "bg-app-elevated/75 hover:bg-app-hover text-ink border border-line-subtle"}`}
              >
                <Info className="w-4 h-4" />
                详情
              </button>
            </div>
          </div>

          {/* Slide Navigation Dots & Arrows */}
          {heroPool.length > 1 && (
            <div className="absolute bottom-6 right-7 z-10 flex items-center gap-3">
              <div className="hidden sm:flex items-center gap-1">
                <button
                  type="button"
                  aria-label="上一张推荐"
                  onClick={() =>
                    setHeroIdx((i) => (i - 1 + heroPool.length) % heroPool.length)
                  }
                  className={`w-7 h-7 rounded-full flex items-center justify-center border transition ${hasHeroBackdrop ? "bg-black/45 hover:bg-white/20 text-white border-white/15" : "bg-app-elevated/80 hover:bg-app-hover text-ink-secondary border-line-subtle"}`}
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  aria-label="下一张推荐"
                  onClick={() => setHeroIdx((i) => (i + 1) % heroPool.length)}
                  className={`w-7 h-7 rounded-full flex items-center justify-center border transition ${hasHeroBackdrop ? "bg-black/45 hover:bg-white/20 text-white border-white/15" : "bg-app-elevated/80 hover:bg-app-hover text-ink-secondary border-line-subtle"}`}
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
              {/* 整组只占一个 Tab 位：只有当前圆点可聚焦，左右键切换，避免 5 个圆点各占一次 Tab */}
              <div
                role="group"
                aria-label="推荐轮播"
                className="flex items-center gap-1.5"
                onKeyDown={(e) => {
                  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
                  e.preventDefault();
                  const step = e.key === "ArrowRight" ? 1 : -1;
                  setHeroIdx((i) => (i + step + heroPool.length) % heroPool.length);
                }}
              >
                {heroPool.map((h, idx) => (
                  <button
                    key={h.Id}
                    type="button"
                    tabIndex={idx === heroIdx ? 0 : -1}
                    aria-label={`第 ${idx + 1} 张推荐：${h.Name}`}
                    aria-current={idx === heroIdx}
                    onClick={() => setHeroIdx(idx)}
                    className={`h-1.5 rounded-full transition-all duration-300 ${
                      idx === heroIdx
                        ? `w-7 ${hasHeroBackdrop ? "bg-white shadow" : "bg-accent shadow"}`
                        : `w-2 ${hasHeroBackdrop ? "bg-white/35 hover:bg-white/60" : "bg-ink-muted/35 hover:bg-ink-muted/60"}`
                    }`}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Media Libraries Quick Cards */}
      {libraries.length > 0 && (
        <section className="space-y-3.5">
          <div className="flex items-end justify-between gap-4">
            <div>
              <h2 className="text-xl font-semibold tracking-tight text-ink">媒体库</h2>
              <p className="text-xs text-ink-muted mt-1">浏览你的个人片库与收藏</p>
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
            {libraries.map((lib) => {
              const img =
                buildImageUrl(account, proxyPort, lib, "Primary", 480) ||
                buildImageUrl(account, proxyPort, lib, "Backdrop", 480);
              return (
                <button
                  key={lib.Id}
                  onClick={() =>
                    lib.CollectionType === "music"
                      ? onNavigate({ kind: "music" })
                      : onNavigate({ kind: "library", library: lib })
                  }
                  className={`group relative h-24 rounded-2xl overflow-hidden border border-line-subtle hover:border-accent/60 text-left p-4 flex items-end transition-all duration-200 hover:-translate-y-0.5 shadow-soft hover:shadow-card ${img ? "bg-slate-900" : "bg-gradient-to-br from-accent/10 via-app-subtle to-app-elevated"}`}
                >
                  {img && (
                    <img
                      src={img}
                      alt={lib.Name}
                      onError={hideBrokenImage}
                      onLoad={restoreImage}
                      className="absolute inset-0 w-full h-full object-cover opacity-55 group-hover:scale-105 transition-transform duration-500"
                    />
                  )}
                  {img && <div className="absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-950/40 to-transparent" />}
                  <div className="relative z-10 flex items-center justify-between w-full">
                    <span className={`font-bold text-sm tracking-wide ${img ? "text-white" : "text-ink"}`}>{lib.Name}</span>
                    <span className={`w-6 h-6 rounded-full backdrop-blur-md flex items-center justify-center group-hover:bg-accent group-hover:text-white transition-colors ${img ? "bg-white/15 text-white" : "bg-app-hover text-ink-secondary"}`}>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Continue Watching */}
      {resumeList.length > 0 && (
        <section className="space-y-3.5">
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-semibold tracking-tight text-ink">继续观看</h2>
          </div>
          <div className={`grid ${gridColsByDensity(uiConfig.posterDensity, true)} gap-4`}>
            {resumeList.map((item) => (
              <MediaCard
                key={item.Id}
                item={item}
                account={account}
                proxyPort={proxyPort}
                landscape
                onClick={handleOpenItem}
                onQuickPlay={onPlayItem}
              />
            ))}
          </div>
        </section>
      )}

      {/* Next Up */}
      {nextUpList.length > 0 && (
        <section className="space-y-3.5">
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-semibold tracking-tight text-ink">接下来观看</h2>
          </div>
          <div className={`grid ${gridColsByDensity(uiConfig.posterDensity, true)} gap-4`}>
            {nextUpList.map((item) => (
              <MediaCard
                key={item.Id}
                item={item}
                account={account}
                proxyPort={proxyPort}
                landscape
                onClick={handleOpenItem}
                onQuickPlay={onPlayItem}
              />
            ))}
          </div>
        </section>
      )}

      {/* Latest per Library */}
      {latestSections.map(({ lib, items }) => (
        <section key={lib.Id} className="space-y-3.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-semibold tracking-tight text-ink">最新入库 · {lib.Name}</h2>
            </div>
            <button
              onClick={() =>
                lib.CollectionType === "music"
                  ? onNavigate({ kind: "music" })
                  : onNavigate({ kind: "library", library: lib })
              }
              className="px-3 py-1 rounded-full bg-app-subtle hover:bg-app-hover text-xs font-medium text-ink-secondary hover:text-accent flex items-center gap-1 transition"
            >
              查看全部 <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className={`grid ${gridColsByDensity(uiConfig.posterDensity)} gap-4`}>
            {items.slice(0, 14).map((item) => (
              <MediaCard
                key={item.Id}
                item={item}
                account={account}
                proxyPort={proxyPort}
                onClick={handleOpenItem}
                onQuickPlay={
                  item.Type === "Movie" || item.Type === "Episode"
                    ? onPlayItem
                    : undefined
                }
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
};

/* ==================== LIBRARY / FAVORITES / COLLECTIONS BROWSER ==================== */
interface LibraryBrowserViewProps {
  mode: "library" | "favorites" | "collections";
  library?: MediaItem;
  account: ServerAccount;
  proxyPort: number;
  uiConfig: UiConfig;
  onNavigate: (page: NavPage) => void;
  onPlayItem: (item: MediaItem) => void;
}

type LibraryBrowserViewState = {
  sortBy: string;
  sortOrder: "Descending" | "Ascending";
  statusFilter: "all" | "unplayed" | "played" | "fav";
  filterText: string;
};

/** 页面切换后组件会卸载，用模块级缓存保留排序/筛选，返回时恢复现场 */
const libraryBrowserStateCache = new Map<string, LibraryBrowserViewState>();

export const LibraryBrowserView: React.FC<LibraryBrowserViewProps> = ({
  mode,
  library,
  account,
  proxyPort,
  uiConfig,
  onNavigate,
  onPlayItem,
}) => {
  const stateKey = `${account.id}:${
    mode === "library" ? `library:${library?.Id ?? "unknown"}` : `mode:${mode}`
  }`;
  const cachedState = libraryBrowserStateCache.get(stateKey);

  const [items, setItems] = useState<MediaItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const offsetRef = useRef(0);
  /** 每次「从头重取」自增；loadMore 用它判断自己的响应是否已经作废（切换库/筛选/排序） */
  const requestIdRef = useRef(0);
  const [sortBy, setSortBy] = useState(cachedState?.sortBy ?? "DateCreated");
  const [sortOrder, setSortOrder] = useState<"Descending" | "Ascending">(
    cachedState?.sortOrder ?? "Descending"
  );
  const [statusFilter, setStatusFilter] = useState<"all" | "unplayed" | "played" | "fav">(
    cachedState?.statusFilter ?? "all"
  );
  const [localFilterText, setLocalFilterText] = useState(cachedState?.filterText ?? "");
  const [debouncedFilterText, setDebouncedFilterText] = useState(cachedState?.filterText ?? "");

  const PAGE_SIZE = 120;

  useEffect(() => {
    libraryBrowserStateCache.set(stateKey, { sortBy, sortOrder, statusFilter, filterText: localFilterText });
  }, [stateKey, sortBy, sortOrder, statusFilter, localFilterText]);


  useEffect(() => {
    const timer = setTimeout(() => setDebouncedFilterText(localFilterText), 220);
    return () => clearTimeout(timer);
  }, [localFilterText]);

  const filtersArr = (): string[] => {
    const list: string[] = [];
    if (mode === "favorites" || statusFilter === "fav") list.push("IsFavorite");
    if (statusFilter === "unplayed") list.push("IsUnplayed");
    if (statusFilter === "played") list.push("IsPlayed");
    return list;
  };

  const includeTypes =
    mode === "collections"
      ? "BoxSet"
      : mode === "favorites"
        ? "Movie,Series,Episode,BoxSet,MusicAlbum"
        : library?.CollectionType === "movies"
          ? "Movie"
          : library?.CollectionType === "tvshows"
            ? "Series"
            : library?.CollectionType === "boxsets"
              ? "BoxSet"
              : "Movie,Series,BoxSet,Video";

  const queryItems = (startIndex: number) =>
    getItems(account, {
      parentId: mode === "library" ? library?.Id : undefined,
      includeItemTypes: includeTypes,
      recursive: true,
      sortBy,
      sortOrder,
      filters: filtersArr().join(",") || undefined,
      searchTerm: debouncedFilterText.trim() || undefined,
      startIndex,
      limit: PAGE_SIZE,
    });

  useEffect(() => {
    let cancelled = false;
    const requestId = ++requestIdRef.current;
    setLoading(true);
    setLoadingMore(false);
    setError(null);
    offsetRef.current = 0;
    (async () => {
      try {
        const res = await queryItems(0);
        if (cancelled || requestId !== requestIdRef.current) return;
        setItems(res.Items);
        setTotal(res.TotalRecordCount ?? res.Items.length);
        offsetRef.current = res.Items.length;
      } catch (err) {
        if (cancelled) return;
        console.error("Failed to load library items", err);
        setItems([]);
        setTotal(0);
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account.id, mode, library?.Id, sortBy, sortOrder, statusFilter, debouncedFilterText, reloadToken]);

  const loadMore = async () => {
    if (loading || loadingMore || items.length >= total) return;
    const requestId = requestIdRef.current;
    setLoadingMore(true);
    setError(null);
    try {
      const res = await queryItems(offsetRef.current);
      // 期间用户切了媒体库/改了筛选条件：这批结果属于上一组查询，直接丢掉
      if (requestId !== requestIdRef.current) return;
      const seen = new Set(items.map((i) => i.Id));
      const added: MediaItem[] = [];
      for (const next of res.Items) {
        if (seen.has(next.Id)) continue;
        seen.add(next.Id);
        added.push(next);
      }
      if (added.length > 0) setItems((prev) => [...prev, ...added]);
      offsetRef.current += res.Items.length;
      // 服务器忽略了 startIndex（或整页都是重复项）时不能继续无限翻页：
      // 没有新增就把总数收敛到当前条数，「加载更多」自然消失
      if (res.Items.length === 0 || added.length === 0) {
        setTotal(items.length);
      } else {
        setTotal(res.TotalRecordCount ?? total);
      }
    } catch (err) {
      if (requestId !== requestIdRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (requestId === requestIdRef.current) setLoadingMore(false);
    }
  };

  const handleOpenItem = useCallback(
    (it: MediaItem) => onNavigate({ kind: "item", itemId: it.Id, initialItem: it }),
    [onNavigate]
  );

  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const loadMoreRef = useRef(loadMore);
  loadMoreRef.current = loadMore;

  useEffect(() => {
    const sentinel = loadMoreSentinelRef.current;
    if (!sentinel || loading || loadingMore || items.length >= total || error) return;
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void loadMoreRef.current();
        }
      },
      { rootMargin: "320px 0px" }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [loading, loadingMore, items.length, total, error]);

  const title =
    mode === "favorites"
      ? "我的收藏"
      : mode === "collections"
        ? "影视合集"
        : library?.Name || "媒体库";

  return (
    <div className="p-6 lg:px-8 space-y-6 pb-28 animate-fade-in">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-line-subtle pb-5">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-accent/15 text-accent flex items-center justify-center">
            {mode === "favorites" ? (
              <Heart className="w-4 h-4 text-rose-500 fill-rose-500/20" />
            ) : (
              <FolderKanban className="w-4 h-4" />
            )}
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-ink leading-tight">{title}</h1>
            <div className="text-[11px] text-ink-muted">共 {total} 部媒体条目</div>
          </div>
        </div>

        {/* Filter & Sort Toolbar */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={localFilterText}
              onChange={(e) => setLocalFilterText(e.target.value)}
              placeholder="快速筛选..."
              aria-label="快速筛选当前媒体库"
              className="h-8 py-1.5 pl-8 pr-3 rounded-xl bg-app-subtle border border-line-subtle text-xs text-ink placeholder:text-ink-muted outline-none focus:border-accent w-40"
            />
          </div>

          <SegmentedTabs
            size="xs"
            value={statusFilter}
            onChange={setStatusFilter}
            options={[
              { value: "all", label: "全部" },
              { value: "unplayed", label: "未看" },
              { value: "played", label: "已看" },
              { value: "fav", label: "收藏" },
            ]}
          />

          <div className="flex items-center gap-1.5">
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              className="h-8 px-3 rounded-xl bg-app-subtle border border-line-subtle text-xs font-medium text-ink outline-none focus:border-accent"
            >
              <option value="DateCreated">最新入库</option>
              <option value="PremiereDate">上映日期</option>
              <option value="CommunityRating">社区评分</option>
              <option value="SortName">标题名称</option>
              <option value="Runtime">影片时长</option>
            </select>
            <button
              onClick={() =>
                setSortOrder((o) => (o === "Descending" ? "Ascending" : "Descending"))
              }
              title={sortOrder === "Descending" ? "当前降序" : "当前升序"}
              className="h-8 px-2.5 rounded-xl bg-app-subtle hover:bg-app-hover border border-line-subtle text-xs font-medium text-ink-secondary hover:text-ink flex items-center gap-1 transition"
            >
              <ArrowUpDown className="w-3.5 h-3.5" />
              {sortOrder === "Descending" ? "降序" : "升序"}
            </button>
          </div>
        </div>
      </div>

      {loading ? (
        <div className="py-20 flex items-center justify-center text-ink-secondary gap-2">
          <Loader2 className="w-5 h-5 animate-spin text-accent" />
          <span className="text-sm">正在加载海报墙...</span>
        </div>
      ) : error && items.length === 0 ? (
        <div className="py-20 text-center space-y-3">
          <div className="text-sm text-status-danger" role="alert">
            媒体库加载失败：{error}
          </div>
          <button
            type="button"
            onClick={() => setReloadToken((n) => n + 1)}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-app-subtle hover:bg-app-hover border border-line-subtle text-xs font-semibold text-ink transition"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            重新加载
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="py-20 text-center text-sm text-ink-muted">
          没有符合当前筛选条件的媒体内容
        </div>
      ) : (
        <div className="space-y-8">
          <div className={`grid ${gridColsByDensity(uiConfig.posterDensity)} gap-4`}>
            {items.map((item) => (
              <MediaCard
                key={item.Id}
                item={item}
                account={account}
                proxyPort={proxyPort}
                onClick={handleOpenItem}
                onQuickPlay={
                  item.Type === "Movie" || item.Type === "Episode"
                    ? onPlayItem
                    : undefined
                }
              />
            ))}
          </div>

          <div ref={loadMoreSentinelRef} className="flex flex-col items-center gap-3 pt-2">
            {items.length < total ? (
              <button
                type="button"
                onClick={loadMore}
                disabled={loadingMore}
                className="inline-flex items-center gap-2 px-5 py-2 rounded-full bg-app-subtle hover:bg-app-hover disabled:opacity-60 border border-line-subtle text-xs font-semibold text-ink transition"
              >
                {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin text-accent" />}
                {loadingMore ? "正在加载更多…" : `加载更多（还有 ${total - items.length} 条）`}
              </button>
            ) : null}
            <div className="text-[11px] text-ink-muted">
              已显示 {items.length} / {total} 条
            </div>
            {error && items.length > 0 && (
              <div className="text-xs text-status-danger" role="alert">
                加载更多失败：{error}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

/* ==================== GLOBAL SEARCH VIEW ==================== */
export const SearchView: React.FC<{
  initialQuery?: string;
  account: ServerAccount;
  proxyPort: number;
  uiConfig: UiConfig;
  onNavigate: (page: NavPage) => void;
  onPlayItem: (item: MediaItem) => void;
  onPlayAudio: (track: MediaItem, queue: MediaItem[]) => void;
  onQueryChange?: (query: string) => void;
}> = ({
  initialQuery = "",
  account,
  proxyPort,
  uiConfig,
  onNavigate,
  onPlayItem,
  onPlayAudio,
  onQueryChange,
}) => {
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<MediaItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    setQuery(initialQuery);
  }, [initialQuery]);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults([]);
      setLoading(false);
      setSearchError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setSearchError(null);
    const t = setTimeout(async () => {
      try {
        const res = await getItems(account, {
          searchTerm: q,
          includeItemTypes: "Movie,Series,Episode,BoxSet,MusicAlbum,Audio",
          recursive: true,
          limit: 60,
        });
        if (!cancelled) setResults(res.Items);
      } catch (error) {
        if (!cancelled) {
          console.error("Failed to search media", error);
          setResults([]);
          setSearchError(error instanceof Error ? error.message : String(error));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 240);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [query, account.id, retryToken]);

  const videos = results.filter(
    (i) => i.Type === "Movie" || i.Type === "Series" || i.Type === "BoxSet"
  );
  const episodes = results.filter((i) => i.Type === "Episode");
  const music = results.filter((i) => i.Type === "MusicAlbum" || i.Type === "Audio");

  return (
    <div className="p-6 lg:px-8 space-y-7 pb-28 animate-fade-in">
      <div className="max-w-2xl space-y-3">
        <h1 className="text-xl font-bold text-ink flex items-center gap-2">
          <Search className="w-5 h-5 text-accent" />
          全局媒体检索
        </h1>
        <div className="relative">
          <Search className="w-4 h-4 text-ink-muted absolute left-4 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              onQueryChange?.(e.target.value);
            }}
            placeholder="输入片名、原名、剧集标题、专辑或歌曲关键词..."
            className="w-full h-12 pl-11 pr-4 rounded-2xl bg-app-elevated border border-line focus:border-accent focus:ring-2 focus:ring-accent/15 text-sm text-ink placeholder:text-ink-muted outline-none shadow-soft transition"
          />
        </div>
      </div>

      {loading ? (
        <div className="py-12 flex items-center gap-2 text-ink-secondary">
          <Loader2 className="w-4 h-4 animate-spin text-accent" /> 正在跨媒体库检索...
        </div>
      ) : !query.trim() ? (
        <div className="py-12 text-sm text-ink-muted">
          支持实时检索电影、番剧、单集、合集、专辑与单曲
        </div>
      ) : searchError ? (
        <div
          role="alert"
          className="py-12 text-sm text-status-danger space-y-3"
        >
          <div>检索失败：{searchError}</div>
          <button
            type="button"
            onClick={() => setRetryToken((n) => n + 1)}
            className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg border border-line text-xs font-semibold text-ink-secondary hover:text-ink hover:bg-[var(--surface-raised)] transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" /> 重新检索
          </button>
        </div>
      ) : results.length === 0 ? (
        <div className="py-12 text-sm text-ink-secondary">
          未找到与「{query}」匹配的媒体条目
        </div>
      ) : (
        <div className="space-y-8">
          {videos.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-sm font-bold text-ink">
                电影、剧集与合集 ({videos.length})
              </h2>
              <div className={`grid ${gridColsByDensity(uiConfig.posterDensity)} gap-4`}>
                {videos.map((item) => (
                  <MediaCard
                    key={item.Id}
                    item={item}
                    account={account}
                    proxyPort={proxyPort}
                    onClick={(it) => onNavigate({ kind: "item", itemId: it.Id, initialItem: it })}
                    onQuickPlay={item.Type === "Movie" ? (it) => onPlayItem(it) : undefined}
                  />
                ))}
              </div>
            </section>
          )}

          {episodes.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-sm font-bold text-ink">单集 ({episodes.length})</h2>
              <div className={`grid ${gridColsByDensity(uiConfig.posterDensity, true)} gap-4`}>
                {episodes.map((item) => (
                  <MediaCard
                    key={item.Id}
                    item={item}
                    account={account}
                    proxyPort={proxyPort}
                    landscape
                    onClick={(it) => onNavigate({ kind: "item", itemId: it.Id, initialItem: it })}
                    onQuickPlay={(it) => onPlayItem(it)}
                  />
                ))}
              </div>
            </section>
          )}

          {music.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-sm font-bold text-ink">
                音乐专辑与单曲 ({music.length})
              </h2>
              <div className={`grid ${gridColsByDensity(uiConfig.posterDensity)} gap-4`}>
                {music.map((item) => (
                  <MediaCard
                    key={item.Id}
                    item={item}
                    account={account}
                    proxyPort={proxyPort}
                    onClick={(it) =>
                      it.Type === "Audio"
                        ? onPlayAudio(
                            it,
                            music.filter((m) => m.Type === "Audio")
                          )
                        : onNavigate({ kind: "item", itemId: it.Id, initialItem: it })
                    }
                  />
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
};

/* ==================== PERSON / ACTOR DETAIL VIEW ==================== */
export const PersonDetailView: React.FC<{
  personId: string;
  personName?: string;
  account: ServerAccount;
  proxyPort: number;
  uiConfig: UiConfig;
  onNavigate: (page: NavPage) => void;
}> = ({ personId, personName, account, proxyPort, uiConfig, onNavigate }) => {
  const [person, setPerson] = useState<MediaItem | null>(null);
  const [works, setWorks] = useState<MediaItem[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const [detail, credits] = await Promise.all([
          getItemDetail(account, personId),
          getItems(account, {
            personIds: personId,
            includeItemTypes: "Movie,Series",
            recursive: true,
          }),
        ]);
        if (!cancelled) {
          setPerson(detail);
          setWorks(credits.Items);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [personId, account.id]);

  if (loading) {
    return (
      <div className="p-12 flex items-center justify-center text-ink-secondary gap-2">
        <Loader2 className="w-5 h-5 animate-spin text-accent" /> 加载演职员资料...
      </div>
    );
  }

  const avatar = person ? buildImageUrl(account, proxyPort, person, "Primary", 400) : null;

  return (
    <div className="p-6 lg:px-8 space-y-8 pb-28 animate-fade-in">
      <div className="flex flex-col sm:flex-row items-start gap-6 bg-app-elevated border border-line-subtle rounded-3xl p-6 shadow-card">
        <div className="w-32 h-44 rounded-2xl overflow-hidden bg-app-subtle shrink-0 flex items-center justify-center border border-line-subtle shadow-soft">
          {avatar ? (
            <img
              src={avatar}
              alt={person?.Name}
              onError={hideBrokenImage}
              onLoad={restoreImage}
              className="w-full h-full object-cover"
            />
          ) : (
            <User className="w-12 h-12 text-ink-muted" />
          )}
        </div>
        <div className="space-y-2.5">
          <h1 className="text-2xl font-bold text-ink">{person?.Name || personName}</h1>
          <p className="text-sm text-ink-secondary leading-relaxed max-w-3xl">
            {person?.Overview || "暂无该演职员的文字简介。"}
          </p>
        </div>
      </div>

      <section className="space-y-3.5">
        <h2 className="text-base font-bold text-ink">参与作品 ({works.length})</h2>
        <div className={`grid ${gridColsByDensity(uiConfig.posterDensity)} gap-4`}>
          {works.map((w) => (
            <MediaCard
              key={w.Id}
              item={w}
              account={account}
              proxyPort={proxyPort}
              onClick={(it) => onNavigate({ kind: "item", itemId: it.Id, initialItem: it })}
            />
          ))}
        </div>
      </section>
    </div>
  );
};
