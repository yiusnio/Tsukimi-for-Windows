import React, { useEffect, useState } from "react";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import {
  Check,
  CheckCircle2,
  FolderOpen,
  Globe,
  MessageSquare,
  Monitor,
  MonitorPlay,
  Moon,
  Palette,
  Save,
  Sun,
} from "lucide-react";
import { AppConfig, PlayerAvailability } from "../types/media";
import { detectExternalPlayers, isTauriEnv, saveAppConfig } from "../services/bridge";
import { ACCENT_PRESETS, applyThemeToDom, SegmentedTabs, ToggleSwitch } from "./ui";

interface SettingsViewProps {
  config: AppConfig;
  onConfigChange: (next: AppConfig) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({ config, onConfigChange }) => {
  const [draft, setDraft] = useState<AppConfig>(config);
  const [playerStatus, setPlayerStatus] = useState<PlayerAvailability | null>(null);
  const [keywordsText, setKeywordsText] = useState(
    (config.danmaku.blockKeywords || []).join(", ")
  );
  const [savedBanner, setSavedBanner] = useState(false);

  useEffect(() => {
    setDraft(config);
    setKeywordsText((config.danmaku.blockKeywords || []).join(", "));
    detectExternalPlayers().then(setPlayerStatus);
  }, [config]);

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
      setDraft({
        ...draft,
        player: { ...draft.player, [field]: selected },
      });
    }
  };

  const handleSave = async () => {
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
    const status = await detectExternalPlayers();
    setPlayerStatus(status);
    setSavedBanner(true);
    setTimeout(() => setSavedBanner(false), 2500);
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
          onClick={handleSave}
          className="px-6 py-2.5 rounded-full bg-accent hover:opacity-95 active:scale-95 text-white text-sm font-semibold flex items-center gap-2 shadow-glow transition"
        >
          <Save className="w-4 h-4" /> 保存全部配置
        </button>
      </div>

      {savedBanner && (
        <div className="rounded-2xl bg-emerald-500/12 border border-emerald-500/25 px-4 py-3 text-xs text-emerald-700 dark:text-emerald-300 font-semibold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4" /> 所有偏好设置已保存生效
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
            视频播放器与本地 MPV 联动
          </h2>
          {playerStatus && (
            <span
              className={`px-3 py-1 rounded-full font-semibold ${
                playerStatus.mpvFound
                  ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                  : "bg-amber-500/15 text-amber-600 dark:text-amber-300"
              }`}
            >
              {playerStatus.mpvFound
                ? `已就绪: ${playerStatus.mpvResolvedPath}`
                : "未自动检测到 mpv.exe（可手动指定或执行 winget install mpv）"}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="text-ink-secondary font-medium block mb-1.5">
              点击主「播放」按钮时默认引擎
            </label>
            <select
              value={draft.player.defaultPlayer}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  player: { ...draft.player, defaultPlayer: e.target.value as any },
                })
              }
              className="w-full h-9.5 px-3 rounded-xl bg-app-subtle border border-line-subtle text-ink font-medium outline-none focus:border-accent"
            >
              <option value="builtin">内置双模式播放器（支持同屏弹幕 + 直连/HLS）</option>
              <option value="mpv">本地 MPV 播放器（通过 Windows 命名管道同步进度）</option>
              <option value="external">第三方外部播放器（PotPlayer / VLC）</option>
            </select>
          </div>

          <div>
            <label className="text-ink-secondary font-medium block mb-1.5">
              MPV 硬件解码模式 (--hwdec)
            </label>
            <select
              value={draft.player.hwdec}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  player: { ...draft.player, hwdec: e.target.value },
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
              MPV 可执行文件路径 (留空则自动查找)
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
                placeholder="C:\Program Files\mpv\mpv.exe"
                className="flex-1 h-9.5 px-3 rounded-xl bg-app-subtle border border-line-subtle text-ink outline-none focus:border-accent"
              />
              {isTauriEnv() && (
                <button
                  type="button"
                  onClick={() => pickExe("mpvPath")}
                  className="px-3.5 h-9.5 rounded-xl bg-app-subtle hover:bg-app-hover border border-line-subtle text-ink font-medium flex items-center gap-1"
                >
                  <FolderOpen className="w-3.5 h-3.5" /> 浏览
                </button>
              )}
            </div>
          </div>

          <div>
            <label className="text-ink-secondary font-medium block mb-1.5">
              附加 MPV 启动参数 (如 --vo=gpu-next --profile=gpu-hq)
            </label>
            <input
              value={draft.player.mpvExtraArgs}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  player: { ...draft.player, mpvExtraArgs: e.target.value },
                })
              }
              placeholder="--vo=gpu-next"
              className="w-full h-9.5 px-3 rounded-xl bg-app-subtle border border-line-subtle text-ink outline-none focus:border-accent"
            />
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
    </div>
  );
};
