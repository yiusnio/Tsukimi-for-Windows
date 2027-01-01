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
  RefreshCw,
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
  activeSectionKey?: string;
  onNavigate: (page: NavPage) => void;
  libraries: MediaItem[];
  activeAccount: ServerAccount | null;
  librariesError?: string | null;
  onRetryLibraries?: () => void;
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
  activeSectionKey,
  onNavigate,
  libraries,
  activeAccount,
  librariesError = null,
  onRetryLibraries,
}) => {
  const isSectionActive = (key: string, fallback: boolean) =>
    activeSectionKey ? activeSectionKey === key : fallback;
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
          ? "before:content-[''] before:absolute before:left-0 before:top-1/2 before:-translate-y-1/2 before:w-[3px] before:h-4 before:rounded-full before:bg-accent bg-accent/10 text-accent font-semibold"
          : "text-ink-secondary hover:text-ink hover:bg-app-hover font-medium"
      } ${collapsed ? "justify-center px-0" : ""}`}
    >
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
        collapsed ? "w-[68px]" : "w-[232px]"
      } bg-app-sidebar backdrop-blur-xl border-r border-line-subtle flex flex-col justify-between py-3.5 px-2.5 transition-all duration-200 shrink-0 select-none`}
    >
      {/* min-h-0 + flex-1 让这一栏在窗口变矮时真正滚动，而不是把底部账号卡挤出可视区 */}
      <div className="flex-1 min-h-0 space-y-5 overflow-y-auto no-scrollbar">
        {/* Primary Navigation */}
        <div className="space-y-1">
          <div className="flex items-center justify-between px-2.5 mb-2">
            {!collapsed && (
              <span className="text-[11px] font-bold uppercase tracking-wider text-ink-muted">
                探索与媒体
              </span>
            )}
            <button
              type="button"
              onClick={onToggleCollapse}
              aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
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

          {navBtn(
            isSectionActive("home", currentPage.kind === "home"),
            <Home className="w-4 h-4 shrink-0" />,
            "媒体首页",
            () => onNavigate({ kind: "home" })
          )}
          {navBtn(
            isSectionActive("search", currentPage.kind === "search"),
            <Search className="w-4 h-4 shrink-0" />,
            "全局搜索",
            () => onNavigate({ kind: "search" })
          )}
          {navBtn(
            isSectionActive("favorites", currentPage.kind === "favorites"),
            <Heart className="w-4 h-4 shrink-0" />,
            "我的收藏",
            () => onNavigate({ kind: "favorites" })
          )}
          {navBtn(
            isSectionActive("collections", currentPage.kind === "collections"),
            <FolderKanban className="w-4 h-4 shrink-0" />,
            "影视合集",
            () => onNavigate({ kind: "collections" })
          )}
          {navBtn(
            isSectionActive("music", currentPage.kind === "music"),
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
                  lib.CollectionType === "music"
                    ? isSectionActive("music", currentPage.kind === "music")
                    : isSectionActive(
                        `library:${lib.Id}`,
                        currentPage.kind === "library" && currentPage.library.Id === lib.Id
                      ),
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

        {/* 媒体库列表拉取失败时，提供可重试入口而不是让入口静默消失 */}
        {activeAccount && libraries.length === 0 && librariesError && onRetryLibraries && (
          <div className="px-1">
            <button
              type="button"
              onClick={onRetryLibraries}
              title="重新加载媒体库列表"
              className={`w-full rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300 hover:bg-amber-500/15 transition ${
                collapsed ? "h-9 flex items-center justify-center" : "px-3 py-2 text-left"
              }`}
            >
              <span className="text-[11px] font-semibold flex items-center gap-1.5">
                <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                {!collapsed && "媒体库加载失败，点此重试"}
              </span>
            </button>
          </div>
        )}
      </div>

      {/* Bottom User Card & System Navigation */}
      <div className="space-y-2 pt-3 border-t border-line-subtle">
        {activeAccount && !collapsed && (
          <button
            type="button"
            onClick={() => onNavigate({ kind: "accounts" })}
            aria-label={`当前账号 ${activeAccount.username}，打开账号管理`}
            className="w-full text-left flex items-center gap-2.5 p-2.5 rounded-2xl bg-app-subtle/80 hover:bg-app-hover border border-line-subtle cursor-pointer transition focus-visible:ring-2 focus-visible:ring-accent outline-none"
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
          </button>
        )}

        <div className="space-y-0.5">
          {activeAccount?.isAdmin &&
            navBtn(
              isSectionActive("admin", currentPage.kind === "admin"),
              <ShieldCheck className="w-4 h-4 shrink-0" />,
              "服务器控制台",
              () => onNavigate({ kind: "admin" }),
              "管理"
            )}
          {navBtn(
            isSectionActive("accounts", currentPage.kind === "accounts"),
            <Server className="w-4 h-4 shrink-0" />,
            "服务器与账号",
            () => onNavigate({ kind: "accounts" })
          )}
          {navBtn(
            isSectionActive("settings", currentPage.kind === "settings"),
            <Settings className="w-4 h-4 shrink-0" />,
            "外观与偏好设置",
            () => onNavigate({ kind: "settings" })
          )}
        </div>
      </div>
    </aside>
  );
};
