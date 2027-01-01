import { invoke } from "@tauri-apps/api/core";
import { listen, UnlistenFn } from "@tauri-apps/api/event";
import {
  AppConfig,
  DanmakuComment,
  DanmakuEpisodeMatch,
  EmbeddedMpvCommand,
  EmbeddedMpvStateEvent,
  MpvControlAction,
  MpvInstallProgressEvent,
  MpvInstallResult,
  MpvProgressEvent,
  PlayerAvailability,
  QuickConnectInitResult,
  RuntimeInfo,
  ServerAccount,
  ServerProbeResult,
} from "../types/media";

const STORAGE_KEY = "tsukimi_windows_fallback_config_v1";
let runtimeProxyCapability = "";

export function getRuntimeProxyCapability(): string {
  return runtimeProxyCapability;
}

export function isTauriEnv(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function getDefaultConfig(): AppConfig {
  return {
    deviceId: "tsukimi-web-preview-device",
    activeAccountId: null,
    accounts: [],
    player: {
      defaultPlayer: "builtin",
      mpvPath: "",
      externalPlayerPath: "",
      hwdec: "auto-safe",
      mpvExtraArgs: "",
      preferDirectPlay: true,
      maxStreamingBitrate: null,
      defaultAudioLang: "chi,zho,jpn,eng",
      defaultSubtitleLang: "chi,zho,chs",
      autoPlayNext: true,
    },
    danmaku: {
      enabled: true,
      apiBaseUrl: "https://api.dandanplay.net",
      appId: "",
      appSecret: "",
      opacity: 0.85,
      fontSize: 24,
      speed: 1.0,
      displayArea: 0.75,
      blockTop: false,
      blockBottom: false,
      blockColor: false,
      blockKeywords: [],
      autoMatch: true,
    },
    ui: {
      theme: "dark",
      accentColor: "#7aa2f7",
      posterDensity: "comfortable",
      backdropBlur: true,
      closeToTray: true,
      globalProxyUrl: null,
    },
  };
}

function normalizeAppConfig(value: unknown): AppConfig {
  const defaults = getDefaultConfig();
  const candidate = value && typeof value === "object" ? (value as Partial<AppConfig>) : {};
  return {
    ...defaults,
    ...candidate,
    accounts: Array.isArray(candidate.accounts) ? candidate.accounts : defaults.accounts,
    player: { ...defaults.player, ...candidate.player },
    danmaku: { ...defaults.danmaku, ...candidate.danmaku },
    ui: { ...defaults.ui, ...candidate.ui },
  };
}

export async function getRuntimeInfo(): Promise<RuntimeInfo> {
  const runtime = isTauriEnv()
    ? await invoke<RuntimeInfo>("get_runtime_info")
    : { proxyPort: 0, proxyCapability: "", platform: "windows-web", version: "0.1.0" };
  runtimeProxyCapability = runtime.proxyCapability;
  return runtime;
}

let pendingConfigWarning: string | null = null;

/** 取出（并清空）启动期配置加载的告警，供界面一次性提示 */
export function takeConfigLoadWarning(): string | null {
  const warning = pendingConfigWarning;
  pendingConfigWarning = null;
  return warning;
}

export async function loadAppConfig(): Promise<AppConfig> {
  if (isTauriEnv()) {
    return normalizeAppConfig(await invoke<unknown>("get_config"));
  }
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return normalizeAppConfig(JSON.parse(raw));
  } catch {
    // 配置损坏不能静默退回默认值：先备份原始内容，再登记一条启动提示
    try {
      if (raw) localStorage.setItem(`${STORAGE_KEY}.corrupt`, raw);
    } catch {
      // 备份失败也不阻断启动，告警照常上报
    }
    pendingConfigWarning = "本地配置无法解析，已备份原数据并恢复为默认设置";
  }
  return getDefaultConfig();
}

export async function saveAppConfig(config: AppConfig): Promise<AppConfig> {
  if (isTauriEnv()) {
    return invoke<AppConfig>("save_config", { config });
  }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  return config;
}

export async function probeMediaServer(
  serverUrl: string,
  proxyUrl?: string | null,
  acceptInvalidCerts = false
): Promise<ServerProbeResult> {
  if (isTauriEnv()) {
    return invoke<ServerProbeResult>("probe_server", {
      serverUrl,
      proxyUrl: proxyUrl || null,
      acceptInvalidCerts,
    });
  }
  const base = serverUrl.trim().replace(/\/+$/, "");
  const resp = await fetch(`${base}/System/Info/Public`);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const data = await resp.json();
  return {
    resolvedUrl: base,
    serverName: data.ServerName || "Media Server",
    version: data.Version || "Unknown",
    serverType: String(data.ProductName || "").toLowerCase().includes("emby") ? "emby" : "jellyfin",
    serverId: data.Id || "",
    quickConnectEnabled: false,
  };
}

