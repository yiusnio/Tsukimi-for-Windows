import React, { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Effect, getCurrentWindow } from "@tauri-apps/api/window";
import {
  AppConfig,
  MediaItem,
  MpvProgressEvent,
  NavPage,
  ServerAccount,
  VideoLaunchOptions,
} from "./types/media";
import {
  detectExternalPlayers,
  getDefaultConfig,
  getRuntimeInfo,
  isTauriEnv,
  loadAppConfig,
  playInExternalPlayer,
  saveAppConfig,
  subscribeMpvProgress,
  takeConfigLoadWarning,
} from "./services/bridge";
import {
  buildSubtitleVttUrl,
  buildVideoStreamUrls,
  getLibraries,
  getPlaybackInfo,
  isGraphicalSubtitleCodec,
  resolveDefaultSubtitleStream,
} from "./services/jellyfinApi";
import { TitleBar } from "./components/TitleBar";
import { Sidebar } from "./components/Sidebar";
import { AccountManagerView } from "./components/AccountManagerView";
import {
  HomeView,
  LibraryBrowserView,
  PersonDetailView,
  SearchView,
} from "./components/LibraryViews";
import { ItemDetailView } from "./components/ItemDetailView";
import { MiniAudioPlayerBar, MusicHubView } from "./components/MusicViewAndBar";
import { VideoPlayerOverlay } from "./components/VideoPlayerOverlay";
import { applyThemeToDom } from "./components/ui";
import { checkForUpdate, getUpdateState } from "./services/updater";

const SettingsView = lazy(() =>
  import("./components/SettingsView").then((m) => ({ default: m.SettingsView }))
);
const ServerAdminView = lazy(() =>
  import("./components/AdminAndModals").then((m) => ({ default: m.ServerAdminView }))
);
const MetadataEditModal = lazy(() =>
  import("./components/AdminAndModals").then((m) => ({ default: m.MetadataEditModal }))
);
const RemoteIdentifyModal = lazy(() =>
  import("./components/AdminAndModals").then((m) => ({ default: m.RemoteIdentifyModal }))
);
const ImageManagerModal = lazy(() =>
  import("./components/AdminAndModals").then((m) => ({ default: m.ImageManagerModal }))
);

interface HistoryEntry {
  page: NavPage;
  sectionKey: string;
}

interface CachedViewEntry {
  viewKey: string;
  page: NavPage;
  isSubPage: boolean;
}

interface NavigationState {
  entries: HistoryEntry[];
  index: number;
  /** 记录侧栏每个一级入口当前停留的页面栈（切到别的导航项再点回来时原样恢复子页面） */
  sectionStacks: Record<string, NavPage[]>;
  /** 保活已访问视图，切走再切回不销毁组件状态、列表分页与滚动位置 */
  cachedViews: CachedViewEntry[];
}

const MAX_CACHED_SUBPAGES = 12;

function upsertCachedView(
  prev: CachedViewEntry[],
  page: NavPage
): CachedViewEntry[] {
  const key = viewCacheKey(page);
  const isSubPage = page.kind === "item" || page.kind === "person";
  const existingIdx = prev.findIndex((v) => v.viewKey === key);
  let next: CachedViewEntry[];
  if (existingIdx >= 0) {
    const updated: CachedViewEntry = { ...prev[existingIdx], page };
    next = [...prev.slice(0, existingIdx), ...prev.slice(existingIdx + 1), updated];
  } else {
    next = [...prev, { viewKey: key, page, isSubPage }];
  }

  let subPageCount = next.filter((v) => v.isSubPage).length;
  if (subPageCount <= MAX_CACHED_SUBPAGES) return next;

  return next.filter((v) => {
    if (!v.isSubPage || v.viewKey === key) return true;
    if (subPageCount > MAX_CACHED_SUBPAGES) {
      subPageCount--;
      return false;
    }
    return true;
  });
}

function viewCacheKey(page: NavPage): string {
  switch (page.kind) {
    case "library":
      return `library:${page.library.Id}`;
    case "item":
      return `item:${page.itemId}`;
    case "person":
      return `person:${page.personId}`;
    case "search":
      return "search";
    default:
      return page.kind;
  }
}

function sectionKeyForRootPage(page: NavPage): string | null {
  switch (page.kind) {
    case "library":
      return `library:${page.library.Id}`;
    case "item":
    case "person":
      return null;
    default:
      return page.kind;
  }
}

function pageIdentityKey(page: NavPage): string {
  if (page.kind === "search") {
    return `search:${(page.initialQuery ?? "").trim()}`;
  }
  return viewCacheKey(page);
}

