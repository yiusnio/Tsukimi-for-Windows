import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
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
import {
  ImageManagerModal,
  MetadataEditModal,
  RemoteIdentifyModal,
  ServerAdminView,
} from "./components/AdminAndModals";
import { SettingsView } from "./components/SettingsView";
import { applyThemeToDom } from "./components/ui";
import { checkForUpdate, getUpdateState } from "./services/updater";

interface NavigationState {
  pages: NavPage[];
  index: number;
}

function pageKey(page: NavPage): string {
  switch (page.kind) {
    case "library":
      return `library:${page.library.Id}`;
    case "item":
      return `item:${page.itemId}`;
    case "person":
      return `person:${page.personId}`;
    case "search":
      return `search:${(page.initialQuery || "").trim()}`;
    default:
      return page.kind;
  }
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

  // Sync Day/Night/System theme & Accent color to DOM
  useEffect(() => {
    applyThemeToDom(config.ui.theme, config.ui.accentColor);
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    const listener = () => {
      if (config.ui.theme === "system") {
        applyThemeToDom("system", config.ui.accentColor);
      }
    };
    mq?.addEventListener?.("change", listener);
    return () => mq?.removeEventListener?.("change", listener);
  }, [config.ui.theme, config.ui.accentColor]);

  // Only reveal the translucent CSS canvas after the native effect succeeds.
  // Unsupported Windows versions keep the normal opaque CSS fallback.
  useEffect(() => {
    if (!isTauriEnv()) return;
    let alive = true;
    getCurrentWindow()
      .setEffects({ effects: [Effect.Mica] })
      .then(() => {
        if (alive) document.documentElement.classList.add("mica-enabled");
      })
      .catch(() => {
        if (alive) document.documentElement.classList.remove("mica-enabled");
      });
    return () => {
      alive = false;
      document.documentElement.classList.remove("mica-enabled");
    };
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
  setConfig: (config: AppConfig) => void;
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

  // Navigation history stack
  const [navigation, setNavigation] = useState<NavigationState>({
    pages: [{ kind: config.activeAccountId && activeAccount ? "home" : "accounts" }],
    index: 0,
  });

  // Video Player Overlay State
  const [playingVideo, setPlayingVideo] = useState<{
    item: MediaItem;
    mediaSourceId?: string;
    audioStreamIndex?: number;
    subtitleStreamIndex?: number;
    /** MPV 唤起失败回退内置播放器时，保留交接时的续播位置 */
    initialPositionSec?: number;
  } | null>(null);

  /** 防止连点「调用 MPV 播放」重复拉起多个外部播放器会话 */
  const pendingLaunch = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => pendingLaunch.current?.abort(), []);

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

  const currentPage = navigation.pages[navigation.index] || { kind: "home" };

  // 顶部搜索框与搜索页共用同一个关键词，避免两处输入内容互相覆盖
  useEffect(() => {
    const page = navigation.pages[navigation.index];
    if (page?.kind === "search") setSearchQuery(page.initialQuery || "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigation.pages, navigation.index]);

  const navigate = (page: NavPage) => {
    setNavigation((previous) => {
      const activePage = previous.pages[previous.index];
      if (activePage && pageKey(activePage) === pageKey(page)) return previous;

      const pages = previous.pages.slice(0, previous.index + 1);
      pages.push(page);
      return { pages, index: pages.length - 1 };
    });
  };

  const goBack = () => {
    setNavigation((previous) =>
      previous.index > 0 ? { ...previous, index: previous.index - 1 } : previous
    );
  };

  const goForward = () => {
    setNavigation((previous) =>
      previous.index < previous.pages.length - 1
        ? { ...previous, index: previous.index + 1 }
        : previous
    );
  };

  const launchVideo = async (item: MediaItem, options: VideoLaunchOptions = {}) => {
    if (!activeAccount) return;
    const target = options.target ?? config.player.defaultPlayer;
    const openBuiltin = () => {
      setPlayingVideo({
        item,
        mediaSourceId: options.mediaSourceId,
        audioStreamIndex: options.audioStreamIndex,
        subtitleStreamIndex: options.subtitleStreamIndex,
        initialPositionSec: options.overrideResumeSec,
      });
    };
    if (target === "builtin" || activeAccount.serverType === "demo") {
      pendingLaunch.current?.abort();
      pendingLaunch.current = null;
      if (target !== "builtin") showToast("演示媒体库已使用内置弹幕播放器");
      openBuiltin();
      return;
    }
    if (pendingLaunch.current) {
      showToast("正在唤起本地播放器，请稍候…");
      return;
    }
    const request = new AbortController();
    pendingLaunch.current = request;
    try {
      const pb = await getPlaybackInfo(activeAccount, item.Id, {
        mediaSourceId: options.mediaSourceId,
        audioStreamIndex: options.audioStreamIndex,
        subtitleStreamIndex: options.subtitleStreamIndex,
      });
      if (request.signal.aborted) return;
      const sources = pb.MediaSources?.length ? pb.MediaSources : item.MediaSources;
      const ms = sources?.find((s) => s.Id === options.mediaSourceId) ?? sources?.[0];
      // MPV 的 aid 从 1 开始，只计入当前文件中的音轨。
      const embeddedAudio = ms?.MediaStreams
        ?.filter((s) => s.Type === "Audio" && !s.IsExternal)
        .sort((a, b) => a.Index - b.Index);
      const audioOffset = embeddedAudio?.findIndex((s) => s.Index === options.audioStreamIndex) ?? -1;
      const urls = buildVideoStreamUrls({
        account: activeAccount,
        proxyPort,
        item,
        mediaSource: ms,
        playSessionId: pb.PlaySessionId,
      });
      const subUrls: string[] = [];
      if (options.subtitleStreamIndex !== undefined && ms) {
        const extSub = buildSubtitleVttUrl(
          activeAccount,
          proxyPort,
          item.Id,
          ms.Id,
          options.subtitleStreamIndex,
          true
        );
        if (extSub) subUrls.push(extSub);
      }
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
      openBuiltin();
    } finally {
      if (pendingLaunch.current === request) pendingLaunch.current = null;
    }
  };

  const playAudio = (track: MediaItem, queue: MediaItem[]) => {
    setAudioQueue(queue);
    setAudioTrack(track);
  };

  return (
    <div className="h-screen w-screen app-ambient-canvas text-ink flex flex-col overflow-hidden transition-colors duration-300">
      <TitleBar
        canGoBack={navigation.index > 0}
        canGoForward={navigation.index < navigation.pages.length - 1}
        onBack={goBack}
        onForward={goForward}
        onSearchSubmit={(q) => {
          setSearchQuery(q);
          navigate({ kind: "search", initialQuery: q });
        }}
        searchValue={searchQuery}
        onSearchChange={setSearchQuery}
        activeAccount={activeAccount}
        onOpenAccounts={() => navigate({ kind: "accounts" })}
        mpvStatus={mpvStatus}
        theme={config.ui.theme}
        onCycleTheme={handleCycleTheme}
      />

      <div className="flex-1 flex min-h-0 overflow-hidden">
        <Sidebar
          collapsed={sidebarCollapsed}
          onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
          currentPage={currentPage}
          onNavigate={navigate}
          libraries={libraries}
          activeAccount={activeAccount}
          librariesError={librariesError}
          onRetryLibraries={() => setLibrariesReloadToken((n) => n + 1)}
        />

        <main className={`flex-1 overflow-y-auto relative ${audioTrack ? "pb-28" : ""}`}>
          {toastMsg && (
            <div
              role="status"
              aria-live="polite"
              className="fixed top-16 right-6 z-50 max-w-md px-4 py-2.5 rounded-2xl bg-app-elevated/95 backdrop-blur-xl border border-accent/35 shadow-float text-xs font-medium text-ink animate-fade-in"
            >
              {toastMsg}
            </div>
          )}

          {currentPage.kind === "accounts" || !activeAccount ? (
            <AccountManagerView
              config={config}
              onConfigChange={setConfig}
              onEnterHome={() => navigate({ kind: "home" })}
            />
          ) : currentPage.kind === "settings" ? (
            <SettingsView config={config} onConfigChange={setConfig} />
          ) : currentPage.kind === "admin" ? (
            <ServerAdminView account={activeAccount} />
          ) : currentPage.kind === "home" ? (
            <HomeView
              key={`home-${resumeEpoch}`}
              account={activeAccount}
              proxyPort={proxyPort}
              libraries={libraries}
              uiConfig={config.ui}
              onNavigate={navigate}
              onPlayItem={launchVideo}
            />
          ) : currentPage.kind === "library" ? (
            <LibraryBrowserView
              mode="library"
              library={currentPage.library}
              account={activeAccount}
              proxyPort={proxyPort}
              uiConfig={config.ui}
              onNavigate={navigate}
              onPlayItem={launchVideo}
            />
          ) : currentPage.kind === "favorites" ? (
            <LibraryBrowserView
              mode="favorites"
              account={activeAccount}
              proxyPort={proxyPort}
              uiConfig={config.ui}
              onNavigate={navigate}
              onPlayItem={launchVideo}
            />
          ) : currentPage.kind === "collections" ? (
            <LibraryBrowserView
              mode="collections"
              account={activeAccount}
              proxyPort={proxyPort}
              uiConfig={config.ui}
              onNavigate={navigate}
              onPlayItem={launchVideo}
            />
          ) : currentPage.kind === "music" ? (
            <MusicHubView
              account={activeAccount}
              proxyPort={proxyPort}
              onNavigate={navigate}
              onPlayAudio={playAudio}
            />
          ) : currentPage.kind === "search" ? (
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
          ) : currentPage.kind === "person" ? (
            <PersonDetailView
              personId={currentPage.personId}
              personName={currentPage.personName}
              account={activeAccount}
              proxyPort={proxyPort}
              uiConfig={config.ui}
              onNavigate={navigate}
            />
          ) : currentPage.kind === "item" ? (
            <ItemDetailView
              key={`item-${currentPage.itemId}-${resumeEpoch}`}
              itemId={currentPage.itemId}
              initialItem={currentPage.initialItem}
              account={activeAccount}
              proxyPort={proxyPort}
              posterDensity={config.ui.posterDensity}
              onNavigate={navigate}
              onPlayVideo={launchVideo}
              onPlayAudio={playAudio}
              onOpenAdminModal={(mode, item, onSaved) =>
                setAdminModal({ mode, item, onSaved })
              }
            />
          ) : null}
        </main>
      </div>

      {/* Persistent Bottom Mini Audio Player */}
      {activeAccount && audioTrack && (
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

      {/* Fullscreen / Overlay Built-in Video Player + Danmaku */}
      {activeAccount && playingVideo && (
        <VideoPlayerOverlay
          item={playingVideo.item}
          account={activeAccount}
          proxyPort={proxyPort}
          playerConfig={config.player}
          danmakuConfig={config.danmaku}
          initialMediaSourceId={playingVideo.mediaSourceId}
          initialAudioIndex={playingVideo.audioStreamIndex}
          initialSubtitleIndex={playingVideo.subtitleStreamIndex}
          initialPositionSec={playingVideo.initialPositionSec}
          onUpdateDanmakuConfig={async (nextDanmaku) => {
            const nextCfg = { ...config, danmaku: nextDanmaku };
            setConfig(nextCfg);
            await saveAppConfig(nextCfg);
          }}
          onSwitchItem={(nextEp) => setPlayingVideo({ item: nextEp })}
          onHandOffToMpv={(it, options) => launchVideo(it, { ...options, target: "mpv" })}
          onClose={() => setPlayingVideo(null)}
        />
      )}

      {/* Admin Metadata / Identify / Image Modals */}
      {activeAccount && adminModal?.mode === "edit" && (
        <MetadataEditModal
          account={activeAccount}
          item={adminModal.item}
          onSaved={adminModal.onSaved}
          onClose={() => setAdminModal(null)}
        />
      )}
      {activeAccount && adminModal?.mode === "identify" && (
        <RemoteIdentifyModal
          account={activeAccount}
          item={adminModal.item}
          onSaved={adminModal.onSaved}
          onClose={() => setAdminModal(null)}
        />
      )}
      {activeAccount && adminModal?.mode === "images" && (
        <ImageManagerModal
          account={activeAccount}
          proxyPort={proxyPort}
          item={adminModal.item}
          onSaved={adminModal.onSaved}
          onClose={() => setAdminModal(null)}
        />
      )}
    </div>
  );
}

export default App;