export async function loginMediaAccount(params: {
  serverUrl: string;
  serverType?: string;
  username: string;
  password: string;
  proxyUrl?: string | null;
  acceptInvalidCerts: boolean;
  remark?: string | null;
}): Promise<AppConfig> {
  if (isTauriEnv()) {
    return invoke<AppConfig>("login_account", {
      serverUrl: params.serverUrl,
      serverType: params.serverType || null,
      username: params.username,
      password: params.password,
      proxyUrl: params.proxyUrl || null,
      acceptInvalidCerts: params.acceptInvalidCerts,
      remark: params.remark || null,
    });
  }
  throw new Error("请在 Tauri 桌面客户端中连接远程服务器，或点击「进入演示媒体库」体验全部功能");
}

export async function initiateQuickConnect(
  serverUrl: string,
  proxyUrl?: string | null,
  acceptInvalidCerts = false
): Promise<QuickConnectInitResult> {
  return invoke<QuickConnectInitResult>("quick_connect_init", {
    serverUrl,
    proxyUrl: proxyUrl || null,
    acceptInvalidCerts,
  });
}

export async function pollQuickConnect(params: {
  serverUrl: string;
  secret: string;
  proxyUrl?: string | null;
  acceptInvalidCerts: boolean;
  remark?: string | null;
}): Promise<AppConfig | null> {
  return invoke<AppConfig | null>("quick_connect_poll", {
    serverUrl: params.serverUrl,
    secret: params.secret,
    proxyUrl: params.proxyUrl || null,
    acceptInvalidCerts: params.acceptInvalidCerts,
    remark: params.remark || null,
  });
}

export async function upsertAccount(account: ServerAccount): Promise<AppConfig> {
  if (isTauriEnv()) {
    return invoke<AppConfig>("upsert_account", { account });
  }
  const cfg = await loadAppConfig();
  const idx = cfg.accounts.findIndex((a) => a.id === account.id);
  if (idx >= 0) cfg.accounts[idx] = account;
  else {
    cfg.accounts.push(account);
    cfg.activeAccountId = account.id;
  }
  return saveAppConfig(cfg);
}

export async function removeAccount(accountId: string): Promise<AppConfig> {
  if (isTauriEnv()) {
    return invoke<AppConfig>("remove_account", { accountId });
  }
  const cfg = await loadAppConfig();
  cfg.accounts = cfg.accounts.filter((a) => a.id !== accountId);
  if (cfg.activeAccountId === accountId) {
    cfg.activeAccountId = cfg.accounts[0]?.id ?? null;
  }
  return saveAppConfig(cfg);
}

export async function setActiveAccount(accountId: string | null): Promise<AppConfig> {
  if (isTauriEnv()) {
    return invoke<AppConfig>("set_active_account", { accountId });
  }
  const cfg = await loadAppConfig();
  cfg.activeAccountId = accountId;
  return saveAppConfig(cfg);
}

export async function backendApiRequest<T = unknown>(
  accountId: string,
  method: string,
  endpoint: string,
  query?: Record<string, string>,
  body?: unknown
): Promise<T> {
  return invoke<T>("api_request", {
    accountId,
    method,
    endpoint,
    query: query || null,
    body: body !== undefined ? body : null,
  });
}

export async function uploadItemImageBase64(
  accountId: string,
  itemId: string,
  imageType: string,
  contentType: string,
  base64Data: string
): Promise<void> {
  return invoke<void>("upload_item_image", {
    accountId,
    itemId,
    imageType,
    contentType,
    base64Data,
  });
}

export async function detectExternalPlayers(): Promise<PlayerAvailability> {
  if (isTauriEnv()) {
    return invoke<PlayerAvailability>("detect_players");
  }
  return {
    mpvFound: false,
    mpvResolvedPath: null,
    mpvConfiguredInvalid: false,
    managedMpvPath: null,
    externalFound: false,
    externalResolvedPath: null,
  };
}

export async function installPortableMpv(): Promise<MpvInstallResult> {
  if (!isTauriEnv()) {
    throw new Error("便携版 MPV 一键下载仅在 Windows 桌面端可用");
  }
  return invoke<MpvInstallResult>("install_portable_mpv");
}

export async function subscribeMpvInstallProgress(
  handler: (ev: MpvInstallProgressEvent) => void
): Promise<UnlistenFn> {
  if (isTauriEnv()) {
    return listen<MpvInstallProgressEvent>("mpv-install-progress", (event) =>
      handler(event.payload)
    );
  }
  return async () => {};
}