export const App: React.FC = () => {
  const [config, setConfig] = useState<AppConfig>(getDefaultConfig());
  const [proxyPort, setProxyPort] = useState<number>(0);
  const [booted, setBooted] = useState(false);

  // MPV Live Status & Notification Toast
  const [mpvStatus, setMpvStatus] = useState<MpvProgressEvent | null>(null);
  /** MPV 退出后自增，用来让首页「继续观看」和详情页进度重新取一次服务器数据 */
  const [resumeEpoch, setResumeEpoch] = useState(0);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastIdRef = useRef(0);
  /** 上一次收到的 MPV active 状态，用来识别「刚退出」这一刻 */
  const mpvActiveRef = useRef(false);

  const showToast = (msg: string) => {
    const toastId = ++toastIdRef.current;
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToastMsg(msg);
    toastTimerRef.current = setTimeout(() => {
      if (toastIdRef.current === toastId) setToastMsg(null);
      toastTimerRef.current = null;
    }, 4000);
  };

  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
  }, []);

  // Sync Day/Night/System theme, Accent color & Backdrop Blur toggle to DOM
  useEffect(() => {
    applyThemeToDom(config.ui.theme, config.ui.accentColor);
    document.documentElement.classList.toggle("no-backdrop-blur", !config.ui.backdropBlur);
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    const listener = () => {
      if (config.ui.theme === "system") {
        applyThemeToDom("system", config.ui.accentColor);
      }
    };
    mq?.addEventListener?.("change", listener);

    let alive = true;
    let unlistenWindowTheme: (() => void) | null = null;
    if (isTauriEnv()) {
      const win = getCurrentWindow();
      win
        .onThemeChanged?.(({ payload }) => {
          if (alive && config.ui.theme === "system") {
            applyThemeToDom(payload === "dark" ? "dark" : "light", config.ui.accentColor);
          }
        })
        .then((unlisten) => {
          if (alive) unlistenWindowTheme = unlisten;
          else unlisten();
        })
        .catch(() => {});
    }

    return () => {
      alive = false;
      mq?.removeEventListener?.("change", listener);
      unlistenWindowTheme?.();
    };
  }, [config.ui.theme, config.ui.accentColor, config.ui.backdropBlur]);

  // Keep the native Win32/DWM window theme & Mica variant synced with the in-app theme,
  // and only reveal the translucent CSS canvas after the native effect succeeds.
  useEffect(() => {
    if (!isTauriEnv()) return;
    const win = getCurrentWindow();
    const nativeTheme =
      config.ui.theme === "dark" ? "dark" : config.ui.theme === "light" ? "light" : null;
    const accentColor = config.ui.accentColor;
    let alive = true;

    (async () => {
      try {
        await win.setTheme?.(nativeTheme);
        if (!alive) return;
        if (nativeTheme === null) {
          const resolvedOsTheme = await win.theme?.().catch(() => null);
          if (!alive) return;
          if (resolvedOsTheme === "dark" || resolvedOsTheme === "light") {
            applyThemeToDom(resolvedOsTheme, accentColor);
          }
        }
      } catch {
        // Ignore if theme permission or platform support is unavailable.
      }

      if (!alive) return;
      if (!config.ui.backdropBlur) {
        document.documentElement.classList.remove("mica-enabled");
        await win.clearEffects?.().catch(() => {});
        return;
      }

      const micaEffect = (
        config.ui.theme === "dark"
          ? "micaDark"
          : config.ui.theme === "light"
            ? "micaLight"
            : Effect.Mica
      ) as Effect;

      try {
        await win.setEffects({ effects: [micaEffect] });
        if (alive) document.documentElement.classList.add("mica-enabled");
      } catch {
        if (alive) document.documentElement.classList.remove("mica-enabled");
      }
    })();

    return () => {
      alive = false;
    };
  }, [config.ui.theme, config.ui.accentColor, config.ui.backdropBlur]);

  useEffect(() => () => {
    document.documentElement.classList.remove("mica-enabled");
  }, []);

  useEffect(() => {
    let mounted = true;
    let unlistenMpv: (() => void) | null = null;
    let runtimeRetry: ReturnType<typeof setTimeout> | null = null;
    (async () => {
      try {
        const [rt, cfg] = await Promise.all([getRuntimeInfo(), loadAppConfig()]);
        if (!mounted) return;
        setProxyPort(rt.proxyPort);
        setConfig(cfg);
        applyThemeToDom(cfg.ui.theme, cfg.ui.accentColor);
        const configWarning = takeConfigLoadWarning();
        if (configWarning) showToast(configWarning);
        if (rt.proxyPort === 0) {
          const retryRuntime = (attempt: number) => {
            if (!mounted || attempt >= 10) return;
            runtimeRetry = setTimeout(async () => {
              try {
                const rt2 = await getRuntimeInfo();
                if (!mounted) return;
                if (rt2.proxyPort > 0) {
                  setProxyPort(rt2.proxyPort);
                  return;
                }
              } catch {
                // Runtime can be unavailable during startup; retry while the component is mounted.
              }
              retryRuntime(attempt + 1);
            }, 200);
          };
          retryRuntime(0);
        }
      } catch (error) {
        if (mounted) showToast(`应用配置加载失败: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        if (mounted) setBooted(true);
      }

      if (!mounted) return;
      try {
        const unlisten = await subscribeMpvProgress((ev) => {
          if (!mounted) return;
          const wasActive = mpvActiveRef.current;
          mpvActiveRef.current = ev.active;
          setMpvStatus(ev.active ? ev : null);
          // MPV 关闭（active 变 false）后服务器侧的观看进度已经变了，
          // 但首页/详情页不会自己重取，于是「继续观看」会一直停在旧位置。
          if (wasActive && !ev.active) {
            setResumeEpoch((n) => n + 1);
            // 外部播放器（PotPlayer/VLC）不回传真实位置，此时后端会带 error，
            // 再说「正在同步观看进度」等于骗人，交给下面的 error toast 说明原因
            if (!ev.error) showToast("本地 MPV 已退出，正在同步观看进度…");
          }
          if (ev.error) showToast(`MPV：${ev.error}`);
        });
        if (mounted) unlistenMpv = unlisten;
        else unlisten();
      } catch (error) {
        if (mounted) showToast(`MPV 状态订阅失败: ${error instanceof Error ? error.message : String(error)}`);
      }
    })();

    return () => {
      mounted = false;
      if (runtimeRetry) clearTimeout(runtimeRetry);
      unlistenMpv?.();
    };
  }, []);

  // 启动后静默探测一次更新（不打扰、只提示，真正安装走 设置 → 应用更新）
  useEffect(() => {
    if (!booted) return;
    const timer = setTimeout(async () => {
      try {
        const hasUpdate = await checkForUpdate(true);
        if (hasUpdate) {
          const latest = getUpdateState().latestVersion;
          showToast(`发现新版本 v${latest}，可在「设置 → 应用更新」中一键升级`);
        }
      } catch (error) {
        console.warn("Silent update check failed", error);
      }
    }, 3500);
    return () => clearTimeout(timer);
  }, [booted]);

  const handleCycleTheme = async () => {
    const order: AppConfig["ui"]["theme"][] = ["dark", "light", "system"];
    const idx = order.indexOf(config.ui.theme);
    const nextTheme = order[(idx + 1) % order.length];
    const nextCfg: AppConfig = {
      ...config,
      ui: { ...config.ui, theme: nextTheme },
    };
    setConfig(nextCfg);
    applyThemeToDom(nextTheme, nextCfg.ui.accentColor);
    await saveAppConfig(nextCfg);
    const label =
      nextTheme === "light"
        ? "日间模式 · 晴昼云母"
        : nextTheme === "dark"
          ? "夜间模式 · 月见深空"
          : "自动跟随系统主题";
    showToast(`已切换为「${label}」`);
  };

  const activeAccount: ServerAccount | null =
    config.accounts.find((a) => a.id === config.activeAccountId) ||
    config.accounts[0] ||
    null;

  if (!booted) return <div className="h-screen w-screen bg-app-bg" />;

  // 账号一变就卸载整个旧工作区，避免新账号在首帧收到旧队列、媒体 ID 或导航记录。
  return (
    <AccountWorkspace
      key={activeAccount?.id ?? "no-account"}
      activeAccount={activeAccount}
      config={config}
      setConfig={setConfig}
      proxyPort={proxyPort}
      mpvStatus={mpvStatus}
      resumeEpoch={resumeEpoch}
      toastMsg={toastMsg}
      showToast={showToast}
      handleCycleTheme={handleCycleTheme}
    />
  );
};

interface AccountWorkspaceProps {
  activeAccount: ServerAccount | null;
  config: AppConfig;
  setConfig: React.Dispatch<React.SetStateAction<AppConfig>>;
  proxyPort: number;
  mpvStatus: MpvProgressEvent | null;
  resumeEpoch: number;
  toastMsg: string | null;
  showToast: (msg: string) => void;
  handleCycleTheme: () => void;
}

function AccountWorkspace({
  activeAccount, config, setConfig, proxyPort, mpvStatus, resumeEpoch,
  toastMsg, showToast, handleCycleTheme,
}: AccountWorkspaceProps) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [libraries, setLibraries] = useState<MediaItem[]>([]);
  const [librariesError, setLibrariesError] = useState<string | null>(null);
  const [librariesReloadToken, setLibrariesReloadToken] = useState(0);
  const [searchQuery, setSearchQuery] = useState("");

  // Navigation history stack + per-section tab stack + atomic keep-alive view cache
  const initialKind: NavPage["kind"] =
    config.activeAccountId && activeAccount ? "home" : "accounts";
  const initialRootPage: NavPage = { kind: initialKind };
  const [navigation, setNavigation] = useState<NavigationState>(() => ({
    entries: [{ page: initialRootPage, sectionKey: initialKind }],
    index: 0,
    sectionStacks: { [initialKind]: [initialRootPage] },
    cachedViews: [
      {
        viewKey: viewCacheKey(initialRootPage),
        page: initialRootPage,
        isSubPage: false,
      },
    ],
  }));
  const paneRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const scrollPositionsRef = useRef<Map<string, number>>(new Map());

  // Video Player Overlay State
  const [playingVideo, setPlayingVideo] = useState<{
    item: MediaItem;
    preferredEngine?: "mpv" | "web";
    mediaSourceId?: string;
    audioStreamIndex?: number;
    subtitleStreamIndex?: number | null;
    /** MPV 唤起失败回退内置播放器时，保留交接时的续播位置 */
    initialPositionSec?: number;
  } | null>(null);
  const [mpvAvailable, setMpvAvailable] = useState(false);
  const [embeddedMpvActive, setEmbeddedMpvActive] = useState(false);

  useEffect(() => {
    if (!isTauriEnv()) {
      setMpvAvailable(false);
      return;
    }
    let alive = true;
    detectExternalPlayers()
      .then((res) => {
        if (alive) setMpvAvailable(res.mpvFound);
      })
      .catch(() => {
        if (alive) setMpvAvailable(false);
      });
    return () => {
      alive = false;
    };
  }, [config.player.mpvPath, config.player.defaultPlayer]);

  useEffect(() => {
    document.documentElement.classList.toggle("mpv-embed-active", embeddedMpvActive);
    return () => {
      document.documentElement.classList.remove("mpv-embed-active");
    };
  }, [embeddedMpvActive]);

  /** 防止连点「调用 MPV 播放」重复拉起多个外部播放器会话 */
  const pendingLaunch = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => pendingLaunch.current?.abort(), []);

  /** 弹幕滑块拖动时只防抖持久化，避免每移动 1px 都触发同步刷盘与 DPAPI 加密 */
  const danmakuSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDanmakuCfgRef = useRef<AppConfig | null>(null);
  useEffect(() => () => {
    if (danmakuSaveTimerRef.current) {
      clearTimeout(danmakuSaveTimerRef.current);
      danmakuSaveTimerRef.current = null;
      if (pendingDanmakuCfgRef.current) {
        void saveAppConfig(pendingDanmakuCfgRef.current);
        pendingDanmakuCfgRef.current = null;
      }
    }
  }, []);

  // Persistent Audio Player State
  const [audioTrack, setAudioTrack] = useState<MediaItem | null>(null);
  const [audioQueue, setAudioQueue] = useState<MediaItem[]>([]);

  // Admin Modals State
  const [adminModal, setAdminModal] = useState<{
    mode: "edit" | "identify" | "images";
    item: MediaItem;
    onSaved: () => void;
  } | null>(null);

  useEffect(() => {
    if (!activeAccount) return;
    let cancelled = false;
    setLibrariesError(null);
    getLibraries(activeAccount)
      .then((result) => {
        if (!cancelled) setLibraries(result);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : String(error);
        setLibraries([]);
        setLibrariesError(message);
        showToast(`加载媒体库列表失败: ${message}`);
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeAccount, librariesReloadToken]);

  const currentEntry = navigation.entries[navigation.index] || {
    page: { kind: "home" } as NavPage,
    sectionKey: "home",
  };
  const currentPage = currentEntry.page;
  const activeSectionKey = currentEntry.sectionKey;
  const activeViewKey = !activeAccount
    ? "accounts"
    : viewCacheKey(currentPage);
  const renderedViews = !activeAccount
    ? upsertCachedView(navigation.cachedViews, { kind: "accounts" })
    : navigation.cachedViews;

  // 切换回来时在浏览器绘制前同步恢复该页面的滚动条位置（规避 Chromium display:none 重置 scrollTop）
  useLayoutEffect(() => {
    const el = paneRefs.current.get(activeViewKey);
    if (el) {
      const savedTop = scrollPositionsRef.current.get(activeViewKey) ?? 0;
      if (el.scrollTop !== savedTop) {
        el.scrollTop = savedTop;
      }
    }
  }, [activeViewKey]);

  // 顶部搜索框与搜索页共用同一个关键词；仅在显式携带 initialQuery 时覆盖，避免侧栏点回「全局搜索」清空已有检索
  useEffect(() => {
    const entry = navigation.entries[navigation.index];
    if (entry?.page.kind === "search" && entry.page.initialQuery !== undefined) {
      setSearchQuery(entry.page.initialQuery);
    }
  }, [navigation.entries, navigation.index]);

  /** 内容区内部跳转（如点进影片/演职员详情、首页点进某媒体库、顶栏发起新搜索） */
  const navigate = (page: NavPage) => {
    setNavigation((previous) => {
      const active = previous.entries[previous.index];
      const explicitSection = sectionKeyForRootPage(page);
      const nextSection = explicitSection ?? active?.sectionKey ?? "home";

      if (
        active &&
        active.sectionKey === nextSection &&
        pageIdentityKey(active.page) === pageIdentityKey(page)
      ) {
        return previous;
      }

      const prevStack = previous.sectionStacks[nextSection] || [];
      let nextStack: NavPage[];
      if (explicitSection) {
        // 显式跳转到某个一级页面（如顶栏提交新搜索词、首页点进某个媒体库）：重置该分栏栈顶为此根页
        nextStack = [page];
      } else {
        const existingPos = prevStack.findIndex(
          (p) => viewCacheKey(p) === viewCacheKey(page)
        );
        nextStack =
          existingPos >= 0
            ? [...prevStack.slice(0, existingPos), page]
            : [...prevStack, page];
      }

      const entries = previous.entries.slice(0, previous.index + 1);
      entries.push({ page, sectionKey: nextSection });
      return {
        entries,
        index: entries.length - 1,
        sectionStacks: {
          ...previous.sectionStacks,
          [nextSection]: nextStack,
        },
        cachedViews: upsertCachedView(previous.cachedViews, page),
      };
    });
  };

  /** 左侧导航栏切换：切走再点回来时直接恢复该分栏上次停留的子页面；若已在该分栏内再次点击则回到分栏根页 */
  const navigateFromSidebar = (rootPage: NavPage) => {
    const targetSection = sectionKeyForRootPage(rootPage) ?? "home";
    setNavigation((previous) => {
      const active = previous.entries[previous.index];
      const savedStack = previous.sectionStacks[targetSection];

      if (active?.sectionKey === targetSection) {
        // 已处于该导航分栏：若当前深入在详情子页，再次点击侧栏入口可一键退回该分栏首页
        if (viewCacheKey(active.page) === viewCacheKey(rootPage)) {
          return previous;
        }
        const entries = previous.entries.slice(0, previous.index + 1);
        entries.push({ page: rootPage, sectionKey: targetSection });
        return {
          entries,
          index: entries.length - 1,
          sectionStacks: {
            ...previous.sectionStacks,
            [targetSection]: [rootPage],
          },
          cachedViews: upsertCachedView(previous.cachedViews, rootPage),
        };
      }

      const restoredStack =
        savedStack && savedStack.length > 0 ? savedStack : [rootPage];
      const targetPage = restoredStack[restoredStack.length - 1];
      const entries = previous.entries.slice(0, previous.index + 1);
      entries.push({ page: targetPage, sectionKey: targetSection });
      return {
        entries,
        index: entries.length - 1,
        sectionStacks: {
          ...previous.sectionStacks,
          [targetSection]: restoredStack,
        },
        cachedViews: upsertCachedView(previous.cachedViews, targetPage),
      };
    });
  };

  const syncStackForHistoryStep = (
    stacks: Record<string, NavPage[]>,
    entry: HistoryEntry
  ): Record<string, NavPage[]> => {
    const stack = stacks[entry.sectionKey] || [];
    const pos = stack.findIndex((p) => viewCacheKey(p) === viewCacheKey(entry.page));
    const nextStack =
      pos >= 0
        ? stack.slice(0, pos + 1)
        : sectionKeyForRootPage(entry.page)
          ? [entry.page]
          : [...stack, entry.page];
    return {
      ...stacks,
      [entry.sectionKey]: nextStack,
    };
  };

  const goBack = () => {
    setNavigation((previous) => {
      if (previous.index <= 0) return previous;
      const nextIndex = previous.index - 1;
      const target = previous.entries[nextIndex];
      return {
        entries: previous.entries,
        index: nextIndex,
        sectionStacks: syncStackForHistoryStep(previous.sectionStacks, target),
        cachedViews: upsertCachedView(previous.cachedViews, target.page),
      };
    });
  };

  const goForward = () => {
    setNavigation((previous) => {
      if (previous.index >= previous.entries.length - 1) return previous;
      const nextIndex = previous.index + 1;
      const target = previous.entries[nextIndex];
      return {
        entries: previous.entries,
        index: nextIndex,
        sectionStacks: syncStackForHistoryStep(previous.sectionStacks, target),
        cachedViews: upsertCachedView(previous.cachedViews, target.page),
      };
    });
  };

  const launchVideo = async (item: MediaItem, options: VideoLaunchOptions = {}) => {
    if (!activeAccount) return;
    const target = options.target ?? config.player.defaultPlayer;
    const openBuiltin = (
      resolvedSubIdx?: number | null,
      preferredEngine: "mpv" | "web" = "web"
    ) => {
      setPlayingVideo({
        item,
        preferredEngine,
        mediaSourceId: options.mediaSourceId,
        audioStreamIndex: options.audioStreamIndex,
        subtitleStreamIndex:
          resolvedSubIdx !== undefined ? resolvedSubIdx : options.subtitleStreamIndex,
        initialPositionSec: options.overrideResumeSec,
      });
    };
    if (target === "builtin" || activeAccount.serverType === "demo") {
      pendingLaunch.current?.abort();
      pendingLaunch.current = null;
      if (target !== "builtin") showToast("演示媒体库已使用内置弹幕播放器");
      openBuiltin(undefined, "web");
      return;
    }

    // Windows 桌面端选择 MPV 时：直接在 Tsukimi 主窗口内启用内嵌 MPV 原画硬解引擎（共享 B 站控制栏、倍速、选集与同屏弹幕）
    if (target === "mpv" && isTauriEnv()) {
      pendingLaunch.current?.abort();
      pendingLaunch.current = null;
      let hasMpv = mpvAvailable;
      if (!hasMpv) {
        try {
          const detected = await detectExternalPlayers();
          hasMpv = detected.mpvFound;
          setMpvAvailable(hasMpv);
        } catch {
          hasMpv = false;
        }
      }
      if (hasMpv) {
        openBuiltin(undefined, "mpv");
      } else {
        showToast("尚未配置 MPV（可在「外观与偏好设置」一键自动下载启用），已使用内置 Web 内核播放");
        openBuiltin(undefined, "web");
      }
      return;
    }
    if (pendingLaunch.current) {
      showToast("正在唤起本地播放器，请稍候…");
      return;
    }
    const request = new AbortController();
    pendingLaunch.current = request;
    let fallbackSubIdx: number | null | undefined = options.subtitleStreamIndex;
    try {
      const pb = await getPlaybackInfo(activeAccount, item.Id, {
        mediaSourceId: options.mediaSourceId,
        audioStreamIndex: options.audioStreamIndex,
        subtitleStreamIndex:
          typeof options.subtitleStreamIndex === "number"
            ? options.subtitleStreamIndex
            : undefined,
      });
      if (request.signal.aborted) return;
      const sources = pb.MediaSources?.length ? pb.MediaSources : item.MediaSources;
      const ms = sources?.find((s) => s.Id === options.mediaSourceId) ?? sources?.[0];
      // MPV 的 aid 从 1 开始，只计入当前文件中的音轨。
      const embeddedAudio = ms?.MediaStreams
        ?.filter((s) => s.Type === "Audio" && !s.IsExternal)
        .sort((a, b) => a.Index - b.Index);
      const audioOffset = embeddedAudio?.findIndex((s) => s.Index === options.audioStreamIndex) ?? -1;

      const allSubs = ms?.MediaStreams?.filter((s) => s.Type === "Subtitle") || [];
      const subDisabled = options.subtitleStreamIndex === null;
      const resolvedSubIdx: number | undefined =
        options.subtitleStreamIndex === null
          ? undefined
          : options.subtitleStreamIndex !== undefined
            ? options.subtitleStreamIndex
            : resolveDefaultSubtitleStream(allSubs, config.player.defaultSubtitleLang)?.Index;
      fallbackSubIdx = subDisabled ? null : resolvedSubIdx;

      const selectedSub =
        resolvedSubIdx !== undefined ? allSubs.find((s) => s.Index === resolvedSubIdx) : undefined;
      const selectedSubIsGraphical = Boolean(
        selectedSub && isGraphicalSubtitleCodec(selectedSub.Codec)
      );

      let mpvSubtitleId: number | undefined;
      const subUrls: string[] = [];
      if (!subDisabled && resolvedSubIdx !== undefined && ms) {
        if (selectedSubIsGraphical) {
          const embeddedSubs = allSubs
            .filter((s) => !s.IsExternal)
            .sort((a, b) => a.Index - b.Index);
          const subOffset = embeddedSubs.findIndex((s) => s.Index === resolvedSubIdx);
          if (target === "mpv" && subOffset >= 0) {
            mpvSubtitleId = subOffset + 1;
          }
        } else {
          const extSub = buildSubtitleVttUrl(
            activeAccount,
            proxyPort,
            item.Id,
            ms.Id,
            resolvedSubIdx,
            true
          );
          if (extSub) subUrls.push(extSub);
        }
      }

      const urls = buildVideoStreamUrls({
        account: activeAccount,
        proxyPort,
        item,
        mediaSource: ms,
        playSessionId: pb.PlaySessionId,
      });
      const startSec =
        options.overrideResumeSec !== undefined
          ? options.overrideResumeSec
          : (item.UserData?.PlaybackPositionTicks || 0) / 10_000_000;
      await playInExternalPlayer(activeAccount.id, {
        itemId: item.Id,
        title: item.SeriesName ? `${item.SeriesName} - ${item.Name}` : item.Name,
        streamUrl: urls.externalDirectUrl,
        mediaSourceId: ms?.Id,
        playSessionId: pb.PlaySessionId,
        startSeconds: startSec,
        mpvAudioId: target === "mpv" && audioOffset >= 0 ? audioOffset + 1 : undefined,
        ...(mpvSubtitleId !== undefined ? { mpvSubtitleId } : {}),
        ...(subDisabled ? { disableSubtitles: true } : {}),
        subtitleUrls: subUrls,
        useExternalPlayer: target === "external",
      });
      if (request.signal.aborted) return;
      showToast(
        target === "mpv"
          ? `已唤起本地 MPV 播放器，进度将自动回传至 ${activeAccount.name}`
          : "已用第三方播放器打开，该方式不回传播放进度"
      );
    } catch (error: unknown) {
      if (request.signal.aborted) return;
      showToast(`${error instanceof Error ? error.message : String(error)}（已自动切换为内置播放器）`);
      openBuiltin(fallbackSubIdx);
    } finally {
      if (pendingLaunch.current === request) pendingLaunch.current = null;
    }
  };

  const playAudio = (track: MediaItem, queue: MediaItem[]) => {
    setAudioQueue(queue);
    setAudioTrack(track);
  };

  return (
    <div
      className={`h-screen w-screen text-ink flex flex-col overflow-hidden transition-colors duration-300 ${
        embeddedMpvActive ? "bg-transparent" : "app-ambient-canvas"
      }`}
    >
      <div className={embeddedMpvActive ? "invisible pointer-events-none" : "contents"}>
        <TitleBar
          canGoBack={navigation.index > 0}
          canGoForward={navigation.index < navigation.entries.length - 1}
          onBack={goBack}
          onForward={goForward}
          onSearchSubmit={(q) => {
          setSearchQuery(q);
          navigate({ kind: "search", initialQuery: q });
        }}
        searchValue={searchQuery}
        onSearchChange={setSearchQuery}
        activeAccount={activeAccount}
        onOpenAccounts={() => navigateFromSidebar({ kind: "accounts" })}
        mpvStatus={mpvStatus}
        theme={config.ui.theme}
        onCycleTheme={handleCycleTheme}
      />
      </div>

      <div
        className={`flex-1 flex min-h-0 overflow-hidden ${
          embeddedMpvActive ? "invisible pointer-events-none" : ""
        }`}
      >
        <Sidebar
          collapsed={sidebarCollapsed}
          onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
          currentPage={currentPage}
          activeSectionKey={activeSectionKey}
          onNavigate={navigateFromSidebar}
          libraries={libraries}
          activeAccount={activeAccount}
          librariesError={librariesError}
          onRetryLibraries={() => setLibrariesReloadToken((n) => n + 1)}
        />

        <main className="flex-1 min-h-0 relative overflow-hidden">
          {toastMsg && (
            <div
              role="status"
              aria-live="polite"
              className="fixed top-16 right-6 z-50 max-w-md px-4 py-2.5 rounded-2xl bg-app-elevated/95 backdrop-blur-xl border border-accent/35 shadow-float text-xs font-medium text-ink animate-fade-in"
            >
              {toastMsg}
            </div>
          )}

          {renderedViews.map(({ viewKey, page }) => {
            const isActive = viewKey === activeViewKey;
            return (
              <div
                key={viewKey}
                ref={(el) => {
                  if (el) paneRefs.current.set(viewKey, el);
                  else paneRefs.current.delete(viewKey);
                }}
                hidden={!isActive}
                aria-hidden={!isActive}
                onScroll={(e) => {
                  if (isActive) {
                    scrollPositionsRef.current.set(viewKey, e.currentTarget.scrollTop);
                  }
                }}
                className={
                  isActive
                    ? `h-full w-full overflow-y-auto relative ${audioTrack ? "pb-28" : ""}`
                    : "hidden"
                }
              >
                {page.kind === "accounts" || !activeAccount ? (
                  <AccountManagerView
                    config={config}
                    onConfigChange={setConfig}
                    onEnterHome={() => navigateFromSidebar({ kind: "home" })}
                  />
                ) : page.kind === "settings" ? (
                  <Suspense fallback={<div className="p-16 text-center text-xs text-ink-muted">正在加载偏好设置…</div>}>
                    <SettingsView config={config} onConfigChange={setConfig} />
                  </Suspense>
                ) : page.kind === "admin" ? (
                  <Suspense fallback={<div className="p-16 text-center text-xs text-ink-muted">正在加载服务器控制台…</div>}>
                    <ServerAdminView account={activeAccount} />
                  </Suspense>
                ) : page.kind === "home" ? (
                  <HomeView
                    key={`home-${resumeEpoch}`}
                    account={activeAccount}
                    proxyPort={proxyPort}
                    libraries={libraries}
                    uiConfig={config.ui}
                    onNavigate={navigate}
                    onPlayItem={launchVideo}
                  />
                ) : page.kind === "library" ? (
                  <LibraryBrowserView
                    mode="library"
                    library={page.library}
                    account={activeAccount}
                    proxyPort={proxyPort}
                    uiConfig={config.ui}
                    onNavigate={navigate}
                    onPlayItem={launchVideo}
                  />
                ) : page.kind === "favorites" ? (
                  <LibraryBrowserView
                    mode="favorites"
                    account={activeAccount}
                    proxyPort={proxyPort}
                    uiConfig={config.ui}
                    onNavigate={navigate}
                    onPlayItem={launchVideo}
                  />
                ) : page.kind === "collections" ? (
                  <LibraryBrowserView
                    mode="collections"
                    account={activeAccount}
                    proxyPort={proxyPort}
                    uiConfig={config.ui}
                    onNavigate={navigate}
                    onPlayItem={launchVideo}
                  />
                ) : page.kind === "music" ? (
                  <MusicHubView
                    account={activeAccount}
                    proxyPort={proxyPort}
                    onNavigate={navigate}
                    onPlayAudio={playAudio}
                  />
                ) : page.kind === "search" ? (
                  <SearchView
                    // 顶栏与页面内输入框共用同一个词：停在搜索页时改顶栏也能立刻过滤结果
                    initialQuery={searchQuery}
                    onQueryChange={setSearchQuery}
                    account={activeAccount}
                    proxyPort={proxyPort}
                    uiConfig={config.ui}
                    onNavigate={navigate}
                    onPlayItem={launchVideo}
                    onPlayAudio={playAudio}
                  />
                ) : page.kind === "person" ? (
                  <PersonDetailView
                    personId={page.personId}
                    personName={page.personName}
                    account={activeAccount}
                    proxyPort={proxyPort}
                    uiConfig={config.ui}
                    onNavigate={navigate}
                  />
                ) : page.kind === "item" ? (
                  <ItemDetailView
                    key={`item-${page.itemId}-${resumeEpoch}`}
                    itemId={page.itemId}
                    initialItem={page.initialItem}
                    account={activeAccount}
                    proxyPort={proxyPort}
                    posterDensity={config.ui.posterDensity}
                    playerConfig={config.player}
                    onNavigate={navigate}
                    onPlayVideo={launchVideo}
                    onPlayAudio={playAudio}
                    onOpenAdminModal={(mode, item, onSaved) =>
                      setAdminModal({ mode, item, onSaved })
                    }
                  />
                ) : null}
              </div>
            );
          })}
        </main>
      </div>

      {/* Persistent Bottom Mini Audio Player */}
      {activeAccount && audioTrack && !embeddedMpvActive && (
        <MiniAudioPlayerBar
          account={activeAccount}
          proxyPort={proxyPort}
          currentTrack={audioTrack}
          queue={audioQueue}
          sidebarCollapsed={sidebarCollapsed}
          onSelectTrack={setAudioTrack}
          onCloseAudio={() => {
            setAudioTrack(null);
            setAudioQueue([]);
          }}
        />
      )}

      {/* Fullscreen / Overlay Built-in Video Player (Web Engine OR Embedded Win32 MPV) + Danmaku */}
      {activeAccount && playingVideo && (
        <VideoPlayerOverlay
          item={playingVideo.item}
          account={activeAccount}
          proxyPort={proxyPort}
          playerConfig={config.player}
          danmakuConfig={config.danmaku}
          preferredEngine={playingVideo.preferredEngine}
          mpvAvailable={mpvAvailable}
          initialMediaSourceId={playingVideo.mediaSourceId}
          initialAudioIndex={playingVideo.audioStreamIndex}
          initialSubtitleIndex={playingVideo.subtitleStreamIndex}
          initialPositionSec={playingVideo.initialPositionSec}
          onEmbeddedMpvActiveChange={setEmbeddedMpvActive}
          onUpdateDanmakuConfig={(nextDanmaku) => {
            setConfig((prev) => {
              const nextCfg = { ...prev, danmaku: nextDanmaku };
              pendingDanmakuCfgRef.current = nextCfg;
              if (danmakuSaveTimerRef.current) clearTimeout(danmakuSaveTimerRef.current);
              danmakuSaveTimerRef.current = setTimeout(() => {
                danmakuSaveTimerRef.current = null;
                const toSave = pendingDanmakuCfgRef.current;
                pendingDanmakuCfgRef.current = null;
                if (toSave) void saveAppConfig(toSave);
              }, 400);
              return nextCfg;
            });
          }}
          onSwitchItem={(nextEp, opts) =>
            setPlayingVideo((prev) => ({
              item: nextEp,
              preferredEngine: prev?.preferredEngine,
              subtitleStreamIndex: opts?.subtitleStreamIndex,
            }))
          }
          onHandOffToMpv={(it, options) => launchVideo(it, { ...options, target: "mpv" })}
          onClose={() => {
            setEmbeddedMpvActive(false);
            setPlayingVideo(null);
          }}
        />
      )}

      {/* Admin Metadata / Identify / Image Modals */}
      {activeAccount && adminModal && (
        <Suspense fallback={null}>
          {adminModal.mode === "edit" && (
            <MetadataEditModal
              account={activeAccount}
              item={adminModal.item}
              onSaved={adminModal.onSaved}
              onClose={() => setAdminModal(null)}
            />
          )}
          {adminModal.mode === "identify" && (
            <RemoteIdentifyModal
              account={activeAccount}
              item={adminModal.item}
              onSaved={adminModal.onSaved}
              onClose={() => setAdminModal(null)}
            />
          )}
          {adminModal.mode === "images" && (
            <ImageManagerModal
              account={activeAccount}
              proxyPort={proxyPort}
              item={adminModal.item}
              onSaved={adminModal.onSaved}
              onClose={() => setAdminModal(null)}
            />
          )}
        </Suspense>
      )}
    </div>
  );
}

export default App;
