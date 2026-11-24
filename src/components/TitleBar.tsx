import React, { useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ChevronLeft,
  ChevronRight,
  Minus,
  Moon,
  Pause,
  Play,
  Search,
  Server,
  Square,
  Tv,
  X,
} from "lucide-react";
import { MpvProgressEvent, ServerAccount } from "../types/media";
import { isTauriEnv, sendMpvCommand } from "../services/bridge";

interface TitleBarProps {
  canGoBack: boolean;
  canGoForward: boolean;
  onBack: () => void;
  onForward: () => void;
  onSearchSubmit: (q: string) => void;
  activeAccount: ServerAccount | null;
  onOpenAccounts: () => void;
  mpvStatus: MpvProgressEvent | null;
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
  activeAccount,
  onOpenAccounts,
  mpvStatus,
}) => {
  const [searchInput, setSearchInput] = useState("");

  const handleMinimize = async () => {
    if (isTauriEnv()) await getCurrentWindow().minimize();
  };
  const handleMaximize = async () => {
    if (isTauriEnv()) await getCurrentWindow().toggleMaximize();
  };
  const handleClose = async () => {
    if (isTauriEnv()) await getCurrentWindow().close();
  };

  return (
    <header
      data-tauri-drag-region
      className="h-12 bg-[#131620]/95 backdrop-blur-md border-b border-white/[0.06] flex items-center justify-between px-3 select-none shrink-0 z-40"
    >
      {/* Left: Brand & History Navigation */}
      <div className="flex items-center gap-2" data-tauri-drag-region>
        <div className="flex items-center gap-2 px-2 py-1" data-tauri-drag-region>
          <div className="w-6 h-6 rounded-lg bg-gradient-to-br from-indigo-500/30 to-amber-400/20 border border-amber-300/30 flex items-center justify-center shadow-inner">
            <Moon className="w-3.5 h-3.5 text-amber-300 fill-amber-300/80" />
          </div>
          <span className="font-semibold text-sm tracking-wide text-slate-100">Tsukimi</span>
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/[0.06] text-slate-400 font-medium">
            Windows
          </span>
        </div>

        <div className="flex items-center gap-1 ml-2">
          <button
            onClick={onBack}
            disabled={!canGoBack}
            title="后退"
            className="p-1.5 rounded-lg text-slate-300 hover:bg-white/[0.08] disabled:opacity-30 disabled:hover:bg-transparent transition"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            onClick={onForward}
            disabled={!canGoForward}
            title="前进"
            className="p-1.5 rounded-lg text-slate-300 hover:bg-white/[0.08] disabled:opacity-30 disabled:hover:bg-transparent transition"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Center: Quick Search & Live MPV IPC Pill */}
      <div className="flex items-center gap-3 flex-1 max-w-xl mx-4" data-tauri-drag-region>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSearchSubmit(searchInput.trim());
          }}
          className="relative flex-1"
        >
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="搜索电影、剧集、音乐、演职员..."
            className="w-full h-8 pl-8 pr-3 rounded-lg bg-white/[0.05] hover:bg-white/[0.08] focus:bg-[#1c2130] border border-white/[0.07] focus:border-indigo-400/50 text-xs text-slate-100 placeholder:text-slate-500 outline-none transition"
          />
        </form>

        {mpvStatus && mpvStatus.active && (
          <div className="flex items-center gap-2 px-2.5 py-1 rounded-full bg-indigo-500/15 border border-indigo-400/30 text-xs text-indigo-200 shrink-0">
            <Tv className="w-3.5 h-3.5 text-indigo-300 animate-pulse" />
            <span className="max-w-[130px] truncate font-medium">{mpvStatus.title}</span>
            <span className="text-indigo-300/80 font-mono text-[11px]">
              {formatSec(mpvStatus.positionSec)}
              {mpvStatus.durationSec > 0 ? ` / ${formatSec(mpvStatus.durationSec)}` : ""}
            </span>
            <button
              onClick={() => sendMpvCommand(JSON.stringify({ command: ["cycle", "pause"] }))}
              title={mpvStatus.paused ? "继续播放" : "暂停 MPV"}
              className="p-0.5 hover:bg-white/10 rounded"
            >
              {mpvStatus.paused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
            </button>
            <button
              onClick={() => sendMpvCommand(JSON.stringify({ command: ["quit"] }))}
              title="关闭 MPV 并同步进度"
              className="p-0.5 hover:bg-rose-500/30 rounded text-rose-300"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        )}
      </div>

      {/* Right: Account Switcher & Native Window Controls */}
      <div className="flex items-center gap-1.5">
        <button
          onClick={onOpenAccounts}
          className="flex items-center gap-2 h-8 px-2.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.07] text-xs transition mr-1"
          title="切换媒体服务器或账号"
        >
          <Server className="w-3.5 h-3.5 text-indigo-400" />
          {activeAccount ? (
            <>
              <span className="font-medium text-slate-200 max-w-[110px] truncate">
                {activeAccount.name}
              </span>
              <span
                className={`text-[10px] px-1.5 py-0.2 rounded uppercase font-semibold ${
                  activeAccount.serverType === "emby"
                    ? "bg-emerald-500/20 text-emerald-300"
                    : activeAccount.serverType === "demo"
                      ? "bg-amber-500/20 text-amber-300"
                      : "bg-sky-500/20 text-sky-300"
                }`}
              >
                {activeAccount.serverType}
              </span>
            </>
          ) : (
            <span className="text-slate-400">未连接服务器</span>
          )}
        </button>

        {isTauriEnv() && (
          <div className="flex items-center">
            <button
              onClick={handleMinimize}
              className="w-9 h-8 flex items-center justify-center rounded-md hover:bg-white/[0.08] text-slate-300 transition"
              title="最小化"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={handleMaximize}
              className="w-9 h-8 flex items-center justify-center rounded-md hover:bg-white/[0.08] text-slate-300 transition"
              title="最大化 / 还原"
            >
              <Square className="w-3 h-3" />
            </button>
            <button
              onClick={handleClose}
              className="w-9 h-8 flex items-center justify-center rounded-md hover:bg-rose-500 hover:text-white text-slate-300 transition"
              title="关闭"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>
    </header>
  );
};