export async function startEmbeddedMpv(
  accountId: string | null,
  request: {
    sessionToken: string;
    itemId: string;
    title: string;
    streamUrl: string;
    mediaSourceId?: string;
    playSessionId?: string;
    startSeconds: number;
    mpvAudioId?: number;
    mpvSubtitleId?: number;
    externalSubtitleUrl?: string;
    disableSubtitles?: boolean;
    volume: number;
    muted: boolean;
    speed: number;
    subScale: number;
    subDelay: number;
  }
): Promise<string> {
  if (!isTauriEnv()) {
    throw new Error("内嵌 MPV 硬解仅在 Windows 桌面端可用");
  }
  return invoke<string>("mpv_embed_start", {
    accountId,
    request,
  });
}

export async function sendEmbeddedMpvCommand(command: EmbeddedMpvCommand): Promise<void> {
  if (isTauriEnv()) {
    return invoke<void>("mpv_embed_command", { command });
  }
}

export async function stopEmbeddedMpv(sessionToken?: string | null): Promise<void> {
  if (isTauriEnv()) {
    return invoke<void>("mpv_embed_stop", {
      sessionToken: sessionToken ?? null,
    });
  }
}

export async function subscribeEmbeddedMpvEvents(
  handler: (ev: EmbeddedMpvStateEvent) => void
): Promise<UnlistenFn> {
  if (isTauriEnv()) {
    return listen<EmbeddedMpvStateEvent>("mpv-embed-event", (event) =>
      handler(event.payload)
    );
  }
  return async () => {};
}

export async function playInExternalPlayer(
  accountId: string | null,
  request: {
    itemId: string;
    title: string;
    streamUrl: string;
    mediaSourceId?: string;
    playSessionId?: string;
    startSeconds: number;
    mpvAudioId?: number;
    mpvSubtitleId?: number;
    disableSubtitles?: boolean;
    subtitleUrls: string[];
    useExternalPlayer: boolean;
  }
): Promise<string> {
  if (!isTauriEnv()) {
    throw new Error("外部 MPV 联动仅在 Windows 桌面端可用");
  }
  return invoke<string>("play_in_external", {
    accountId,
    request,
  });
}

export async function sendMpvCommand(action: MpvControlAction): Promise<void> {
  if (isTauriEnv()) {
    return invoke<void>("control_mpv", { action });
  }
}

export async function subscribeMainWindowHidden(handler: () => void): Promise<UnlistenFn> {
  if (isTauriEnv()) {
    return listen("main-window-hidden", () => handler());
  }
  return async () => {};
}

export async function subscribeMpvProgress(
  handler: (ev: MpvProgressEvent) => void
): Promise<UnlistenFn> {
  if (isTauriEnv()) {
    return listen<MpvProgressEvent>("mpv-progress", (event) => handler(event.payload));
  }
  return async () => {};
}

export async function searchDanmakuEpisodes(
  anime: string,
  episode?: string
): Promise<DanmakuEpisodeMatch[]> {
  if (isTauriEnv()) {
    return invoke<DanmakuEpisodeMatch[]>("dandan_search", {
      anime,
      episode: episode || null,
    });
  }
  return [];
}

export async function fetchDanmakuComments(episodeId: number): Promise<DanmakuComment[]> {
  if (isTauriEnv()) {
    return invoke<DanmakuComment[]>("dandan_comments", { episodeId });
  }
  return [];
}

export async function loadLocalDanmakuFile(filePath: string): Promise<DanmakuComment[]> {
  if (isTauriEnv()) {
    return invoke<DanmakuComment[]>("load_danmaku_file", { filePath });
  }
  return [];
}

export interface EmbeddedSubtitleSnapshot {
  status: "pending" | "unchanged" | "ready" | "unsupported";
  version: number;
  tracksReady: boolean;
  format: "ass" | "vtt" | null;
  content: string | null;
  cueCount: number;
}

export async function getEmbeddedSubtitles(params: {
  accountId: string;
  itemId: string;
  mediaSourceId: string;
  subOrdinal: number;
  sinceVersion?: number | null;
}): Promise<EmbeddedSubtitleSnapshot> {
  if (isTauriEnv()) {
    return invoke<EmbeddedSubtitleSnapshot>("get_embedded_subtitles", {
      accountId: params.accountId,
      itemId: params.itemId,
      mediaSourceId: params.mediaSourceId,
      subOrdinal: params.subOrdinal,
      sinceVersion: params.sinceVersion ?? null,
    });
  }
  return {
    status: "unsupported",
    version: 0,
    tracksReady: true,
    format: null,
    content: null,
    cueCount: 0,
  };
}
