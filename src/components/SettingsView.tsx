import React, { useEffect, useRef, useState } from "react";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import {
  ArrowUpCircle,
  Check,
  CheckCircle2,
  Download,
  FolderOpen,
  Globe,
  Loader2,
  MessageSquare,
  Monitor,
  MonitorPlay,
  Moon,
  Palette,
  RefreshCw,
  RotateCw,
  Save,
  Sun,
} from "lucide-react";
import {
  AppConfig,
  MpvInstallProgressEvent,
  PlayerAvailability,
  PlayerConfig,
} from "../types/media";
import {
  detectExternalPlayers,
  installPortableMpv,
  isTauriEnv,
  saveAppConfig,
  subscribeMpvInstallProgress,
} from "../services/bridge";
import {
  checkForUpdate,
  downloadAndInstallUpdate,
  getUpdateState,
  loadCurrentVersion,
  restartToApplyUpdate,
  subscribeUpdateState,
  updateChannelLabel,
  type UpdateState,
} from "../services/updater";
import { ACCENT_PRESETS, applyThemeToDom, SegmentedTabs, ToggleSwitch } from "./ui";

interface SettingsViewProps {
  config: AppConfig;
  onConfigChange: (next: AppConfig) => void;
}

const formatBytes = (n: number): string => {
  if (!n || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
};

export const SettingsView: React.FC<SettingsViewProps> = ({ config, onConfigChange }) => {
  const [draft, setDraft] = useState<AppConfig>(config);
  const [playerStatus, setPlayerStatus] = useState<PlayerAvailability | null>(null);
  const [keywordsText, setKeywordsText] = useState(
    (config.danmaku.blockKeywords || []).join(", ")
  );
  const [savedBanner, setSavedBanner] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [installingMpv, setInstallingMpv] = useState(false);
  const [mpvInstallProgress, setMpvInstallProgress] =
    useState<MpvInstallProgressEvent | null>(null);
  const [mpvInstallError, setMpvInstallError] = useState<string | null>(null);
  const [update, setUpdate] = useState<UpdateState>(getUpdateState());
  // 记录上一份「已同步」配置：外部 config 变化时据此判断本地是否存在未保存草稿
  const syncedConfigRef = useRef<AppConfig>(config);

  useEffect(() => {
    const isDirty = JSON.stringify(draft) !== JSON.stringify(syncedConfigRef.current);
    if (isDirty) {
      // 标题栏主题/强调色切换会写回 config；只合并外观字段，保留用户其它未保存编辑
      setDraft((prev) =>
        prev.ui.theme === config.ui.theme &&
        prev.ui.accentColor === config.ui.accentColor &&
        prev.ui.backdropBlur === config.ui.backdropBlur &&
        prev.ui.closeToTray === config.ui.closeToTray
          ? prev
          : {
              ...prev,
              ui: {
                ...prev.ui,
                theme: config.ui.theme,
                accentColor: config.ui.accentColor,
                backdropBlur: config.ui.backdropBlur,
                closeToTray: config.ui.closeToTray,
              },
            }
      );
    } else {
      setDraft(config);
      setKeywordsText((config.danmaku.blockKeywords || []).join(", "));
    }
    syncedConfigRef.current = config;
    detectExternalPlayers()
      .then(setPlayerStatus)
      .catch((error) => {
        setSaveError(
          `本地播放器检测失败：${error instanceof Error ? error.message : String(error)}`
        );
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config]);

  useEffect(() => {
    const unsubscribe = subscribeUpdateState(setUpdate);
    loadCurrentVersion();
    return unsubscribe;
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let alive = true;
    subscribeMpvInstallProgress((ev) => {
      if (alive) setMpvInstallProgress(ev);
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
  }, []);

  const persistPlayerPatchImmediately = async (patch: Partial<PlayerConfig>) => {
    setSaveError(null);
    const nextPlayer = { ...draft.player, ...patch };
    const nextCfg: AppConfig = { ...draft, player: nextPlayer };
    setDraft(nextCfg);
    try {
      const saved = await saveAppConfig(nextCfg);
      syncedConfigRef.current = saved;
      onConfigChange(saved);
      const status = await detectExternalPlayers();
      setPlayerStatus(status);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    }
  };

  const handleOneClickInstallMpv = async () => {
    if (!isTauriEnv() || installingMpv) return;
    setInstallingMpv(true);
    setMpvInstallError(null);
    setMpvInstallProgress({
      phase: "resolving",
      downloadedBytes: 0,
      totalBytes: 0,
      progress: 2,
      message: "正在连接官方构建源获取便携版 MPV…",
    });
    try {
      // 若用户刚在上方填了全局代理尚未点保存，先自动落盘以确保下载走该代理
      if (draft.ui.globalProxyUrl !== config.ui.globalProxyUrl) {
        const preSaved = await saveAppConfig({
          ...draft,
          ui: {
            ...draft.ui,
            globalProxyUrl: draft.ui.globalProxyUrl?.trim() || null,
          },
        });
        syncedConfigRef.current = preSaved;
        onConfigChange(preSaved);
      }
      const result = await installPortableMpv();
      syncedConfigRef.current = result.config;
      setDraft(result.config);
      setPlayerStatus(result.availability);
      onConfigChange(result.config);
      setSavedBanner(true);
      setTimeout(() => setSavedBanner(false), 3000);
    } catch (error) {
      setMpvInstallError(error instanceof Error ? error.message : String(error));
    } finally {
      setInstallingMpv(false);
    }
  };

  const updateAppearanceImmediately = async (patch: Partial<AppConfig["ui"]>) => {
    const nextUi = { ...draft.ui, ...patch };
    const nextCfg = { ...draft, ui: nextUi };
    setDraft(nextCfg);
    applyThemeToDom(nextUi.theme, nextUi.accentColor);
    const saved = await saveAppConfig(nextCfg);
    onConfigChange(saved);
  };

  const pickExe = async (field: "mpvPath" | "externalPlayerPath") => {
    if (!isTauriEnv()) return;
    const selected = await openFileDialog({
      multiple: false,
      filters: [{ name: "Windows Executable", extensions: ["exe"] }],
    });
    if (typeof selected === "string") {
      await persistPlayerPatchImmediately({ [field]: selected });
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setSavedBanner(false);
    setSaveError(null);
    try {
      const updated: AppConfig = {
        ...draft,
        danmaku: {
          ...draft.danmaku,
          blockKeywords: keywordsText
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        },
        ui: {
          ...draft.ui,
          globalProxyUrl: draft.ui.globalProxyUrl?.trim() || null,
        },
      };
      applyThemeToDom(updated.ui.theme, updated.ui.accentColor);
      const saved = await saveAppConfig(updated);
      onConfigChange(saved);
      syncedConfigRef.current = saved;
      setDraft(saved);
      setKeywordsText((saved.danmaku.blockKeywords || []).join(", "));
      setSavedBanner(true);
      setTimeout(() => setSavedBanner(false), 2500);

      try {
        const status = await detectExternalPlayers();
        setPlayerStatus(status);
      } catch (error) {
        setSaveError(
          `设置已保存，但本地播放器检测失败：${error instanceof Error ? error.message : String(error)}`
        );
      }
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto p-6 lg:px-8 space-y-6 pb-28 animate-fade-in">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-ink tracking-tight">外观与偏好设置</h1>
          <p className="text-xs sm:text-sm text-ink-secondary mt-1">
            实时切换日间/夜间主题与强调色，配置 MPV 硬件解码、弹幕源与网络代理
          </p>
        </div>

        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={saving}
          className="px-6 py-2.5 rounded-full bg-accent hover:opacity-95 active:scale-95 text-white text-sm font-semibold flex items-center gap-2 shadow-glow transition disabled:opacity-60 disabled:cursor-wait"
        >
          {saving ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Save className="w-4 h-4" />
          )}
          {saving ? "正在保存…" : "保存全部配置"}
        </button>
      </div>

      {savedBanner && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-2xl bg-status-success/10 border border-status-success/25 px-4 py-3 text-xs text-status-success font-semibold flex items-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4" /> 所有偏好设置已保存生效
        </div>
      )}

      {saveError && (
        <div role="alert" className="rounded-2xl bg-status-danger/10 border border-status-danger/25 px-4 py-3 text-xs text-status-danger font-medium">
          保存状态：{saveError}
        </div>
      )}

      {/* 1. Appearance & Day/Night Theme Studio */}
      <section className="rounded-3xl bg-app-elevated border border-line-subtle shadow-card p-6 space-y-6 text-xs">
        <h2 className="text-sm font-bold text-ink flex items-center gap-2">
          <Palette className="w-4 h-4 text-accent" />
          外观主题与色彩工作台（点击立即切换）
        </h2>

        {/* Visual Day / Night / System Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
          {(
            [
              {
                key: "light",
                title: "日间模式 · 晴昼云母",
                desc: "温润明亮的磨砂浅色界面",
                icon: <Sun className="w-4 h-4 text-amber-500" />,
                previewBg: "bg-[#f3f5fa] border-slate-200",
                previewCard: "bg-white border-slate-200/80",
                previewText: "bg-slate-800",
              },
              {
                key: "dark",
                title: "夜间模式 · 月见深空",
                desc: "深邃沉浸的暗夜影音观感",
                icon: <Moon className="w-4 h-4 text-indigo-400" />,
                previewBg: "bg-[#0b0e16] border-slate-800",
                previewCard: "bg-[#171c2b] border-white/10",
                previewText: "bg-slate-100",
              },
              {
                key: "system",
                title: "自动跟随 Windows 系统",
                desc: "随系统日出日落自动切换",
                icon: <Monitor className="w-4 h-4 text-accent" />,
                previewBg: "bg-gradient-to-r from-[#f3f5fa] to-[#0b0e16] border-slate-400/30",
                previewCard: "bg-white/80 dark:bg-slate-800/80 border-white/20",
                previewText: "bg-indigo-500",
              },
            ] as const
          ).map((card) => {
            const active = draft.ui.theme === card.key;
            return (
              <button
                key={card.key}
                type="button"
                onClick={() => updateAppearanceImmediately({ theme: card.key })}
                className={`text-left rounded-2xl p-3.5 border-2 transition-all ${
                  active
                    ? "border-accent bg-accent/5 shadow-soft"
                    : "border-line-subtle hover:border-line-strong bg-app-subtle/50"
                }`}
              >
                {/* Mini Window Mockup */}
                <div
                  className={`h-16 rounded-xl border p-2.5 flex flex-col justify-between mb-3 ${card.previewBg}`}
                >
                  <div className="flex items-center gap-1">
                    <span className="w-2 h-2 rounded-full bg-rose-400/80" />
                    <span className="w-2 h-2 rounded-full bg-amber-400/80" />
                    <span className="w-2 h-2 rounded-full bg-emerald-400/80" />
                  </div>
                  <div className={`h-7 rounded-lg border px-2 flex items-center gap-2 ${card.previewCard}`}>
                    <span className="w-3 h-3 rounded bg-indigo-500" />
                    <span className={`h-1.5 w-14 rounded-full opacity-75 ${card.previewText}`} />
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <span className="font-bold text-ink flex items-center gap-1.5">
                    {card.icon}
                    {card.title}
                  </span>
                  {active && (
                    <span className="w-4 h-4 rounded-full bg-accent text-white flex items-center justify-center">
                      <Check className="w-2.5 h-2.5 stroke-[3]" />
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-ink-muted mt-1">{card.desc}</div>
              </button>
            );
          })}
        </div>

        {/* Accent Color Swatches & Density */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5 pt-2 border-t border-line-subtle">
          <div>
            <label className="text-ink-secondary font-semibold block mb-2.5">
              主题强调色 (Accent Palette)
            </label>
            <div className="flex flex-wrap gap-2.5">
              {ACCENT_PRESETS.map((preset) => {
                const selected =
                  draft.ui.accentColor === preset.id ||
                  draft.ui.accentColor === preset.hex;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => updateAppearanceImmediately({ accentColor: preset.id })}
                    className={`flex items-center gap-2 px-3 py-1.5 rounded-full border transition ${
                      selected
                        ? "border-accent bg-accent/12 text-ink font-bold"
                        : "border-line-subtle bg-app-subtle text-ink-secondary hover:text-ink"
                    }`}
                  >
                    <span
                      className="w-3.5 h-3.5 rounded-full shadow-inner"
                      style={{ backgroundColor: preset.hex }}
                    />
                    <span>{preset.name}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="text-ink-secondary font-semibold block mb-2.5">
              海报墙网格密度
            </label>
            <SegmentedTabs
              value={draft.ui.posterDensity}
              onChange={(d) => updateAppearanceImmediately({ posterDensity: d })}
              options={[
                { value: "compact", label: "紧凑" },
                { value: "comfortable", label: "适中推荐" },
                { value: "spacious", label: "宽松大海报" },
              ]}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-line-subtle">
          <ToggleSwitch
            checked={draft.ui.backdropBlur}
            onChange={(v) => void updateAppearanceImmediately({ backdropBlur: v })}
            label="启用云母与毛玻璃半透明材质"
            description="在远程桌面或低功耗核显环境下关闭可降低合成渲染开销"
          />
          <ToggleSwitch
            checked={draft.ui.closeToTray}
            onChange={(v) => void updateAppearanceImmediately({ closeToTray: v })}
            label="关闭主窗口时隐藏到系统托盘"
            description="关闭此项后，点击右上角关闭按钮将直接退出应用"
          />
        </div>

        <div className="pt-2 border-t border-line-subtle">
          <label className="text-ink-secondary font-semibold block mb-1.5 flex items-center gap-1.5">
            <Globe className="w-3.5 h-3.5 text-accent" />
            全局默认代理 (当账号未配置独立代理时使用，同时作用于弹幕接口请求)
          </label>
          <input
            value={draft.ui.globalProxyUrl || ""}
            onChange={(e) =>
              setDraft({
                ...draft,
                ui: { ...draft.ui, globalProxyUrl: e.target.value },
              })
            }
            placeholder="http://127.0.0.1:7890 或 socks5://127.0.0.1:1080"
            className="w-full h-9.5 py-2 px-3.5 rounded-xl bg-app-subtle border border-line-subtle text-ink outline-none focus:border-accent"
          />
        </div>
      </section>

      {/* 2. Video Player & MPV Integration */}
      <section className="rounded-3xl bg-app-elevated border border-line-subtle shadow-card p-6 space-y-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-ink flex items-center gap-2">
            <MonitorPlay className="w-4 h-4 text-accent" />
            视频播放器与内嵌 MPV 硬解引擎
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            {playerStatus && (
              <span
                className={`px-3 py-1 rounded-full font-semibold ${
                  playerStatus.mpvFound
                    ? "bg-status-success/15 text-status-success"
                    : "bg-status-warn/15 text-status-warn"
                }`}
              >
                {playerStatus.mpvFound
                  ? `已就绪: ${playerStatus.mpvResolvedPath}`
                  : "尚未配置 MPV 引擎（点击右侧可一键自动下载启用）"}
              </span>
            )}

            {isTauriEnv() && (
              <button
                type="button"
                disabled={installingMpv}
                onClick={() => void handleOneClickInstallMpv()}
                className={`px-3.5 py-1.5 rounded-full font-semibold flex items-center gap-1.5 transition active:scale-95 disabled:opacity-60 disabled:cursor-wait ${
                  playerStatus?.mpvFound
                    ? "bg-app-subtle hover:bg-app-hover border border-line-subtle text-ink"
                    : "bg-accent hover:opacity-95 text-white shadow-glow"
                }`}
              >
                {installingMpv ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                {installingMpv
                  ? "正在下载安装 MPV…"
                  : playerStatus?.mpvFound
                    ? "更新便携版 MPV"
                    : "一键自动下载并配置 MPV"}
              </button>
            )}
          </div>
        </div>

        {(installingMpv || (mpvInstallProgress && mpvInstallProgress.phase === "done")) &&
          mpvInstallProgress && (
            <div className="rounded-2xl bg-accent/10 border border-accent/25 px-4 py-3 space-y-2">
              <div className="flex items-center justify-between text-[11px] font-semibold text-ink">
                <span>{mpvInstallProgress.message}</span>
                <span>
                  {mpvInstallProgress.totalBytes > 0
                    ? `${formatBytes(mpvInstallProgress.downloadedBytes)} / ${formatBytes(
                        mpvInstallProgress.totalBytes
                      )} · `
                    : ""}
                  {mpvInstallProgress.progress}%
                </span>
              </div>
              <div className="h-2 rounded-full bg-app-subtle overflow-hidden border border-line-subtle">
                <div
                  className="h-full bg-accent transition-all duration-200"
                  style={{ width: `${Math.max(3, mpvInstallProgress.progress)}%` }}
                />
              </div>
            </div>
          )}

        {mpvInstallError && (
          <div
            role="alert"
            className="rounded-2xl bg-status-danger/10 border border-status-danger/25 px-4 py-3 text-status-danger font-semibold"
          >
            MPV 自动安装失败：{mpvInstallError}
          </div>
        )}

        {playerStatus?.mpvConfiguredInvalid && draft.player.mpvPath.trim() && (
          <div
            role="alert"
            className="rounded-2xl bg-status-warn/12 border border-status-warn/30 px-4 py-2.5 text-status-warn font-medium"
          >
            指定路径下未找到可执行文件：{draft.player.mpvPath}（请点击「浏览」重新选中实际的 mpv.exe，或点击上方「一键自动下载并配置 MPV」）
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="text-ink-secondary font-medium block mb-1.5">
              点击主「播放」按钮时默认引擎（切换即时生效）
            </label>
            <select
              value={draft.player.defaultPlayer}
              onChange={(e) =>
                void persistPlayerPatchImmediately({
                  defaultPlayer: e.target.value as PlayerConfig["defaultPlayer"],
                })
              }
              className="w-full h-9.5 px-3 rounded-xl bg-app-subtle border border-line-subtle text-ink font-medium outline-none focus:border-accent"
            >
              <option value="mpv">
                MPV 内嵌原画硬解（推荐 · 同屏弹幕 + B 站控制栏 + 全格式/特效字幕）
              </option>
              <option value="builtin">内置 Web 双模式播放器（同屏弹幕 + 直连/HLS）</option>
              <option value="external">第三方独立外部播放器（PotPlayer / VLC）</option>
            </select>
          </div>

          <div>
            <label className="text-ink-secondary font-medium block mb-1.5">
              MPV 硬件解码模式 (--hwdec)
            </label>
            <select
              value={draft.player.hwdec}
              onChange={(e) =>
                void persistPlayerPatchImmediately({
                  hwdec: e.target.value,
                })
              }
              className="w-full h-9.5 px-3 rounded-xl bg-app-subtle border border-line-subtle text-ink font-medium outline-none focus:border-accent"
            >
              <option value="auto-safe">auto-safe (推荐)</option>
              <option value="d3d11va">d3d11va (Windows 原生 Direct3D 11)</option>
              <option value="nvdec">nvdec (NVIDIA 专用硬解)</option>
              <option value="no">关闭硬解 (软解)</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="text-ink-secondary font-medium block mb-1.5">
              MPV 可执行文件路径 (留空则自动查找便携版或系统 MPV)
            </label>
            <div className="flex gap-2">
              <input
                value={draft.player.mpvPath}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    player: { ...draft.player, mpvPath: e.target.value },
                  })
                }
                onBlur={() => {
                  if (draft.player.mpvPath !== config.player.mpvPath) {
                    void persistPlayerPatchImmediately({ mpvPath: draft.player.mpvPath });
                  }
                }}
                placeholder="留空自动使用一键下载的便携版 MPV"
                className="flex-1 h-9.5 px-3 rounded-xl bg-app-subtle border border-line-subtle text-ink outline-none focus:border-accent"
              />
              {isTauriEnv() && (
                <button
                  type="button"
                  onClick={() => void pickExe("mpvPath")}
                  className="px-3.5 h-9.5 rounded-xl bg-app-subtle hover:bg-app-hover border border-line-subtle text-ink font-medium flex items-center gap-1"
                >
                  <FolderOpen className="w-3.5 h-3.5" /> 浏览
                </button>
              )}
            </div>
          </div>

          <div>
            <label className="text-ink-secondary font-medium block mb-1.5">
              附加 MPV 启动参数 (留空即可，进阶可填 --vo=gpu-next)
            </label>
            <input
              value={draft.player.mpvExtraArgs}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  player: { ...draft.player, mpvExtraArgs: e.target.value },
                })
              }
              onBlur={() => {
                if (draft.player.mpvExtraArgs !== config.player.mpvExtraArgs) {
                  void persistPlayerPatchImmediately({
                    mpvExtraArgs: draft.player.mpvExtraArgs,
                  });
                }
              }}
              placeholder="--vo=gpu-next"
              className="w-full h-9.5 px-3 rounded-xl bg-app-subtle border border-line-subtle text-ink outline-none focus:border-accent"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-line-subtle">
          <div>
            <label className="text-ink-secondary font-medium block mb-1.5">
              首选音轨语言 (ISO 代码，逗号分隔)
            </label>
            <input
              value={draft.player.defaultAudioLang}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  player: { ...draft.player, defaultAudioLang: e.target.value },
                })
              }
              placeholder="chi,zho,jpn,eng"
              className="w-full h-9.5 px-3 rounded-xl bg-app-subtle border border-line-subtle text-ink outline-none focus:border-accent"
            />
          </div>

          <div>
            <label className="text-ink-secondary font-medium block mb-1.5">
              首选字幕语言 (ISO 代码，逗号分隔)
            </label>
            <input
              value={draft.player.defaultSubtitleLang}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  player: { ...draft.player, defaultSubtitleLang: e.target.value },
                })
              }
              placeholder="chi,zho,chs"
              className="w-full h-9.5 px-3 rounded-xl bg-app-subtle border border-line-subtle text-ink outline-none focus:border-accent"
            />
          </div>

          <div>
            <label className="text-ink-secondary font-medium block mb-1.5">
              串流码率上限 (限速自动走转码)
            </label>
            <select
              value={draft.player.maxStreamingBitrate ?? ""}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  player: {
                    ...draft.player,
                    maxStreamingBitrate: e.target.value ? Number(e.target.value) : null,
                  },
                })
              }
              className="w-full h-9.5 px-3 rounded-xl bg-app-subtle border border-line-subtle text-ink font-medium outline-none focus:border-accent"
            >
              <option value="">不限制 (原盘最高码率)</option>
              <option value="80000000">80 Mbps (4K 高码率)</option>
              <option value="40000000">40 Mbps (4K 标准)</option>
              <option value="20000000">20 Mbps (1080P 高清)</option>
              <option value="8000000">8 Mbps (1080P 均衡)</option>
              <option value="4000000">4 Mbps (720P 移动网络)</option>
            </select>
          </div>
        </div>

        <div className="space-y-2 pt-2 border-t border-line-subtle">
          <ToggleSwitch
            checked={draft.player.preferDirectPlay}
            onChange={(v) =>
              setDraft({
                ...draft,
                player: { ...draft.player, preferDirectPlay: v },
              })
            }
            label="优先原画直连 (Direct Play)"
            description="遇到 WebView 不支持的音频或杜比封装时自动无缝切换至服务端 HLS 转码"
          />
          <ToggleSwitch
            checked={draft.player.autoPlayNext}
            onChange={(v) =>
              setDraft({
                ...draft,
                player: { ...draft.player, autoPlayNext: v },
              })
            }
            label="剧集自动连播下一集"
          />
        </div>
      </section>

      {/* 3. Danmaku Engine & DandanPlay Source */}
      <section className="rounded-3xl bg-app-elevated border border-line-subtle shadow-card p-6 space-y-4 text-xs">
        <h2 className="text-sm font-bold text-ink flex items-center gap-2">
          <MessageSquare className="w-4 h-4 text-amber-500" />
          弹幕源与过滤规则
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className="text-ink-secondary font-medium block mb-1.5">
              弹弹Play 兼容 API 地址
            </label>
            <input
              value={draft.danmaku.apiBaseUrl}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  danmaku: { ...draft.danmaku, apiBaseUrl: e.target.value },
                })
              }
              placeholder="https://api.dandanplay.net"
              className="w-full h-9.5 px-3 rounded-xl bg-app-subtle border border-line-subtle text-ink outline-none focus:border-accent"
            />
          </div>
          <div>
            <label className="text-ink-secondary font-medium block mb-1.5">
              X-AppId (选填，自动签名)
            </label>
            <input
              value={draft.danmaku.appId}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  danmaku: { ...draft.danmaku, appId: e.target.value },
                })
              }
              className="w-full h-9.5 px-3 rounded-xl bg-app-subtle border border-line-subtle text-ink outline-none focus:border-accent"
            />
          </div>
          <div>
            <label className="text-ink-secondary font-medium block mb-1.5">
              AppSecret (选填)
            </label>
            <input
              type="password"
              value={draft.danmaku.appSecret}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  danmaku: { ...draft.danmaku, appSecret: e.target.value },
                })
              }
              className="w-full h-9.5 px-3 rounded-xl bg-app-subtle border border-line-subtle text-ink outline-none focus:border-accent"
            />
          </div>
        </div>

        <div>
          <label className="text-ink-secondary font-medium block mb-1.5">
            弹幕屏蔽关键词 (英文逗号分隔)
          </label>
          <input
            value={keywordsText}
            onChange={(e) => setKeywordsText(e.target.value)}
            placeholder="剧透, 打卡, 第一"
            className="w-full h-9.5 px-3 rounded-xl bg-app-subtle border border-line-subtle text-ink outline-none focus:border-accent"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-line-subtle">
          <ToggleSwitch
            checked={draft.danmaku.autoMatch}
            onChange={(v) =>
              setDraft({
                ...draft,
                danmaku: { ...draft.danmaku, autoMatch: v },
              })
            }
            label="开播自动匹配弹幕"
          />
          <ToggleSwitch
            checked={draft.danmaku.blockTop}
            onChange={(v) =>
              setDraft({
                ...draft,
                danmaku: { ...draft.danmaku, blockTop: v },
              })
            }
            label="屏蔽顶部固定弹幕"
          />
          <ToggleSwitch
            checked={draft.danmaku.blockBottom}
            onChange={(v) =>
              setDraft({
                ...draft,
                danmaku: { ...draft.danmaku, blockBottom: v },
              })
            }
            label="屏蔽底部固定弹幕"
          />
        </div>
      </section>

      {/* 4. In-app Updates */}
      <section className="rounded-3xl bg-app-elevated border border-line-subtle shadow-card p-6 space-y-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-ink flex items-center gap-2">
            <RefreshCw
              className={`w-4 h-4 text-accent ${update.phase === "checking" ? "animate-spin" : ""}`}
            />
            应用内更新
          </h2>
          <span className="px-3 py-1 rounded-full bg-app-subtle border border-line-subtle text-ink-secondary font-semibold">
            当前版本 v{update.currentVersion || "…"}
          </span>
        </div>

        <p className="text-ink-muted leading-relaxed">
          更新源：{updateChannelLabel()}。检出更新后自动校验 minisign 签名、下载安装包并以 Passive
          模式静默安装，重启后即进入新版本。
        </p>

        {update.phase === "available" && (
          <div className="rounded-2xl bg-accent/10 border border-accent/25 px-4 py-3 space-y-2">
            <div className="flex flex-wrap items-center gap-2 font-bold text-ink">
              <ArrowUpCircle className="w-4 h-4 text-accent" />
              发现新版本 v{update.latestVersion}
              {update.publishedAt && (
                <span className="text-[11px] font-medium text-ink-muted">
                  发布于 {new Date(update.publishedAt).toLocaleString()}
                </span>
              )}
            </div>
            {update.notes && (
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words text-[11px] leading-relaxed text-ink-secondary bg-app-subtle/60 rounded-xl p-3 border border-line-subtle font-sans">
                {update.notes}
              </pre>
            )}
          </div>
        )}

        {update.phase === "downloading" && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] text-ink-secondary font-semibold">
              <span>正在下载 v{update.latestVersion}…</span>
              <span>
                {formatBytes(update.downloadedBytes)}
                {update.totalBytes > 0 ? ` / ${formatBytes(update.totalBytes)}` : ""}
                {update.progress > 0 ? ` · ${update.progress}%` : ""}
              </span>
            </div>
            <div className="h-2 rounded-full bg-app-subtle overflow-hidden border border-line-subtle">
              <div
                className="h-full bg-accent transition-all duration-300"
                style={{ width: `${Math.max(update.progress, update.progress > 0 ? 3 : 0)}%` }}
              />
            </div>
          </div>
        )}

        {update.phase === "ready" && (
          <div className="rounded-2xl bg-status-success/10 border border-status-success/25 px-4 py-3 text-status-success font-semibold flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4" /> 安装包已下载完成，重启即可完成升级到 v
            {update.latestVersion}
          </div>
        )}

        {(update.phase === "uptodate" || update.phase === "idle") && update.lastCheckedAt && (
          <div className="text-status-success font-semibold flex items-center gap-1.5">
            <Check className="w-3.5 h-3.5" /> 已是最新版本（
            {new Date(update.lastCheckedAt).toLocaleTimeString()} 检查）
          </div>
        )}

        {update.phase === "error" && (
          <div className="rounded-2xl bg-status-danger/10 border border-status-danger/25 px-4 py-3 text-status-danger font-semibold break-all">
            更新失败：{update.error}
          </div>
        )}

        {update.phase === "unsupported" && (
          <div className="text-ink-muted">当前为浏览器预览环境，应用内更新仅在桌面客户端中可用。</div>
        )}

        <div className="flex flex-wrap gap-2.5 pt-1">
          <button
            type="button"
            onClick={() => checkForUpdate(false)}
            disabled={
              update.phase === "checking" ||
              update.phase === "downloading" ||
              update.phase === "unsupported"
            }
            className="px-4 py-2 rounded-full bg-app-subtle hover:bg-app-hover border border-line-subtle text-ink font-semibold flex items-center gap-2 disabled:opacity-50 transition"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${update.phase === "checking" ? "animate-spin" : ""}`}
            />
            {update.phase === "checking" ? "正在检查…" : "检查更新"}
          </button>

          {update.phase === "available" && (
            <button
              type="button"
              onClick={() => downloadAndInstallUpdate()}
              className="px-4 py-2 rounded-full bg-accent hover:opacity-95 active:scale-95 text-white font-semibold flex items-center gap-2 shadow-glow transition"
            >
              <Download className="w-3.5 h-3.5" /> 下载并安装 v{update.latestVersion}
            </button>
          )}

          {update.phase === "ready" && (
            <button
              type="button"
              onClick={() => restartToApplyUpdate()}
              className="px-4 py-2 rounded-full bg-accent hover:opacity-95 active:scale-95 text-white font-semibold flex items-center gap-2 shadow-glow transition"
            >
              <RotateCw className="w-3.5 h-3.5" /> 立即重启到新版本
            </button>
          )}
        </div>
      </section>
    </div>
  );
};
