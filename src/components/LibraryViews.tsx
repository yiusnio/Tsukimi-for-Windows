import React, { useEffect, useState } from "react";
import {
  ArrowUpDown,
  ChevronRight,
  Compass,
  Filter,
  FolderKanban,
  Heart,
  Loader2,
  Play,
  Search,
  Sparkles,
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
        const sections: { lib: MediaItem; items: MediaItem[] }[] = [];
        for (const lib of libraries.slice(0, 5)) {
          try {
            const latest = await getLatestMedia(account, lib.Id, 14);
            if (latest.length > 0) {
              sections.push({ lib, items: latest });
            }
          } catch {
            // ignore single library error
          }
        }
        if (!cancelled) {
          setResumeList(resumes);
          setNextUpList(nextUps);
          setLatestSections(sections);
          setHeroIdx(0);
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
  ].slice(0, 5);
  const heroItem = heroPool[heroIdx % Math.max(1, heroPool.length)];

  if (loading) {
    return (
      <div className="h-full flex items-center justify-center text-slate-400 gap-2">
        <Loader2 className="w-5 h-5 animate-spin text-indigo-400" />
        <span>正在加载媒体库首页...</span>
      </div>
    );
  }

  return (
    <div className="p-6 space-y-8 pb-24 animate-fade-in">
      {/* Featured Spotlight Hero */}
      {heroItem && (
        <div className="relative rounded-3xl overflow-hidden border border-white/[0.08] bg-[#161a28] min-h-[290px] flex items-end shadow-xl">
          {(() => {
            const bg =
              buildImageUrl(account, proxyPort, heroItem, "Backdrop", 1280) ||
              buildImageUrl(account, proxyPort, heroItem, "Primary", 800);
            return (
              bg && (
                <img
                  src={bg}
                  alt={heroItem.Name}
                  className="absolute inset-0 w-full h-full object-cover opacity-40 scale-105 blur-[1px]"
                />
              )
            );
          })()}
          <div className="absolute inset-0 bg-gradient-to-t from-[#0f1117] via-[#0f1117]/70 to-transparent" />
          <div className="absolute inset-0 bg-gradient-to-r from-[#0f1117]/95 via-[#0f1117]/60 to-transparent" />

          <div className="relative z-10 p-7 max-w-2xl space-y-3">
            <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-indigo-500/20 border border-indigo-400/30 text-xs text-indigo-200 font-medium">
              <Sparkles className="w-3.5 h-3.5 text-amber-300" />
              精选推荐 {heroItem.ProductionYear ? `· ${heroItem.ProductionYear}` : ""}
              {heroItem.CommunityRating ? ` · ★ ${heroItem.CommunityRating.toFixed(1)}` : ""}
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">
              {heroItem.SeriesName ? `${heroItem.SeriesName}：${heroItem.Name}` : heroItem.Name}
            </h1>
            {heroItem.Overview && (
              <p className="text-xs sm:text-sm text-slate-300 line-clamp-2 leading-relaxed">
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
                className="px-5 py-2.5 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white text-sm font-semibold flex items-center gap-2 shadow-lg shadow-indigo-950/60 transition"
              >
                <Play className="w-4 h-4 fill-white" />
                {heroItem.Type === "Series" ? "进入选集" : "立即播放"}
              </button>
              {heroItem.Type !== "Series" && (
                <button
                  onClick={() => onPlayItem(heroItem, true)}
                  className="px-4 py-2.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] border border-white/10 text-slate-100 text-sm font-medium flex items-center gap-2 transition"
                >
                  <Tv className="w-4 h-4 text-amber-300" />
                  MPV 播放
                </button>
              )}
              <button
                onClick={() =>
                  onNavigate({ kind: "item", itemId: heroItem.Id, initialItem: heroItem })
                }
                className="px-4 py-2.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.12] text-slate-200 text-sm transition"
              >
                查看详情
              </button>
            </div>
          </div>

          {heroPool.length > 1 && (
            <div className="absolute bottom-5 right-6 z-10 flex items-center gap-1.5">
              {heroPool.map((h, idx) => (
                <button
                  key={h.Id}
                  onClick={() => setHeroIdx(idx)}
                  className={`h-1.5 rounded-full transition-all ${
                    idx === heroIdx ? "w-6 bg-indigo-400" : "w-2 bg-white/30 hover:bg-white/50"
                  }`}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {/* Media Libraries Quick Cards */}
      {libraries.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
            <Compass className="w-4 h-4 text-indigo-400" />
            媒体库分类
          </h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3.5">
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
                  className="group relative h-24 rounded-2xl overflow-hidden bg-[#191d2b] border border-white/[0.07] hover:border-indigo-400/50 text-left p-4 flex items-end transition shadow"
                >
                  {img && (
                    <img
                      src={img}
                      alt={lib.Name}
                      className="absolute inset-0 w-full h-full object-cover opacity-35 group-hover:scale-105 transition-transform duration-300"
                    />
                  )}
                  <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/35 to-transparent" />
                  <div className="relative z-10 flex items-center justify-between w-full">
                    <span className="font-semibold text-sm text-white">{lib.Name}</span>
                    <ChevronRight className="w-4 h-4 text-slate-300 group-hover:translate-x-0.5 transition" />
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Continue Watching */}
      {resumeList.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-base font-semibold text-slate-100">继续观看</h2>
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
        <section className="space-y-3">
          <h2 className="text-base font-semibold text-slate-100">接下来观看 (Next Up)</h2>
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
        <section key={lib.Id} className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-100">最新添加 · {lib.Name}</h2>
            <button
              onClick={() =>
                lib.CollectionType === "music"
                  ? onNavigate({ kind: "music" })
                  : onNavigate({ kind: "library", library: lib })
              }
              className="text-xs text-indigo-300 hover:text-indigo-200 flex items-center gap-1"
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
          searchTerm: localFilterText.trim() || undefined,
          limit: 120,
        });
        if (!cancelled) {
          setItems(res.Items);
          setTotal(res.TotalRecordCount);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [account.id, mode, library?.Id, sortBy, sortOrder, statusFilter, localFilterText]);

  const title =
    mode === "favorites"
      ? "我的收藏"
      : mode === "collections"
        ? "影视合集 (BoxSets)"
        : library?.Name || "媒体库";

  return (
    <div className="p-6 space-y-6 pb-24 animate-fade-in">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2.5">
          {mode === "favorites" ? (
            <Heart className="w-5 h-5 text-rose-400 fill-rose-400/20" />
          ) : (
            <FolderKanban className="w-5 h-5 text-indigo-400" />
          )}
          <h1 className="text-xl font-bold text-slate-100">{title}</h1>
          <span className="text-xs px-2 py-0.5 rounded-full bg-white/[0.06] text-slate-400">
            共 {total} 项
          </span>
        </div>

        {/* Filter & Sort Toolbar */}
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={localFilterText}
            onChange={(e) => setLocalFilterText(e.target.value)}
            placeholder="在当前列表中筛选..."
            className="h-8 px-3 rounded-lg bg-white/[0.05] border border-white/10 text-xs text-slate-100 outline-none focus:border-indigo-400 w-44"
          />

          <div className="flex items-center rounded-lg bg-white/[0.04] p-0.5 border border-white/[0.07] text-xs">
            {(
              [
                ["all", "全部"],
                ["unplayed", "未看"],
                ["played", "已看"],
                ["fav", "收藏"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setStatusFilter(key)}
                className={`px-2.5 py-1 rounded-md transition ${
                  statusFilter === key
                    ? "bg-indigo-500 text-white font-medium"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            <Filter className="w-3.5 h-3.5 text-slate-400" />
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              className="h-8 px-2.5 rounded-lg bg-[#151926] border border-white/10 text-xs text-slate-200 outline-none"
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
              className="h-8 px-2.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-xs text-slate-200 flex items-center gap-1"
            >
              <ArrowUpDown className="w-3.5 h-3.5" />
              {sortOrder === "Descending" ? "降序" : "升序"}
            </button>
          </div>
        </div>
      </div>

      {loading ? (
        <div className="py-20 flex items-center justify-center text-slate-400 gap-2">
          <Loader2 className="w-5 h-5 animate-spin text-indigo-400" />
          <span>加载中...</span>
        </div>
      ) : items.length === 0 ? (
        <div className="py-20 text-center text-sm text-slate-500">没有符合筛选条件的媒体内容</div>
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
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 260);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [query, account.id]);

  const videos = results.filter((i) => i.Type === "Movie" || i.Type === "Series" || i.Type === "BoxSet");
  const episodes = results.filter((i) => i.Type === "Episode");
  const music = results.filter((i) => i.Type === "MusicAlbum" || i.Type === "Audio");

  return (
    <div className="p-6 space-y-6 pb-24 animate-fade-in">
      <div className="max-w-2xl">
        <h1 className="text-xl font-bold text-slate-100 mb-3 flex items-center gap-2">
          <Search className="w-5 h-5 text-indigo-400" />
          全局媒体检索
        </h1>
        <input
          type="text"
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="输入片名、原名、剧集标题、专辑或歌曲关键词..."
          className="w-full h-11 px-4 rounded-2xl bg-[#171b29] border border-white/10 focus:border-indigo-400 text-sm text-slate-100 outline-none shadow-inner"
        />
      </div>

      {loading ? (
        <div className="py-12 flex items-center gap-2 text-slate-400">
          <Loader2 className="w-4 h-4 animate-spin text-indigo-400" /> 正在检索...
        </div>
      ) : !query.trim() ? (
        <div className="py-12 text-sm text-slate-500">输入关键词即可跨电影、剧集、单集与音乐库实时搜索</div>
      ) : results.length === 0 ? (
        <div className="py-12 text-sm text-slate-400">未找到与「{query}」匹配的媒体条目</div>
      ) : (
        <div className="space-y-8">
          {videos.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-sm font-semibold text-slate-300">电影、剧集与合集 ({videos.length})</h2>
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
              <h2 className="text-sm font-semibold text-slate-300">单集 ({episodes.length})</h2>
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
              <h2 className="text-sm font-semibold text-slate-300">音乐专辑与单曲 ({music.length})</h2>
              <div className={`grid ${gridColsByDensity(uiConfig.posterDensity)} gap-4`}>
                {music.map((item) => (
                  <MediaCard
                    key={item.Id}
                    item={item}
                    account={account}
                    proxyPort={proxyPort}
                    onClick={(it) =>
                      it.Type === "Audio"
                        ? onPlayAudio(it, music.filter((m) => m.Type === "Audio"))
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
      <div className="p-12 flex items-center justify-center text-slate-400 gap-2">
        <Loader2 className="w-5 h-5 animate-spin text-indigo-400" /> 加载演职员资料...
      </div>
    );
  }

  const avatar = person ? buildImageUrl(account, proxyPort, person, "Primary", 400) : null;

  return (
    <div className="p-6 space-y-8 pb-24 animate-fade-in">
      <div className="flex flex-col sm:flex-row items-start gap-6 bg-[#161925] border border-white/[0.06] rounded-3xl p-6">
        <div className="w-32 h-44 rounded-2xl overflow-hidden bg-slate-800 shrink-0 flex items-center justify-center border border-white/10">
          {avatar ? (
            <img src={avatar} alt={person?.Name} className="w-full h-full object-cover" />
          ) : (
            <User className="w-12 h-12 text-slate-500" />
          )}
        </div>
        <div className="space-y-2.5">
          <h1 className="text-2xl font-bold text-white">{person?.Name || personName}</h1>
          <p className="text-sm text-slate-300 leading-relaxed max-w-3xl">
            {person?.Overview || "暂无该演职员的文字简介。"}
          </p>
        </div>
      </div>

      <section className="space-y-3">
        <h2 className="text-base font-semibold text-slate-100">参与作品 ({works.length})</h2>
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
