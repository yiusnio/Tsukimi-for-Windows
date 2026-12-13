import React, { useEffect, useRef, useState } from "react";
import {
  Activity,
  CheckCircle2,
  Cpu,
  Download,
  Edit3,
  Image as ImageIcon,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  ActivityLogEntry,
  ItemImageInfo,
  MediaItem,
  RemoteImageInfo,
  RemoteSearchResult,
  ScheduledTask,
  ServerAccount,
  ServerSession,
  ServerSystemInfo,
} from "../types/media";
import {
  applyRemoteIdentify,
  buildImageUrl,
  deleteItemImage,
  downloadRemoteImage,
  getItemImages,
  getRemoteImages,
  getServerDashboardData,
  remoteIdentifySearch,
  triggerLibraryScan,
  triggerScheduledTask,
  updateItemMetadata,
  uploadLocalItemImage,
} from "../services/jellyfinApi";
import { SegmentedTabs, ToggleSwitch } from "./ui";
import { useModalA11y } from "./useModalA11y";

/* ==================== 1. METADATA EDIT MODAL ==================== */
export const MetadataEditModal: React.FC<{
  account: ServerAccount;
  item: MediaItem;
  onClose: () => void;
  onSaved: () => void;
}> = ({ account, item, onClose, onSaved }) => {
  const [name, setName] = useState(item.Name || "");
  const [originalTitle, setOriginalTitle] = useState(item.OriginalTitle || "");
  const [sortName, setSortName] = useState(item.SortName || "");
  const [year, setYear] = useState(item.ProductionYear ? String(item.ProductionYear) : "");
  const [rating, setRating] = useState(
    item.CommunityRating !== undefined ? String(item.CommunityRating) : ""
  );
  const [officialRating, setOfficialRating] = useState(item.OfficialRating || "");
  const [genres, setGenres] = useState((item.Genres || []).join(", "));
  const [tags, setTags] = useState((item.Tags || []).join(", "));
  const [overview, setOverview] = useState(item.Overview || "");
  const [lockData, setLockData] = useState(Boolean(item.LockData));
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { panelRef, titleId } = useModalA11y(onClose);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErr(null);
    try {
      await updateItemMetadata(account, item, {
        Name: name.trim(),
        OriginalTitle: originalTitle.trim() || undefined,
        SortName: sortName.trim() || undefined,
        ProductionYear: year ? Number(year) : undefined,
        CommunityRating: rating ? Number(rating) : undefined,
        OfficialRating: officialRating.trim() || undefined,
        Genres: genres
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        Tags: tags
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        Overview: overview,
        LockData: lockData,
      });
      onSaved();
      onClose();
    } catch (error: unknown) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/55 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-2xl rounded-3xl bg-app-elevated border border-line shadow-float overflow-hidden animate-fade-in"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-line-subtle">
          <div id={titleId} className="flex items-center gap-2 text-base font-bold text-ink">
            <Edit3 className="w-4 h-4 text-accent" />
            编辑媒体元数据 · {item.Name}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭对话框"
            className="p-1.5 rounded-lg hover:bg-app-hover text-ink-muted"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="p-6 space-y-4 max-h-[78vh] overflow-y-auto text-xs">
          {err && (
            <div className="p-3 rounded-xl bg-rose-500/12 border border-rose-500/25 text-rose-600 dark:text-rose-300">
              {err}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="text-ink-secondary font-medium block mb-1">展示标题</label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                className="w-full h-9 px-3 rounded-xl bg-app-subtle border border-line-subtle text-ink outline-none focus:border-accent"
              />
            </div>
            <div>
              <label className="text-ink-secondary font-medium block mb-1">
                原始片名 (Original Title)
              </label>
              <input
                value={originalTitle}
                onChange={(e) => setOriginalTitle(e.target.value)}
                className="w-full h-9 px-3 rounded-xl bg-app-subtle border border-line-subtle text-ink outline-none focus:border-accent"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="text-ink-secondary font-medium block mb-1">发行年份</label>
              <input
                type="number"
                value={year}
                onChange={(e) => setYear(e.target.value)}
                className="w-full h-9 px-3 rounded-xl bg-app-subtle border border-line-subtle text-ink outline-none"
              />
            </div>
            <div>
              <label className="text-ink-secondary font-medium block mb-1">社区评分</label>
              <input
                type="number"
                step="0.1"
                value={rating}
                onChange={(e) => setRating(e.target.value)}
                className="w-full h-9 px-3 rounded-xl bg-app-subtle border border-line-subtle text-ink outline-none"
              />
            </div>
            <div>
              <label className="text-ink-secondary font-medium block mb-1">内容分级</label>
              <input
                value={officialRating}
                onChange={(e) => setOfficialRating(e.target.value)}
                placeholder="PG-13 / R"
                className="w-full h-9 px-3 rounded-xl bg-app-subtle border border-line-subtle text-ink outline-none"
              />
            </div>
            <div>
              <label className="text-ink-secondary font-medium block mb-1">排序名称</label>
              <input
                value={sortName}
                onChange={(e) => setSortName(e.target.value)}
                className="w-full h-9 px-3 rounded-xl bg-app-subtle border border-line-subtle text-ink outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="text-ink-secondary font-medium block mb-1">
                流派分类 (逗号分隔)
              </label>
              <input
                value={genres}
                onChange={(e) => setGenres(e.target.value)}
                className="w-full h-9 px-3 rounded-xl bg-app-subtle border border-line-subtle text-ink outline-none"
              />
            </div>
            <div>
              <label className="text-ink-secondary font-medium block mb-1">
                自定义标签 (逗号分隔)
              </label>
              <input
                value={tags}
                onChange={(e) => setTags(e.target.value)}
                className="w-full h-9 px-3 rounded-xl bg-app-subtle border border-line-subtle text-ink outline-none"
              />
            </div>
          </div>

          <div>
            <label className="text-ink-secondary font-medium block mb-1">剧情简介</label>
            <textarea
              rows={4}
              value={overview}
              onChange={(e) => setOverview(e.target.value)}
              className="w-full p-3 rounded-xl bg-app-subtle border border-line-subtle text-ink outline-none focus:border-accent leading-relaxed"
            />
          </div>

          <ToggleSwitch
            checked={lockData}
            onChange={setLockData}
            label="锁定此条目元数据（防止后续全库扫描覆盖手动修改）"
          />

          <div className="flex justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-full bg-app-subtle hover:bg-app-hover text-ink-secondary font-medium"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 rounded-full bg-accent hover:opacity-95 text-white font-semibold flex items-center gap-1.5 shadow-glow"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              保存元数据
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

/* ==================== 2. REMOTE IDENTIFY / SCRAPE MODAL ==================== */
export const RemoteIdentifyModal: React.FC<{
  account: ServerAccount;
  item: MediaItem;
  onClose: () => void;
  onSaved: () => void;
}> = ({ account, item, onClose, onSaved }) => {
  const [name, setName] = useState(item.Name || "");
  const [year, setYear] = useState(item.ProductionYear ? String(item.ProductionYear) : "");
  const [tmdbId, setTmdbId] = useState(item.ProviderIds?.Tmdb || "");
  const [imdbId, setImdbId] = useState(item.ProviderIds?.Imdb || "");
  const [replaceImages, setReplaceImages] = useState(true);

  const [results, setResults] = useState<RemoteSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [applyingIdx, setApplyingIdx] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const { panelRef, titleId } = useModalA11y(onClose);

  const doSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setSearching(true);
    setErr(null);
    try {
      const list = await remoteIdentifySearch(account, item, {
        name: name.trim(),
        year: year ? Number(year) : undefined,
        tmdbId: tmdbId.trim(),
        imdbId: imdbId.trim(),
      });
      setResults(list);
    } catch (error: unknown) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      setSearching(false);
    }
  };

  useEffect(() => {
    doSearch();
  }, []);

  return (
    <div className="fixed inset-0 bg-black/55 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-3xl rounded-3xl bg-app-elevated border border-line shadow-float overflow-hidden animate-fade-in"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-line-subtle">
          <div id={titleId} className="text-base font-bold text-ink">
            远程识别刮削 (Identify) · {item.Name}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭对话框"
            className="p-1.5 rounded-lg hover:bg-app-hover text-ink-muted"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-4 max-h-[80vh] overflow-y-auto text-xs">
          <form onSubmit={doSearch} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="搜索片名..."
              className="sm:col-span-5 h-9 px-3 rounded-xl bg-app-subtle border border-line-subtle text-ink outline-none focus:border-accent"
            />
            <input
              value={year}
              onChange={(e) => setYear(e.target.value)}
              placeholder="年份"
              className="sm:col-span-2 h-9 px-3 rounded-xl bg-app-subtle border border-line-subtle text-ink outline-none"
            />
            <input
              value={tmdbId}
              onChange={(e) => setTmdbId(e.target.value)}
              placeholder="TMDB ID"
              className="sm:col-span-2 h-9 px-3 rounded-xl bg-app-subtle border border-line-subtle text-ink outline-none"
            />
            <input
              value={imdbId}
              onChange={(e) => setImdbId(e.target.value)}
              placeholder="IMDb ID"
              className="sm:col-span-3 h-9 px-3 rounded-xl bg-app-subtle border border-line-subtle text-ink outline-none"
            />
            <div className="sm:col-span-12 flex flex-wrap items-center justify-between gap-3 pt-1">
              <ToggleSwitch
                checked={replaceImages}
                onChange={setReplaceImages}
                label="同时下载并替换现有海报与背景图"
              />
              <button
                type="submit"
                disabled={searching}
                className="px-5 py-2 rounded-full bg-accent hover:opacity-95 text-white font-semibold flex items-center gap-1.5 shadow-glow"
              >
                {searching ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Search className="w-3.5 h-3.5" />
                )}
                查询刮削源
              </button>
            </div>
          </form>

          {err && (
            <div className="p-3 rounded-xl bg-rose-500/12 border border-rose-500/25 text-rose-600 dark:text-rose-300">
              {err}
            </div>
          )}

          <div className="space-y-2.5">
            {results.map((r, idx) => (
              <div
                key={idx}
                className="flex items-start gap-4 p-4 rounded-2xl bg-app-subtle border border-line-subtle"
              >
                {r.ImageUrl && (
                  <img
                    src={r.ImageUrl}
                    alt={r.Name}
                    className="w-16 h-24 rounded-xl object-cover bg-app-elevated shrink-0"
                  />
                )}
                <div className="flex-1 min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-ink">{r.Name}</span>
                    {r.ProductionYear && (
                      <span className="text-ink-muted">({r.ProductionYear})</span>
                    )}
                    {r.SearchProviderName && (
                      <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 text-[10px] font-bold">
                        {r.SearchProviderName}
                      </span>
                    )}
                  </div>
                  <p className="text-ink-secondary line-clamp-2">{r.Overview || "暂无简介"}</p>
                </div>
                <button
                  disabled={applyingIdx !== null}
                  onClick={async () => {
                    setApplyingIdx(idx);
                    try {
                      await applyRemoteIdentify(account, item.Id, r, replaceImages);
                      onSaved();
                      onClose();
                    } catch (error: unknown) {
                      setErr(error instanceof Error ? error.message : String(error));
                    } finally {
                      setApplyingIdx(null);
                    }
                  }}
                  className="px-4 py-2 rounded-full bg-accent text-white font-semibold shrink-0 hover:opacity-95"
                >
                  {applyingIdx === idx ? "应用中..." : "应用此结果"}
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

/* ==================== 3. IMAGE MANAGER MODAL ==================== */
export const ImageManagerModal: React.FC<{
  account: ServerAccount;
  proxyPort: number;
  item: MediaItem;
  onClose: () => void;
  onSaved: () => void;
}> = ({ account, proxyPort, item, onClose, onSaved }) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [imgType, setImgType] = useState<"Primary" | "Backdrop" | "Logo" | "Thumb">("Primary");
  const [currentImages, setCurrentImages] = useState<ItemImageInfo[]>([]);
  const [remoteImages, setRemoteImages] = useState<RemoteImageInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const imageRequestRef = useRef(0);
  const { panelRef, titleId } = useModalA11y(onClose);

  const loadImages = async () => {
    const requestId = ++imageRequestRef.current;
    setLoading(true);
    setImageError(null);
    try {
      const [cur, rem] = await Promise.all([
        getItemImages(account, item.Id),
        getRemoteImages(account, item, imgType),
      ]);
      if (requestId === imageRequestRef.current) {
        setCurrentImages(cur);
        setRemoteImages(rem);
      }
    } catch (error) {
      if (requestId === imageRequestRef.current) {
        setImageError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (requestId === imageRequestRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    void loadImages();
    return () => { imageRequestRef.current += 1; };
  }, [imgType, account.id, item.Id]);

  return (
    <div className="fixed inset-0 bg-black/55 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-4xl rounded-3xl bg-app-elevated border border-line shadow-float overflow-hidden animate-fade-in"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-line-subtle">
          <div id={titleId} className="flex items-center gap-2 text-base font-bold text-ink">
            <ImageIcon className="w-4 h-4 text-amber-500" />
            海报与剧照管理 · {item.Name}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭对话框"
            className="p-1.5 rounded-lg hover:bg-app-hover text-ink-muted"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5 max-h-[80vh] overflow-y-auto text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SegmentedTabs
              size="xs"
              value={imgType}
              onChange={setImgType}
              options={[
                { value: "Primary", label: "主海报" },
                { value: "Backdrop", label: "背景图" },
                { value: "Logo", label: "Logo" },
                { value: "Thumb", label: "缩略图" },
              ]}
            />

            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                onChange={(e) => {
                  const input = e.currentTarget;
                  const f = input.files?.[0];
                  if (!f) return;
                  if (f.size > 10 * 1024 * 1024) {
                    setImageError("图片超过 10 MiB 上限");
                    input.value = "";
                    return;
                  }
                  const reader = new FileReader();
                  setImageError(null);
                  setBusyMsg("正在上传本地图片...");
                  reader.onerror = () => {
                    setImageError("读取本地图片失败");
                    setBusyMsg(null);
                    input.value = "";
                  };
                  reader.onload = async () => {
                    try {
                      if (typeof reader.result !== "string") throw new Error("图片数据读取失败");
                      const bitmap = await createImageBitmap(f);
                      const validDimensions = bitmap.width > 0 && bitmap.height > 0 && bitmap.width <= 20000 && bitmap.height <= 20000;
                      bitmap.close();
                      if (!validDimensions) throw new Error("图片尺寸无效或超过 20000 × 20000 限制");
                      await uploadLocalItemImage(
                        account,
                        item.Id,
                        imgType,
                        f.type || "image/jpeg",
                        reader.result
                      );
                      onSaved();
                      await loadImages();
                    } catch (error) {
                      setImageError(error instanceof Error ? error.message : String(error));
                    } finally {
                      setBusyMsg(null);
                      input.value = "";
                    }
                  };
                  reader.readAsDataURL(f);
                }}
              />
              <button
                onClick={() => fileInputRef.current?.click()}
                className="px-4 py-1.5 rounded-full bg-accent/15 hover:bg-accent/25 text-accent font-semibold flex items-center gap-1.5"
              >
                <Upload className="w-3.5 h-3.5" /> 上传本地图片
              </button>

              {currentImages.some((c) => c.ImageType === imgType) && (
                <button
                  type="button"
                  disabled={busyMsg !== null}
                  onClick={async () => {
                    if (!window.confirm(`确定删除当前的 ${imgType} 图片吗？该操作会立即生效。`)) {
                      return;
                    }
                    setImageError(null);
                    setBusyMsg(`正在删除 ${imgType} 图片…`);
                    try {
                      await deleteItemImage(account, item.Id, imgType);
                      onSaved();
                      loadImages();
                    } catch (error) {
                      setImageError(error instanceof Error ? error.message : String(error));
                    } finally {
                      setBusyMsg(null);
                    }
                  }}
                  className="px-3.5 py-1.5 rounded-full bg-rose-500/12 hover:bg-rose-500/20 text-rose-500 font-medium flex items-center gap-1 disabled:opacity-40"
                >
                  <Trash2 className="w-3.5 h-3.5" /> 删除当前 {imgType}
                </button>
              )}
            </div>
          </div>

          {busyMsg && <div className="text-accent font-medium">{busyMsg}</div>}
          {imageError && (
            <div role="alert" className="text-rose-500 font-medium">图片操作失败：{imageError}</div>
          )}

          {/* Current Image Preview */}
          <div className="flex items-center gap-4 p-4 rounded-2xl bg-app-subtle border border-line-subtle">
            {(() => {
              const curUrl = buildImageUrl(
                account,
                proxyPort,
                item,
                imgType === "Backdrop" ? "Backdrop" : "Primary",
                400
              );
              return curUrl ? (
                <img
                  src={curUrl}
                  alt="current"
                  className="w-20 h-28 object-cover rounded-xl bg-app-elevated shadow-soft"
                />
              ) : (
                <div className="w-20 h-28 rounded-xl bg-app-elevated flex items-center justify-center text-ink-muted">
                  暂无图片
                </div>
              );
            })()}
            <div className="space-y-1">
              <div className="font-bold text-ink">当前已用图片信息</div>
              <div className="text-ink-secondary">
                已存在类型：{currentImages.map((i) => i.ImageType).join(", ") || "无"}
              </div>
            </div>
          </div>

          {/* Remote Searchable Artwork Grid */}
          <div className="space-y-2.5">
            <div className="font-bold text-ink">
              在线图库候选 (TMDB / Fanart.tv · {remoteImages.length})
            </div>
            {loading ? (
              <div className="py-10 flex items-center justify-center gap-2 text-ink-secondary">
                <Loader2 className="w-4 h-4 animate-spin text-accent" /> 正在搜寻在线高清图片...
              </div>
            ) : remoteImages.length === 0 ? (
              <div className="py-8 text-center text-ink-muted">未找到该类型的在线候选图片</div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
                {remoteImages.map((ri, idx) => (
                  <div
                    key={idx}
                    className="rounded-2xl overflow-hidden bg-app-subtle border border-line-subtle flex flex-col justify-between shadow-soft"
                  >
                    <img
                      src={ri.ThumbnailUrl || ri.Url}
                      alt="remote"
                      className="w-full aspect-[2/3] object-cover bg-app-elevated"
                    />
                    <div className="p-3 space-y-2">
                      <div className="flex justify-between text-[11px] text-ink-secondary">
                        <span>{ri.ProviderName || "Remote"}</span>
                        <span>
                          {ri.Width && ri.Height ? `${ri.Width}×${ri.Height}` : ""}
                        </span>
                      </div>
                      <button
                        onClick={async () => {
                          setBusyMsg("正在通知服务端下载并应用新海报...");
                          setImageError(null);
                          try {
                            await downloadRemoteImage(account, item.Id, imgType, ri.Url);
                            onSaved();
                            onClose();
                          } catch (error) {
                            setImageError(error instanceof Error ? error.message : String(error));
                          } finally {
                            setBusyMsg(null);
                          }
                        }}
                        className="w-full py-1.5 rounded-xl bg-accent hover:opacity-95 text-white font-semibold flex items-center justify-center gap-1"
                      >
                        <Download className="w-3.5 h-3.5" /> 选用此图
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

/* ==================== 4. SERVER ADMIN DASHBOARD VIEW ==================== */
export const ServerAdminView: React.FC<{ account: ServerAccount }> = ({ account }) => {
  const [info, setInfo] = useState<ServerSystemInfo | null>(null);
  const [sessions, setSessions] = useState<ServerSession[]>([]);
  const [tasks, setTasks] = useState<ScheduledTask[]>([]);
  const [activities, setActivities] = useState<ActivityLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<string | null>(null);
  const [dashboardError, setDashboardError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [runningTaskId, setRunningTaskId] = useState<string | null>(null);
  const dashboardRequestRef = useRef(0);
  const dashboardToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dashboardRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showDashboardToast = (message: string) => {
    setToast(message);
    if (dashboardToastTimerRef.current) clearTimeout(dashboardToastTimerRef.current);
    dashboardToastTimerRef.current = setTimeout(() => {
      setToast(null);
      dashboardToastTimerRef.current = null;
    }, 3000);
  };

  const loadDashboard = async () => {
    const requestId = ++dashboardRequestRef.current;
    setLoading(true);
    setDashboardError(null);
    try {
      const res = await getServerDashboardData(account);
      if (requestId !== dashboardRequestRef.current) return;
      setInfo(res.info);
      setSessions(res.sessions);
      setTasks(res.tasks);
      setActivities(res.activities);
    } catch (error) {
      if (requestId === dashboardRequestRef.current) {
        console.error("Failed to load server dashboard", error);
        setDashboardError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (requestId === dashboardRequestRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    void loadDashboard();
    return () => {
      dashboardRequestRef.current += 1;
      if (dashboardToastTimerRef.current) clearTimeout(dashboardToastTimerRef.current);
      if (dashboardRefreshTimerRef.current) clearTimeout(dashboardRefreshTimerRef.current);
    };
  }, [account.id]);

  if (loading && !info) {
    return (
      <div className="p-16 flex items-center justify-center text-ink-secondary gap-2">
        <Loader2 className="w-5 h-5 animate-spin text-accent" /> 正在获取服务器运行状态...
      </div>
    );
  }

  return (
    <div className="p-6 lg:px-8 space-y-7 pb-28 max-w-6xl animate-fade-in">
      <div className="rounded-3xl bg-app-elevated border border-line-subtle p-6 shadow-card flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-ink flex items-center gap-2.5">
            <ShieldCheck className="w-6 h-6 text-accent" />
            媒体服务器控制台
          </h1>
          <p className="text-xs sm:text-sm text-ink-secondary mt-1">
            管理库扫描计划任务、监控活跃播放会话与服务端运行信息
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            disabled={scanning}
            onClick={async () => {
              if (scanning) return;
              setScanning(true);
              try {
                await triggerLibraryScan(account);
                showDashboardToast("已触发全库媒体扫描任务");
              } catch (error) {
                setDashboardError(
                  `触发媒体库扫描失败：${error instanceof Error ? error.message : String(error)}`
                );
              } finally {
                setScanning(false);
              }
            }}
            className="px-5 py-2.5 rounded-full bg-accent hover:opacity-95 text-white text-xs font-semibold flex items-center gap-1.5 shadow-glow transition disabled:opacity-40"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${scanning ? "animate-spin" : ""}`} />
            {scanning ? "正在触发…" : "扫描全部媒体库"}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadDashboard()}
            className="px-4 py-2.5 rounded-full bg-app-subtle hover:bg-app-hover border border-line-subtle text-xs font-medium text-ink transition disabled:opacity-40"
          >
            {loading ? "刷新中…" : "刷新状态"}
          </button>
        </div>
      </div>

      {toast && (
        <div className="rounded-2xl bg-emerald-500/12 border border-emerald-500/25 px-4 py-3 text-xs text-emerald-700 dark:text-emerald-300 font-semibold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4" /> {toast}
        </div>
      )}

      {dashboardError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-300/60 dark:border-rose-400/30 bg-rose-50/80 dark:bg-rose-500/10 px-4 py-3 text-xs text-rose-700 dark:text-rose-200"
        >
          <span className="font-semibold">{dashboardError}</span>
          <button
            type="button"
            onClick={() => void loadDashboard()}
            className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg border border-rose-300/70 dark:border-rose-400/40 font-semibold hover:bg-rose-100/70 dark:hover:bg-rose-500/20 transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" /> 重新获取
          </button>
        </div>
      )}

      {/* System Summary Cards */}
      {info && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="rounded-2xl bg-app-elevated border border-line-subtle shadow-card p-5 space-y-1">
            <div className="text-xs text-ink-muted font-medium flex items-center gap-1.5">
              <Server className="w-3.5 h-3.5 text-accent" /> 服务器实例
            </div>
            <div className="text-lg font-extrabold text-ink">{info.ServerName}</div>
            <div className="text-xs text-ink-secondary">
              版本 v{info.Version} · {account.serverType.toUpperCase()}
            </div>
          </div>

          <div className="rounded-2xl bg-app-elevated border border-line-subtle shadow-card p-5 space-y-1">
            <div className="text-xs text-ink-muted font-medium flex items-center gap-1.5">
              <Cpu className="w-3.5 h-3.5 text-emerald-500" /> 宿主系统环境
            </div>
            <div className="text-base font-bold text-ink truncate">
              {info.OperatingSystemDisplayName || info.OperatingSystem || "Linux / NAS"}
            </div>
            <div className="text-xs text-ink-secondary">
              架构：{info.SystemArchitecture || "x64"}
            </div>
          </div>

          <div className="rounded-2xl bg-app-elevated border border-line-subtle shadow-card p-5 space-y-1">
            <div className="text-xs text-ink-muted font-medium flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5 text-amber-500" /> 活跃终端会话
            </div>
            <div className="text-lg font-extrabold text-ink">{sessions.length} 台在线设备</div>
            <div className="text-xs text-ink-secondary">
              正在播放：{sessions.filter((s) => s.NowPlayingItem).length} 路流
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Scheduled Tasks */}
        <div className="lg:col-span-7 space-y-3">
          <h2 className="text-sm font-bold text-ink">计划任务 ({tasks.length})</h2>
          <div className="rounded-2xl bg-app-elevated border border-line-subtle shadow-card divide-y divide-line-subtle overflow-hidden">
            {tasks.slice(0, 12).map((task) => (
              <div key={task.Id} className="p-4 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-bold text-ink">{task.Name}</div>
                  <div className="text-[11px] text-ink-secondary truncate mt-0.5">
                    {task.Description || task.Category}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={runningTaskId !== null}
                  onClick={async () => {
                    setRunningTaskId(task.Id);
                    try {
                      await triggerScheduledTask(account, task.Id);
                      showDashboardToast(`已启动任务：${task.Name}`);
                      if (dashboardRefreshTimerRef.current) clearTimeout(dashboardRefreshTimerRef.current);
                      dashboardRefreshTimerRef.current = setTimeout(() => {
                        dashboardRefreshTimerRef.current = null;
                        void loadDashboard();
                      }, 1000);
                    } catch (error) {
                      setDashboardError(
                        `启动任务「${task.Name}」失败：${error instanceof Error ? error.message : String(error)}`
                      );
                    } finally {
                      setRunningTaskId(null);
                    }
                  }}
                  className="px-3.5 py-1.5 rounded-full bg-app-subtle hover:bg-accent hover:text-white text-xs font-semibold text-ink flex items-center gap-1 shrink-0 transition disabled:opacity-40"
                >
                  <Play className="w-3 h-3" /> {runningTaskId === task.Id ? "启动中…" : "运行"}
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* Active Sessions & Recent Logs */}
        <div className="lg:col-span-5 space-y-5">
          <div className="space-y-2.5">
            <h2 className="text-sm font-bold text-ink">正在播放与活跃连接</h2>
            <div className="rounded-2xl bg-app-elevated border border-line-subtle shadow-card p-4 space-y-2.5">
              {sessions.slice(0, 6).map((s) => (
                <div
                  key={s.Id}
                  className="p-3 rounded-xl bg-app-subtle border border-line-subtle text-xs space-y-1"
                >
                  <div className="flex justify-between font-semibold text-ink">
                    <span>
                      {s.UserName || "匿名"} · {s.Client}
                    </span>
                    <span className="text-ink-muted">{s.DeviceName}</span>
                  </div>
                  {s.NowPlayingItem && (
                    <div className="text-accent font-medium truncate">
                      ▶ 正在播放：{s.NowPlayingItem.Name} (
                      {s.PlayState?.PlayMethod || "DirectPlay"})
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {activities.length > 0 && (
            <div className="space-y-2.5">
              <h2 className="text-sm font-bold text-ink">最近活动日志</h2>
              <div className="rounded-2xl bg-app-elevated border border-line-subtle shadow-card p-4 space-y-2.5 text-xs">
                {activities.slice(0, 6).map((act) => (
                  <div
                    key={act.Id}
                    className="text-ink-secondary border-b border-line-subtle pb-2 last:border-0 last:pb-0"
                  >
                    <div className="text-ink font-medium">{act.Name}</div>
                    <div className="text-[10px] text-ink-muted mt-0.5">
                      {new Date(act.Date).toLocaleString()}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
