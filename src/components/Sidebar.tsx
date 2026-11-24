import React from "react";
import {
  Clapperboard,
  Disc3,
  Film,
  FolderKanban,
  Heart,
  Home,
  Layers,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Server,
  Settings,
  ShieldCheck,
  Tv,
} from "lucide-react";
import { MediaItem, NavPage, ServerAccount } from "../types/media";

interface SidebarProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
  currentPage: NavPage;
  onNavigate: (page: NavPage) => void;
  libraries: MediaItem[];
  activeAccount: ServerAccount | null;
}

function getLibraryIcon(collectionType?: string) {
  switch (collectionType) {
    case "movies":
      return <Film className="w-4 h-4 shrink-0" />;
    case "tvshows":
      return <Tv className="w-4 h-4 shrink-0" />;
    case "music":
      return <Disc3 className="w-4 h-4 shrink-0" />;
    case "boxsets":
      return <Layers className="w-4 h-4 shrink-0" />;
    default:
      return <Clapperboard className="w-4 h-4 shrink-0" />;
  }
}

export const Sidebar: React.FC<SidebarProps> = ({
  collapsed,
  onToggleCollapse,
  currentPage,
  onNavigate,
  libraries,
  activeAccount,
}) => {
  const navBtn = (
    active: boolean,
    icon: React.ReactNode,
    label: string,
    onClick: () => void,
    badge?: string
  ) => (
    <button
      onClick={onClick}
      title={collapsed ? label : undefined}
      className={`w-full flex items-center gap-3 px-3 py-2 rounded-xl text-sm font-medium transition ${
        active
          ? "bg-indigo-500/20 text-indigo-300 border border-indigo-400/25 shadow-sm"
          : "text-slate-400 hover:text-slate-100 hover:bg-white/[0.05] border border-transparent"
      } ${collapsed ? "justify-center px-0" : ""}`}
    >
      {icon}
      {!collapsed && (
        <>
          <span className="truncate flex-1 text-left">{label}</span>
          {badge && (
            <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-white/[0.07] text-slate-300">
              {badge}
            </span>
          )}
        </>
      )}
    </button>
  );

  return (
    <aside
      className={`${
        collapsed ? "w-16" : "w-56"
      } bg-[#131620] border-r border-white/[0.06] flex flex-col justify-between py-3 px-2.5 transition-all duration-200 shrink-0 select-none`}
    >
      <div className="space-y-5 overflow-y-auto no-scrollbar">
        {/* Primary Navigation */}
        <div className="space-y-1">
          <div className="flex items-center justify-between px-2 mb-2">
            {!collapsed && (
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                浏览发现
              </span>
            )}
            <button
              onClick={onToggleCollapse}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-200 hover:bg-white/[0.06] transition ml-auto"
              title={collapsed ? "展开侧栏" : "收起侧栏"}
            >
              {collapsed ? (
                <PanelLeftOpen className="w-4 h-4" />
              ) : (
                <PanelLeftClose className="w-4 h-4" />
              )}
            </button>
          </div>

          {navBtn(currentPage.kind === "home", <Home className="w-4 h-4 shrink-0" />, "媒体首页", () =>
            onNavigate({ kind: "home" })
          )}
          {navBtn(
            currentPage.kind === "search",
            <Search className="w-4 h-4 shrink-0" />,
            "全局搜索",
            () => onNavigate({ kind: "search" })
          )}
          {navBtn(
            currentPage.kind === "favorites",
            <Heart className="w-4 h-4 shrink-0" />,
            "我的收藏",
            () => onNavigate({ kind: "favorites" })
          )}
          {navBtn(
            currentPage.kind === "collections",
            <FolderKanban className="w-4 h-4 shrink-0" />,
            "影视合集",
            () => onNavigate({ kind: "collections" })
          )}
          {navBtn(
            currentPage.kind === "music",
            <Disc3 className="w-4 h-4 shrink-0" />,
            "音乐馆",
            () => onNavigate({ kind: "music" })
          )}
        </div>

        {/* Dynamic Server Libraries */}
        {activeAccount && libraries.length > 0 && (
          <div className="space-y-1">
            {!collapsed && (
              <div className="px-2 mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                我的媒体库
              </div>
            )}
            {libraries.map((lib) => (
              <React.Fragment key={lib.Id}>
                {navBtn(
                  currentPage.kind === "library" && currentPage.library.Id === lib.Id,
                  getLibraryIcon(lib.CollectionType),
                  lib.Name,
                  () =>
                    lib.CollectionType === "music"
                      ? onNavigate({ kind: "music" })
                      : onNavigate({ kind: "library", library: lib })
                )}
              </React.Fragment>
            ))}
          </div>
        )}
      </div>

      {/* Bottom System & Admin Navigation */}
      <div className="space-y-1 pt-3 border-t border-white/[0.06]">
        {activeAccount?.isAdmin &&
          navBtn(
            currentPage.kind === "admin",
            <ShieldCheck className="w-4 h-4 shrink-0 text-amber-400" />,
            "服务器控制台",
            () => onNavigate({ kind: "admin" }),
            "Admin"
          )}
        {navBtn(
          currentPage.kind === "accounts",
          <Server className="w-4 h-4 shrink-0" />,
          "服务器与账号",
          () => onNavigate({ kind: "accounts" })
        )}
        {navBtn(
          currentPage.kind === "settings",
          <Settings className="w-4 h-4 shrink-0" />,
          "应用设置",
          () => onNavigate({ kind: "settings" })
        )}
      </div>
    </aside>
  );
};
