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
  UserCircle2,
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
      className={`relative w-full flex items-center gap-3 px-3 py-2 rounded-xl text-[13px] transition-all duration-150 ${
        active
          ? "bg-accent/15 text-accent font-semibold shadow-soft"
          : "text-ink-secondary hover:text-ink hover:bg-app-hover font-medium"
      } ${collapsed ? "justify-center px-0" : ""}`}
    >
      {active && !collapsed && (
        <span className="absolute left-1 top-1/2 -translate-y-1/2 w-1 h-4 rounded-full bg-accent" />
      )}
      <span className={active ? "text-accent" : ""}>{icon}</span>
      {!collapsed && (
        <>
          <span className="truncate flex-1 text-left">{label}</span>
          {badge && (
            <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-accent/15 text-accent font-bold">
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
        collapsed ? "w-[68px]" : "w-60"
      } bg-app-sidebar backdrop-blur-xl border-r border-line-subtle flex flex-col justify-between py-3.5 px-2.5 transition-all duration-200 shrink-0 select-none`}
    >
      <div className="space-y-5 overflow-y-auto no-scrollbar">
        {/* Primary Navigation */}
        <div className="space-y-1">
          <div className="flex items-center justify-between px-2.5 mb-2">
            {!collapsed && (
              <span className="text-[11px] font-bold uppercase tracking-wider text-ink-muted">
                探索与媒体
              </span>
            )}
            <button
              onClick={onToggleCollapse}
              className="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-app-hover transition ml-auto"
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
            "音乐媒体馆",
            () => onNavigate({ kind: "music" })
          )}
        </div>

        {/* Dynamic Server Libraries */}
        {activeAccount && libraries.length > 0 && (
          <div className="space-y-1">
            {!collapsed && (
              <div className="px-2.5 mb-1.5 text-[11px] font-bold uppercase tracking-wider text-ink-muted">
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

      {/* Bottom User Card & System Navigation */}
      <div className="space-y-2 pt-3 border-t border-line-subtle">
        {activeAccount && !collapsed && (
          <div
            onClick={() => onNavigate({ kind: "accounts" })}
            className="flex items-center gap-2.5 p-2.5 rounded-2xl bg-app-subtle/80 hover:bg-app-hover border border-line-subtle cursor-pointer transition"
          >
            <div className="w-8 h-8 rounded-xl bg-accent/15 text-accent flex items-center justify-center shrink-0">
              <UserCircle2 className="w-5 h-5" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-ink truncate">
                {activeAccount.username}
              </div>
              <div className="text-[10px] text-ink-muted truncate">
                {activeAccount.name}
              </div>
            </div>
          </div>
        )}

        <div className="space-y-0.5">
          {activeAccount?.isAdmin &&
            navBtn(
              currentPage.kind === "admin",
              <ShieldCheck className="w-4 h-4 shrink-0" />,
              "服务器控制台",
              () => onNavigate({ kind: "admin" }),
              "管理"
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
            "外观与偏好设置",
            () => onNavigate({ kind: "settings" })
          )}
        </div>
      </div>
    </aside>
  );
};
