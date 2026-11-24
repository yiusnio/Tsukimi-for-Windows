import React, { useEffect, useState } from "react";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import {
  CheckCircle2,
  FolderOpen,
  Globe,
  MessageSquare,
  MonitorPlay,
  Palette,
  Save,
} from "lucide-react";
import { AppConfig, PlayerAvailability } from "../types/media";
import { detectExternalPlayers, isTauriEnv, saveAppConfig } from "../services/bridge";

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
    const saved = await saveAppConfig(updated);
    onConfigChange(saved);
    const status = await detectExternalPlayers();
    setPlayerStatus(status);
    setSavedBanner(true);
    setTimeout(() => setSavedBanner(false), 2500);
  };

  return (
    <div className="max-w-4xl mx-auto p-6 space-y-6 pb-28 animate-fade-in">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">应用偏好设置</h1>
          <p className="text-xs text-slate-400 mt-1">
            配置内置/MPV 播放引擎、弹幕源签名、界面海报密度与全局网络代理
          </p>
        </div>

        <button
          onClick={handleSave}
          className="px-5 py-2.5 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white text-sm font-semibold flex items-center gap-2 shadow-lg transition"
        >
          <Save className="w-4 h-4" /> 保存全部设置
        </button>
      </div>

      {savedBanner && (
        <div className="rounded-xl bg-emerald-500/15 border border-emerald-400/30 px-4 py-2.5 text-xs text-emerald-200 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4" /> 配置已保存并立即生效
        </div>
      )}

      {/* 1. Video Player & MPV Integration */}
      <section className="rounded-2xl bg-[#161925] border border-white/[0.06] p-5 space-y-4 text-xs">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <MonitorPlay className="w-4 h-4 text-indigo-400" />
            视频播放器与本地 MPV 联动
          </h2>
          {playerStatus && (
            <span
              className={`px-2.5 py-0.5 rounded-full font-medium ${
                playerStatus.mpvFound
                  ? "bg-emerald-500/20 text-emerald-300"
                  : "bg-amber-500/15 text-amber-300"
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
            <label className="text-slate-300 block mb-1">点击主「播放」按钮时默认引擎</label>
            <select
              value={draft.player.defaultPlayer}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  player: { ...draft.player, defaultPlayer: e.target.value as any },
                })
              }
              className="w-full h-9 px-3 rounded-xl bg-[#0f1117] border border-white/10 text-slate-200 outline-none"
            >
              <option value="builtin">内置双模式播放器（支持同屏弹幕 + 直连/HLS）</option>
              <option value="mpv">本地 MPV 播放器（通过 Windows 命名管道同步进度）</option>
              <option value="external">第三方外部播放器（PotPlayer / VLC）</option>
            </select>
          </div>

          <div>
            <label className="text-slate-300 block mb-1">MPV 硬件解码模式 (--hwdec)</label>
            <select
              value={draft.player.hwdec}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  player: { ...draft.player, hwdec: e.target.value },
                })
              }
              className="w-full h-9 px-3 rounded-xl bg-[#0f1117] border border-white/10 text-slate-200 outline-none"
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
            <label className="text-slate-300 block mb-1">
              MPV 可执行文件路径 (留空则自动从 PATH / Scoop / WinGet 查找)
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
                className="flex-1 h-9 px-3 rounded-xl bg-black/30 border border-white/10 text-slate-100 outline-none"
              />
              {isTauriEnv() && (
                <button
                  type="button"
                  onClick={() => pickExe("mpvPath")}
                  className="px-3 h-9 rounded-xl bg-white/10 hover:bg-white/15 text-slate-200 flex items-center gap-1"
                >
                  <FolderOpen className="w-3.5 h-3.5" /> 浏览
                </button>
              )}
            </div>
          </div>

          <div>
            <label className="text-slate-300 block mb-1">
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
              className="w-full h-9 px-3 rounded-xl bg-black/30 border border-white/10 text-slate-100 outline-none"
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-6 pt-1">
          <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.player.preferDirectPlay}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  player: { ...draft.player, preferDirectPlay: e.target.checked },
                })
              }
            />
            内置播放器优先尝试原画直连 (Direct Play)，遇到不支持编码再自动回退 HLS
          </label>

          <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.player.autoPlayNext}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  player: { ...draft.player, autoPlayNext: e.target.checked },
                })
              }
            />
            剧集播放完毕后自动连播下一集
          </label>
        </div>
      </section>

      {/* 2. Danmaku Engine & DandanPlay Source */}
      <section className="rounded-2xl bg-[#161925] border border-white/[0.06] p-5 space-y-4 text-xs">
        <h2 className="text-sm font-bold text-white flex items-center gap-2">
          <MessageSquare className="w-4 h-4 text-amber-300" />
          弹幕源与过滤设置
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className="text-slate-300 block mb-1">
              弹弹Play 兼容 API 地址 (支持自建反代)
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
              className="w-full h-9 px-3 rounded-xl bg-black/30 border border-white/10 text-slate-100 outline-none"
            />
          </div>
          <div>
            <label className="text-slate-300 block mb-1">X-AppId (选填，自动计算签名)</label>
            <input
              value={draft.danmaku.appId}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  danmaku: { ...draft.danmaku, appId: e.target.value },
                })
              }
              className="w-full h-9 px-3 rounded-xl bg-black/30 border border-white/10 text-slate-100 outline-none"
            />
          </div>
          <div>
            <label className="text-slate-300 block mb-1">AppSecret (选填)</label>
            <input
              type="password"
              value={draft.danmaku.appSecret}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  danmaku: { ...draft.danmaku, appSecret: e.target.value },
                })
              }
              className="w-full h-9 px-3 rounded-xl bg-black/30 border border-white/10 text-slate-100 outline-none"
            />
          </div>
        </div>

        <div>
          <label className="text-slate-300 block mb-1">弹幕屏蔽关键词 (英文逗号分隔)</label>
          <input
            value={keywordsText}
            onChange={(e) => setKeywordsText(e.target.value)}
            placeholder="剧透, 打卡, 第一"
            className="w-full h-9 px-3 rounded-xl bg-black/30 border border-white/10 text-slate-100 outline-none"
          />
        </div>

        <div className="flex flex-wrap gap-6">
          <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.danmaku.autoMatch}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  danmaku: { ...draft.danmaku, autoMatch: e.target.checked },
                })
              }
            />
            开播时自动按剧名与集数匹配弹幕
          </label>
          <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.danmaku.blockTop}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  danmaku: { ...draft.danmaku, blockTop: e.target.checked },
                })
              }
            />
            屏蔽顶部固定弹幕
          </label>
          <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.danmaku.blockBottom}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  danmaku: { ...draft.danmaku, blockBottom: e.target.checked },
                })
              }
            />
            屏蔽底部固定弹幕
          </label>
        </div>
      </section>

      {/* 3. UI & Global Proxy */}
      <section className="rounded-2xl bg-[#161925] border border-white/[0.06] p-5 space-y-4 text-xs">
        <h2 className="text-sm font-bold text-white flex items-center gap-2">
          <Palette className="w-4 h-4 text-emerald-400" />
          界面布局与全局网络代理
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="text-slate-300 block mb-1">海报墙网格密度</label>
            <select
              value={draft.ui.posterDensity}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  ui: { ...draft.ui, posterDensity: e.target.value as any },
                })
              }
              className="w-full h-9 px-3 rounded-xl bg-[#0f1117] border border-white/10 text-slate-200 outline-none"
            >
              <option value="compact">紧凑 (同屏展示更多海报)</option>
              <option value="comfortable">适中 (默认推荐)</option>
              <option value="spacious">宽松 (大尺寸海报预览)</option>
            </select>
          </div>

          <div>
            <label className="text-slate-300 block mb-1 flex items-center gap-1">
              <Globe className="w-3.5 h-3.5 text-indigo-300" />
              全局默认代理 (当账号未设独立代理时生效，也用于弹幕接口请求)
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
              className="w-full h-9 px-3 rounded-xl bg-black/30 border border-white/10 text-slate-100 outline-none"
            />
          </div>
        </div>
      </section>
    </div>
  );
};
