import React, { useEffect, useRef, useState } from "react";
import {
  AppConfig,
  MediaItem,
  MpvProgressEvent,
  NavPage,
  ServerAccount,
} from "./types/media";
import {
  getDefaultConfig,
  getRuntimeInfo,
  loadAppConfig,
  playInExternalPlayer,
  saveAppConfig,
  subscribeMpvProgress,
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

export const App: React.FC = () => {
  const [config, setConfig] = useState<AppConfig>(getDefaultConfig());
  const [proxyPort, setProxyPort] = useState<number>(0);
  const [booted, setBooted] = useState(false);

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [libraries, setLibraries] = useState<MediaItem[]>([]);

  // Navigation history stack
  const [history, setHistory] = useState<NavPage[]>([{ kind: "home" }]);
  const [historyIndex, setHistoryIndex] = useState(0);

  // Video Player Overlay State
  const [playingVideo, setPlayingVideo] = useState<{
    item: MediaItem;
    mediaSourceId?: string;
    audioStreamIndex?: number;
    subtitleStreamIndex?: number;
  } | null>(null);

  // MPV Live Status & Notification Toast
  const [mpvStatus, setMpvStatus] = useState<MpvProgressEvent | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastIdRef = useRef(0);
  const libraryRequestRef = useRef(0);

  // Persistent Audio Player State
  const [audioTrack, setAudioTrack] = useState<MediaItem | null>(null);
  const [audioQueue, setAudioQueue] = useState<MediaItem[]>([]);

  // Admin Modals State
  const [adminModal, setAdminModal] = useState<{
    mode: "edit" | "identify" | "images";
    item: MediaItem;
    onSaved: () => void;
  } | null>(null);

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
        if (!cfg.activeAccountId || cfg.accounts.length === 0) {
          setHistory([{ kind: "accounts" }]);
          setHistoryIndex(0);
        }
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
          if (mounted) setMpvStatus(ev.active ? ev : null);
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

  useEffect(() => {
    const requestId = ++libraryRequestRef.current;
    if (!activeAccount) {
      setLibraries([]);
      return;
    }
    getLibraries(activeAccount)
      .then((result) => {
        if (libraryRequestRef.current === requestId) setLibraries(result);
      })
      .catch((error: unknown) => {
        if (libraryRequestRef.current === requestId) {
          showToast(`加载媒体库列表失败: ${error instanceof Error ? error.message : String(error)}`);
        }
      });
  }, [activeAccount]);

  const currentPage = history[historyIndex] || { kind: "home" };

  const navigate = (page: NavPage) => {
    const sliced = history.slice(0, historyIndex + 1);
    sliced.push(page);
    setHistory(sliced);
    setHistoryIndex(sliced.length - 1);
  };

  const launchVideo = async (
    item: MediaItem,
    options?: {
      preferMpv?: boolean;
      useExternal?: boolean;
      mediaSourceId?: string;
      audioStreamIndex?: number;
      subtitleStreamIndex?: number;
      overrideResumeSec?: number;
    }
  ) => {
    if (!activeAccount) return;

    const shouldUseMpv =
      options?.preferMpv ?? config.player.defaultPlayer === "mpv";
    const shouldUseExternal =
      options?.useExternal ?? config.player.defaultPlayer === "external";

    if (shouldUseMpv || shouldUseExternal) {
      if (activeAccount.serverType === "demo") {
        showToast(
          "演示媒体库使用内置流渲染，已为你打开内置弹幕播放器（连接真实 Emby/Jellyfin 即可直通 MPV）"
        );
        setPlayingVideo({ item, ...options });
        return;
      }

      try {
        const pb = await getPlaybackInfo(activeAccount, item.Id, {
          audioStreamIndex: options?.audioStreamIndex,
          subtitleStreamIndex: options?.subtitleStreamIndex,
        });
        const ms =
          pb.MediaSources?.find((s) => s.Id === options?.mediaSourceId) ||
          pb.MediaSources?.[0] ||
          item.MediaSources?.[0];

        const urls = buildVideoStreamUrls({
          account: activeAccount,
          proxyPort,
          item,
          mediaSource: ms,
          playSessionId: pb.PlaySessionId,
        });

        const subUrls: string[] = [];
        if (options?.subtitleStreamIndex !== undefined && ms) {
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
          options?.overrideResumeSec !== undefined
            ? options.overrideResumeSec
            : (item.UserData?.PlaybackPositionTicks || 0) / 10_000_000;

        await playInExternalPlayer(activeAccount.id, {
          itemId: item.Id,
          title: item.SeriesName ? `${item.SeriesName} - ${item.Name}` : item.Name,
          streamUrl: urls.externalDirectUrl,
          mediaSourceId: ms?.Id,
          playSessionId: pb.PlaySessionId,
          startSeconds: startSec,
          subtitleUrls: subUrls,
          useExternalPlayer: shouldUseExternal && !shouldUseMpv,
        });
        showToast(`已唤起本地 MPV 播放器，进度将自动回传至 ${activeAccount.name}`);
      } catch (error: unknown) {
        showToast(`${error instanceof Error ? error.message : String(error)}（已自动切换为内置播放器）`);
        setPlayingVideo({ item, ...options });
      }
      return;
    }

    setPlayingVideo({
      item,
      mediaSourceId: options?.mediaSourceId,
      audioStreamIndex: options?.audioStreamIndex,
      subtitleStreamIndex: options?.subtitleStreamIndex,
    });
  };

  if (!booted) {
    return <div className="h-screen w-screen bg-app-bg" />;
  }

  return (
    <div className="h-screen w-screen app-ambient-canvas text-ink flex flex-col overflow-hidden transition-colors duration-300">
      <TitleBar
        canGoBack={historyIndex > 0}
        canGoForward={historyIndex < history.length - 1}
        onBack={() => historyIndex > 0 && setHistoryIndex((i) => i - 1)}
        onForward={() =>
          historyIndex < history.length - 1 && setHistoryIndex((i) => i + 1)
        }
        onSearchSubmit={(q) => navigate({ kind: "search", initialQuery: q })}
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
        />

        <main className="flex-1 overflow-y-auto relative">
          {toastMsg && (
            <div className="fixed top-16 right-6 z-50 max-w-md px-4 py-2.5 rounded-2xl bg-app-elevated/95 backdrop-blur-xl border border-accent/35 shadow-float text-xs font-medium text-ink animate-fade-in">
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
              account={activeAccount}
              proxyPort={proxyPort}
              libraries={libraries}
              uiConfig={config.ui}
              onNavigate={navigate}
              onPlayItem={(it, preferMpv) => launchVideo(it, { preferMpv })}
            />
          ) : currentPage.kind === "library" ? (
            <LibraryBrowserView
              mode="library"
              library={currentPage.library}
              account={activeAccount}
              proxyPort={proxyPort}
              uiConfig={config.ui}
              onNavigate={navigate}
              onPlayItem={(it) => launchVideo(it)}
            />
          ) : currentPage.kind === "favorites" ? (
            <LibraryBrowserView
              mode="favorites"
              account={activeAccount}
              proxyPort={proxyPort}
              uiConfig={config.ui}
              onNavigate={navigate}
              onPlayItem={(it) => launchVideo(it)}
            />
          ) : currentPage.kind === "collections" ? (
            <LibraryBrowserView
              mode="collections"
              account={activeAccount}
              proxyPort={proxyPort}
              uiConfig={config.ui}
              onNavigate={navigate}
              onPlayItem={(it) => launchVideo(it)}
            />
          ) : currentPage.kind === "music" ? (
            <MusicHubView
              account={activeAccount}
              proxyPort={proxyPort}
              onNavigate={navigate}
              onPlayAudio={(track, q) => {
                setAudioQueue(q);
                setAudioTrack(track);
              }}
            />
          ) : currentPage.kind === "search" ? (
            <SearchView
              initialQuery={currentPage.initialQuery}
              account={activeAccount}
              proxyPort={proxyPort}
              uiConfig={config.ui}
              onNavigate={navigate}
              onPlayItem={(it) => launchVideo(it)}
              onPlayAudio={(track, q) => {
                setAudioQueue(q);
                setAudioTrack(track);
              }}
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
              itemId={currentPage.itemId}
              initialItem={currentPage.initialItem}
              account={activeAccount}
              proxyPort={proxyPort}
              onNavigate={navigate}
              onPlayVideo={(it, opts) => launchVideo(it, opts)}
              onPlayAudio={(track, q) => {
                setAudioQueue(q);
                setAudioTrack(track);
              }}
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
          onUpdateDanmakuConfig={async (nextDanmaku) => {
            const nextCfg = { ...config, danmaku: nextDanmaku };
            setConfig(nextCfg);
            await saveAppConfig(nextCfg);
          }}
          onSwitchItem={(nextEp) => setPlayingVideo({ item: nextEp })}
          onHandOffToMpv={(it, resumeSec) =>
            launchVideo(it, { preferMpv: true, overrideResumeSec: resumeSec })
          }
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
};

export default App;
