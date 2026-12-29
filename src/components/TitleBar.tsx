import React, { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Minus,
  Monitor,
  Moon,
  Pause,
  Play,
  Search,
  Square,
  Sun,
  Tv,
  X,
} from "lucide-react";
import { MpvControlAction, MpvProgressEvent, ServerAccount, UiConfig } from "../types/media";
import { isTauriEnv, sendMpvCommand } from "../services/bridge";

interface TitleBarProps {
  canGoBack: boolean;
  canGoForward: boolean;
  onBack: () => void;
  onForward: () => void;
  onSearchSubmit: (q: string) => void;
  searchValue: string;
  onSearchChange: (q: string) => void;
  activeAccount: ServerAccount | null;
  onOpenAccounts: () => void;
  mpvStatus: MpvProgressEvent | null;
  theme: UiConfig["theme"];
  onCycleTheme: () => void;
}

function formatSec(sec: number): string {
  if (!sec || sec < 0) return "00:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export const TitleBar: React.FC<TitleBarProps> = ({
  canGoBack,
  canGoForward,
  onBack,
  onForward,
  onSearchSubmit,
  searchValue,
  onSearchChange,
  activeAccount,
  onOpenAccounts,
  mpvStatus,
  theme,
  onCycleTheme,
}) => {
  const searchInput = searchValue;
  const searchRef = useRef<HTMLInputElement | null>(null);
  /** MPV 控制命令的进行中/失败状态：管道不存在时后端会 reject，必须让用户看到 */
  const [mpvBusy, setMpvBusy] = useState(false);
  const [mpvError, setMpvError] = useState<string | null>(null);
  const [isMaximized, setIsMaximized] = useState(false);

  const runMpvCommand = async (action: MpvControlAction, label: string) => {
    if (mpvBusy) return;
    setMpvBusy(true);
    setMpvError(null);
    try {
      await sendMpvCommand(action);
    } catch (error) {
      setMpvError(`${label}失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setMpvBusy(false);
    }
  };

  useEffect(() => {
    if (!isTauriEnv()) return;
    let alive = true;
    let unlistenResize: (() => void) | null = null;
    const win = getCurrentWindow();
    const syncMax = () => {
      win
        .isMaximized()
        .then((max) => {
          if (alive) setIsMaximized(max);
        })
        .catch(() => {});
    };
    syncMax();
    win
      .onResized(() => syncMax())
      .then((unlisten) => {
        if (alive) unlistenResize = unlisten;
        else unlisten();
      })
      .catch(() => {});
    return () => {
      alive = false;
      unlistenResize?.();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const handleMinimize = async () => {
    if (isTauriEnv()) await getCurrentWindow().minimize();
  };
  const handleMaximize = async () => {
    if (isTauriEnv()) await getCurrentWindow().toggleMaximize();
  };
  const handleClose = async () => {
    if (isTauriEnv()) await getCurrentWindow().close();
  };

  const themeMeta =
    theme === "light"
      ? { icon: <Sun className="w-3.5 h-3.5 text-amber-500" />, label: "日间" }
      : theme === "dark"
        ? { icon: <Moon className="w-3.5 h-3.5 text-indigo-400" />, label: "夜间" }
        : { icon: <Monitor className="w-3.5 h-3.5 text-accent" />, label: "自动" };

  return (
    <header
      data-tauri-drag-region
      className="h-[46px] bg-app-header/95 backdrop-blur-2xl border-b border-line-subtle flex items-center justify-between pl-4 pr-0 select-none shrink-0 z-40 transition-colors duration-200"
    >
      {/* Left: Brand & History Navigation */}
      <div className="flex items-center gap-2" data-tauri-drag-region>
        <div className="flex items-center gap-2.5 px-1.5 py-1" data-tauri-drag-region>
          <div className="w-7 h-7 rounded-[10px] bg-app-elevated border border-line-subtle shadow-soft flex items-center justify-center">
            <Moon className="w-3.5 h-3.5 text-accent" />
          </div>
          <div className="flex items-baseline gap-1.5" data-tauri-drag-region>
            <span className="font-semibold text-sm tracking-tight text-ink">Tsukimi</span>
            <span className="text-[10px] font-medium text-ink-muted">月见</span>
          </div>
        </div>

        <div className="flex items-center gap-0.5 ml-2">
          <button
            onClick={onBack}
            disabled={!canGoBack}
            title="后退"
            className="p-1.5 rounded-lg text-ink-secondary hover:text-ink hover:bg-app-elevated disabled:opacity-30 disabled:hover:bg-transparent transition"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            onClick={onForward}
            disabled={!canGoForward}
            title="前进"
            className="p-1.5 rounded-lg text-ink-secondary hover:text-ink hover:bg-app-elevated disabled:opacity-30 disabled:hover:bg-transparent transition"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Center: Pill Search Bar & Live MPV IPC Pill */}
      <div className="flex items-center gap-3 flex-1 max-w-lg mx-4" data-tauri-drag-region>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSearchSubmit(searchInput.trim());
          }}
          className="relative flex-1 group"
        >
          <Search className="w-3.5 h-3.5 text-ink-muted group-focus-within:text-accent absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none transition-colors" />
          <input
            ref={searchRef}
            type="text"
            value={searchValue}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="搜索电影、番剧、专辑、演职员..."
            className="w-full h-9 py-1.5 pl-9 pr-14 rounded-full bg-app-subtle hover:bg-app-hover focus:bg-app-elevated border border-transparent focus:border-accent/45 focus:ring-2 focus:ring-accent/15 text-xs text-ink placeholder:text-ink-muted outline-none transition-all"
          />
          {searchInput ? (
            <button
              type="button"
              onClick={() => onSearchChange("")}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 rounded-full hover:bg-app-hover text-ink-muted"
            >
              <X className="w-3 h-3" />
            </button>
          ) : (
            <kbd className="hidden sm:inline-block absolute right-3 top-1/2 -translate-y-1/2 text-[10px] font-mono px-1.5 py-0.5 rounded-md bg-app-elevated/80 border border-line-subtle text-ink-muted pointer-events-none">
              Ctrl K
            </kbd>
          )}
        </form>

        {mpvStatus && mpvStatus.active && (
          <div className="flex items-center gap-2 px-3 py-1 rounded-full bg-accent/15 border border-accent/30 text-xs text-ink shrink-0 shadow-soft">
            <Tv className="w-3.5 h-3.5 text-accent animate-pulse" />
            <span className="max-w-[96px] truncate font-semibold">{mpvStatus.title}</span>
            <span className="hidden xl:inline text-ink-secondary font-mono text-[11px]">
              {formatSec(mpvStatus.positionSec)}
              {mpvStatus.durationSec > 0 ? ` / ${formatSec(mpvStatus.durationSec)}` : ""}
            </span>
            <button
              type="button"
              disabled={mpvBusy}
              onClick={() => void runMpvCommand("togglePause", "暂停 MPV")}
              title={mpvStatus.paused ? "继续播放" : "暂停 MPV"}
              className="p-1 hover:bg-app-hover rounded-full disabled:opacity-40"
            >
              {mpvStatus.paused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
            </button>
            <button
              type="button"
              disabled={mpvBusy}
              onClick={() => void runMpvCommand("quit", "关闭 MPV")}
              title="关闭 MPV 并同步进度"
              className="p-1 hover:bg-rose-500/20 rounded-full text-rose-500 disabled:opacity-40"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        )}
        {mpvError && (
          <button
            type="button"
            onClick={() => setMpvError(null)}
            title="点击关闭提示"
            className="px-2.5 py-1 rounded-full bg-rose-500/15 border border-rose-500/30 text-rose-500 text-[11px] max-w-[220px] truncate shrink-0"
          >
            {mpvError}
          </button>
        )}
      </div>

      {/* Right: Quick Day/Night Switcher, Account Pill & Window Controls */}
      <div className="flex items-center h-full gap-2">
        {/* One-Click Theme Mode Switcher */}
        <button
          onClick={onCycleTheme}
          title="点击切换：日间模式 / 夜间模式 / 跟随系统"
          className="h-8 px-2.5 rounded-full bg-app-subtle hover:bg-app-hover border border-line-subtle flex items-center gap-1.5 text-xs font-medium text-ink-secondary hover:text-ink transition active:scale-95"
        >
          {themeMeta.icon}
          <span className="hidden lg:inline">{themeMeta.label}</span>
        </button>

        {/* Active Server Chip */}
        <button
          onClick={onOpenAccounts}
          className="flex items-center gap-2 h-8 px-3 rounded-full bg-app-subtle hover:bg-app-hover border border-line-subtle text-xs transition active:scale-[0.98]"
          title="切换媒体服务器或账号"
          aria-label={activeAccount ? `当前服务器 ${activeAccount.name}，点击切换账号` : "连接媒体服务器"}
        >
          <span
            className={`w-2 h-2 rounded-full ${
              !activeAccount
                ? "bg-slate-400"
                : activeAccount.serverType === "emby"
                  ? "bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.6)]"
                  : activeAccount.serverType === "demo"
                    ? "bg-amber-500 shadow-[0_0_8px_rgba(245,158,11,0.6)]"
                    : "bg-sky-500 shadow-[0_0_8px_rgba(14,165,233,0.6)]"
            }`}
          />
          {activeAccount ? (
            <>
              <span className="font-semibold text-ink max-w-[108px] truncate">
                {activeAccount.name}
              </span>
              <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-app-elevated border border-line-subtle uppercase font-bold text-ink-secondary">
                {activeAccount.serverType}
              </span>
            </>
          ) : (
            <span className="text-ink-secondary whitespace-nowrap">连接媒体服务器</span>
          )}
        </button>

        {isTauriEnv() && (
          <div className="flex items-center h-full ml-1 pl-1 border-l border-line-subtle">
            <button
              onClick={handleMinimize}
              className="w-11 h-full flex items-center justify-center hover:bg-app-hover text-ink-secondary hover:text-ink transition"
              title="最小化"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={handleMaximize}
              className="w-11 h-full flex items-center justify-center hover:bg-app-hover text-ink-secondary hover:text-ink transition"
              title={isMaximized ? "向下还原" : "最大化"}
              aria-label={isMaximized ? "向下还原窗口" : "最大化窗口"}
            >
              {isMaximized ? <Copy className="w-3 h-3 -scale-x-100" /> : <Square className="w-3 h-3" />}
            </button>
            <button
              onClick={handleClose}
              className="w-11 h-full flex items-center justify-center hover:bg-[#e81123] hover:text-white text-ink-secondary transition"
              title="关闭窗口并最小化到系统托盘"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>
    </header>
  );
};
