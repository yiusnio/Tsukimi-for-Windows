import React, { useEffect, useState } from "react";
import {
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Compass,
  FolderKanban,
  Heart,
  Info,
  Loader2,
  Play,
  Search,
  Sparkles,
  Star,
  Tv,
  User,
} from "lucide-react";
import { MediaItem, NavPage, ServerAccount, UiConfig } from "../types/media";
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

function gridColsByDensity(density: UiConfig["posterDensity"], landscape = false): string {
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
  onPlayItem: (item: MediaItem, preferMpv?: boolean) => void;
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
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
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
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [account.id, libraries]);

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
      {/* Cinematic Featured Spotlight Hero (Always rich cinema frame in both Day & Night modes) */}
      {heroItem && (
        <div className="group relative rounded-3xl overflow-hidden border border-line-subtle bg-slate-950 min-h-[330px] sm:min-h-[360px] flex items-end shadow-card">
          {(() => {
            const bg =
              buildImageUrl(account, proxyPort, heroItem, "Backdrop", 1400) ||
              buildImageUrl(account, proxyPort, heroItem, "Primary", 900);
            return (
              bg && (
                <img
                  src={bg}
                  alt={heroItem.Name}
                  className="absolute inset-0 w-full h-full object-cover opacity-65 scale-105 group-hover:scale-[1.03] transition-transform duration-700"
                />
              )
            );
          })()}
          <div className="absolute inset-0 bg-gradient-to-t from-slate-950 via-slate-950/65 to-slate-950/15" />
          <div className="absolute inset-0 bg-gradient-to-r from-slate-950/95 via-slate-950/60 to-transparent" />

          <div className="relative z-10 p-7 sm:p-9 max-w-2xl space-y-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/12 backdrop-blur-md border border-white/15 text-xs text-white font-semibold">
                <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                焦点推荐
              </span>
              {heroItem.ProductionYear && (
                <span className="px-2.5 py-1 rounded-full bg-black/45 backdrop-blur-md text-xs text-slate-200 font-medium border border-white/10">
                  {heroItem.ProductionYear}
                </span>
              )}
              {heroItem.CommunityRating && (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-500/20 backdrop-blur-md text-xs text-amber-300 font-bold border border-amber-400/25">
                  <Star className="w-3 h-3 fill-amber-300" />
                  {heroItem.CommunityRating.toFixed(1)}
                </span>
              )}
              {heroItem.Genres?.slice(0, 2).map((g) => (
                <span
                  key={g}
                  className="px-2.5 py-1 rounded-full bg-white/10 backdrop-blur-md text-xs text-slate-200"
                >
                  {g}
                </span>
              ))}
            </div>

            <h1 className="text-2xl sm:text-4xl font-extrabold text-white tracking-tight drop-shadow-sm">
              {heroItem.SeriesName ? `${heroItem.SeriesName} · ${heroItem.Name}` : heroItem.Name}
            </h1>

            {heroItem.Overview && (
              <p className="text-xs sm:text-sm text-slate-200/90 line-clamp-2 leading-relaxed max-w-xl">
                {heroItem.Overview}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2.5 pt-2">
              <button
                onClick={() =>
                  heroItem.Type === "Series"
                    ? onNavigate({ kind: "item", itemId: heroItem.Id, initialItem: heroItem })
                    : onPlayItem(heroItem, false)
                }
                className="px-5 py-2.5 rounded-full bg-accent hover:opacity-95 active:scale-95 text-white text-sm font-semibold flex items-center gap-2 shadow-glow transition-all"
              >
                <Play className="w-4 h-4 fill-white" />
                {heroItem.Type === "Series" ? "进入选集" : "立即播放"}
              </button>

              {heroItem.Type !== "Series" && (
                <button
                  onClick={() => onPlayItem(heroItem, true)}
                  className="px-4 py-2.5 rounded-full bg-white/15 hover:bg-white/25 backdrop-blur-md border border-white/20 text-white text-sm font-medium flex items-center gap-2 transition active:scale-95"
                >
                  <Tv className="w-4 h-4 text-amber-300" />
                  MPV 播放
                </button>
              )}

              <button
                onClick={() =>
                  onNavigate({ kind: "item", itemId: heroItem.Id, initialItem: heroItem })
                }
                className="px-4 py-2.5 rounded-full bg-white/10 hover:bg-white/20 backdrop-blur-md text-slate-100 text-sm font-medium flex items-center gap-1.5 transition"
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
                  onClick={() =>
                    setHeroIdx((i) => (i - 1 + heroPool.length) % heroPool.length)
                  }
                  className="w-7 h-7 rounded-full bg-black/45 hover:bg-white/20 text-white flex items-center justify-center border border-white/15 transition"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  onClick={() => setHeroIdx((i) => (i + 1) % heroPool.length)}
                  className="w-7 h-7 rounded-full bg-black/45 hover:bg-white/20 text-white flex items-center justify-center border border-white/15 transition"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
              <div className="flex items-center gap-1.5">
                {heroPool.map((h, idx) => (
                  <button
                    key={h.Id}
                    onClick={() => setHeroIdx(idx)}
                    className={`h-1.5 rounded-full transition-all duration-300 ${
                      idx === heroIdx
                        ? "w-7 bg-white shadow"
                        : "w-2 bg-white/35 hover:bg-white/60"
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
          <div className="flex items-center gap-2">
            <span className="w-1 h-4 rounded-full bg-accent" />
            <h2 className="text-base font-bold text-ink flex items-center gap-2">
              <Compass className="w-4 h-4 text-accent" />
              媒体库专区
            </h2>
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
                  className="group relative h-24 rounded-2xl overflow-hidden bg-slate-900 border border-line-subtle hover:border-accent/60 text-left p-4 flex items-end transition-all duration-200 hover:-translate-y-0.5 shadow-soft hover:shadow-card"
                >
                  {img && (
                    <img
                      src={img}
                      alt={lib.Name}
                      className="absolute inset-0 w-full h-full object-cover opacity-55 group-hover:scale-105 transition-transform duration-500"
                    />
                  )}
                  <div className="absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-950/40 to-transparent" />
                  <div className="relative z-10 flex items-center justify-between w-full">
                    <span className="font-bold text-sm text-white tracking-wide">{lib.Name}</span>
                    <span className="w-6 h-6 rounded-full bg-white/15 backdrop-blur-md flex items-center justify-center text-white group-hover:bg-accent transition-colors">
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
            <span className="w-1 h-4 rounded-full bg-accent" />
            <h2 className="text-base font-bold text-ink">继续观看</h2>
          </div>
          <div className={`grid ${gridColsByDensity(uiConfig.posterDensity, true)} gap-4`}>
            {resumeList.map((item) => (
              <MediaCard
                key={item.Id}
                item={item}
                account={account}
                proxyPort={proxyPort}
                landscape
                onClick={(it) => onNavigate({ kind: "item", itemId: it.Id, initialItem: it })}
                onQuickPlay={(it) => onPlayItem(it, false)}
              />
            ))}
          </div>
        </section>
      )}

      {/* Next Up */}
      {nextUpList.length > 0 && (
        <section className="space-y-3.5">
          <div className="flex items-center gap-2">
            <span className="w-1 h-4 rounded-full bg-accent" />
            <h2 className="text-base font-bold text-ink">接下来观看</h2>
          </div>
          <div className={`grid ${gridColsByDensity(uiConfig.posterDensity, true)} gap-4`}>
            {nextUpList.map((item) => (
              <MediaCard
                key={item.Id}
                item={item}
                account={account}
                proxyPort={proxyPort}
                landscape
                onClick={(it) => onNavigate({ kind: "item", itemId: it.Id, initialItem: it })}
                onQuickPlay={(it) => onPlayItem(it, false)}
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
              <span className="w-1 h-4 rounded-full bg-accent" />
              <h2 className="text-base font-bold text-ink">最新入库 · {lib.Name}</h2>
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
                onClick={(it) => onNavigate({ kind: "item", itemId: it.Id, initialItem: it })}
                onQuickPlay={
                  item.Type === "Movie" || item.Type === "Episode"
                    ? (it) => onPlayItem(it, false)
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

export const LibraryBrowserView: React.FC<LibraryBrowserViewProps> = ({
  mode,
  library,
  account,
  proxyPort,
  uiConfig,
  onNavigate,
  onPlayItem,
}) => {
  const [items, setItems] = useState<MediaItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [sortBy, setSortBy] = useState("DateCreated");
  const [sortOrder, setSortOrder] = useState<"Descending" | "Ascending">("Descending");
  const [statusFilter, setStatusFilter] = useState<"all" | "unplayed" | "played" | "fav">("all");
  const [localFilterText, setLocalFilterText] = useState("");
  const [debouncedFilterText, setDebouncedFilterText] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedFilterText(localFilterText), 220);
    return () => clearTimeout(timer);
  }, [localFilterText]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const filtersArr: string[] = [];
        if (mode === "favorites" || statusFilter === "fav") filtersArr.push("IsFavorite");
        if (statusFilter === "unplayed") filtersArr.push("IsUnplayed");
        if (statusFilter === "played") filtersArr.push("IsPlayed");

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

        const res = await getItems(account, {
          parentId: mode === "library" ? library?.Id : undefined,
          includeItemTypes: includeTypes,
          recursive: true,
          sortBy,
          sortOrder,
          filters: filtersArr.join(",") || undefined,
          searchTerm: debouncedFilterText.trim() || undefined,
          limit: 120,
        });
        if (!cancelled) {
          setItems(res.Items);
          setTotal(res.TotalRecordCount);
        }
      } catch (error) {
        if (!cancelled) {
          console.error("Failed to load library items", error);
          setItems([]);
          setTotal(0);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [account.id, mode, library?.Id, sortBy, sortOrder, statusFilter, debouncedFilterText]);

  const title =
    mode === "favorites"
      ? "我的收藏"
      : mode === "collections"
        ? "影视合集"
        : library?.Name || "媒体库";

  return (
    <div className="p-6 lg:px-8 space-y-6 pb-28 animate-fade-in">
      <div className="flex flex-wrap items-center justify-between gap-4 bg-app-elevated/80 backdrop-blur-md border border-line-subtle rounded-2xl p-4 shadow-soft">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-accent/15 text-accent flex items-center justify-center">
            {mode === "favorites" ? (
              <Heart className="w-4 h-4 text-rose-500 fill-rose-500/20" />
            ) : (
              <FolderKanban className="w-4 h-4" />
            )}
          </div>
          <div>
            <h1 className="text-lg font-bold text-ink leading-tight">{title}</h1>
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
              className="h-8.5 py-1.5 pl-8 pr-3 rounded-xl bg-app-subtle border border-line-subtle text-xs text-ink placeholder:text-ink-muted outline-none focus:border-accent w-40"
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
      ) : items.length === 0 ? (
        <div className="py-20 text-center text-sm text-ink-muted">
          没有符合当前筛选条件的媒体内容
        </div>
      ) : (
        <div className={`grid ${gridColsByDensity(uiConfig.posterDensity)} gap-4`}>
          {items.map((item) => (
            <MediaCard
              key={item.Id}
              item={item}
              account={account}
              proxyPort={proxyPort}
              onClick={(it) => onNavigate({ kind: "item", itemId: it.Id, initialItem: it })}
              onQuickPlay={
                item.Type === "Movie" || item.Type === "Episode"
                  ? (it) => onPlayItem(it)
                  : undefined
              }
            />
          ))}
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
}> = ({
  initialQuery = "",
  account,
  proxyPort,
  uiConfig,
  onNavigate,
  onPlayItem,
  onPlayAudio,
}) => {
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<MediaItem[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setQuery(initialQuery);
  }, [initialQuery]);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    const t = setTimeout(async () => {
      setLoading(true);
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
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 240);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [query, account.id]);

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
            onChange={(e) => setQuery(e.target.value)}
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
            <img src={avatar} alt={person?.Name} className="w-full h-full object-cover" />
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
