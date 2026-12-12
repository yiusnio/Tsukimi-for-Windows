import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { getRuntimeInfo, isTauriEnv, loadAppConfig } from "./bridge";

export type UpdatePhase =
  | "idle"
  | "checking"
  | "uptodate"
  | "available"
  | "downloading"
  | "ready"
  | "restarting"
  | "error"
  | "unsupported";

export interface UpdateState {
  phase: UpdatePhase;
  currentVersion: string;
  latestVersion: string | null;
  notes: string | null;
  publishedAt: string | null;
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  error: string | null;
  lastCheckedAt: number | null;
}

const initialState: UpdateState = {
  phase: "idle",
  currentVersion: "",
  latestVersion: null,
  notes: null,
  publishedAt: null,
  progress: 0,
  downloadedBytes: 0,
  totalBytes: 0,
  error: null,
  lastCheckedAt: null,
};

let state: UpdateState = { ...initialState };
let pendingUpdate: Update | null = null;
let checking = false;
const listeners = new Set<(s: UpdateState) => void>();

function emit(patch: Partial<UpdateState>) {
  state = { ...state, ...patch };
  listeners.forEach((fn) => {
    try {
      fn(state);
    } catch {
      /* ignore listener errors */
    }
  });
}

export function getUpdateState(): UpdateState {
  return state;
}

export function subscribeUpdateState(fn: (s: UpdateState) => void): () => void {
  listeners.add(fn);
  fn(state);
  return () => {
    listeners.delete(fn);
  };
}

/** 读取当前运行版本号（来自 Rust 侧的 CARGO_PKG_VERSION）。 */
export async function loadCurrentVersion(): Promise<string> {
  if (!isTauriEnv()) {
    emit({ phase: "unsupported", currentVersion: "web-preview" });
    return state.currentVersion;
  }
  try {
    const rt = await getRuntimeInfo();
    emit({ currentVersion: rt.version });
    return rt.version;
  } catch {
    return state.currentVersion;
  }
}

/**
 * 组装 check() 的请求选项：沿用应用内配置的 HTTP(S) 全局代理（用于 GitHub 访问受限的网络），
 * 未配置时交给系统代理（Windows WinINET 设置）。SOCKS 代理不适用于更新请求，忽略。
 */
async function buildCheckOptions(): Promise<{ proxy?: string; timeout: number }> {
  const options: { proxy?: string; timeout: number } = { timeout: 120_000 };
  try {
    const cfg = await loadAppConfig();
    const proxy = (cfg.ui.globalProxyUrl || "").trim();
    if (/^https?:\/\//i.test(proxy)) options.proxy = proxy;
  } catch {
    /* 配置读取失败时退回系统代理 */
  }
  return options;
}

/**
 * 检查更新。silent 为 true 时不改变「已是最新」的界面提示，只做静默探测。
 * 返回是否有可用更新。
 */
export async function checkForUpdate(silent = false): Promise<boolean> {
  if (!isTauriEnv()) {
    emit({ phase: "unsupported" });
    return false;
  }
  if (checking) return state.phase === "available";
  checking = true;
  if (!silent) emit({ phase: "checking", error: null });
  try {
    if (!state.currentVersion) await loadCurrentVersion();
    const found = await check(await buildCheckOptions());
    if (found) {
      pendingUpdate = found;
      emit({
        phase: "available",
        latestVersion: found.version,
        notes: found.body ?? null,
        publishedAt: found.date ?? null,
        progress: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        error: null,
        lastCheckedAt: Date.now(),
      });
      return true;
    }
    pendingUpdate = null;
    emit({
      phase: silent ? state.phase : "uptodate",
      latestVersion: null,
      notes: null,
      publishedAt: null,
      error: null,
      lastCheckedAt: Date.now(),
    });
    return false;
  } catch (error: unknown) {
    emit({
      phase: silent ? state.phase : "error",
      error: error instanceof Error ? error.message : String(error),
      lastCheckedAt: Date.now(),
    });
    return false;
  } finally {
    checking = false;
  }
}

/** 下载并安装当前检测到的更新包（Windows 下为 NSIS 静默安装）。 */
export async function downloadAndInstallUpdate(): Promise<void> {
  if (!pendingUpdate) return;
  emit({
    phase: "downloading",
    progress: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    error: null,
  });
  let total = 0;
  let received = 0;
  try {
    await pendingUpdate.downloadAndInstall((ev) => {
      if (ev.event === "Started") {
        total = ev.data.contentLength ?? 0;
        emit({ totalBytes: total });
      } else if (ev.event === "Progress") {
        received += ev.data.chunkLength;
        emit({
          downloadedBytes: received,
          progress: total > 0 ? Math.min(99, Math.round((received / total) * 100)) : 0,
        });
      } else if (ev.event === "Finished") {
        emit({ progress: 100 });
      }
    });
    emit({ phase: "ready", progress: 100 });
  } catch (error: unknown) {
    emit({ phase: "error", error: error instanceof Error ? error.message : String(error) });
  }
}

/** 安装完成后重启到新版本。 */
export async function restartToApplyUpdate(): Promise<void> {
  emit({ phase: "restarting" });
  try {
    await relaunch();
  } catch (error: unknown) {
    emit({ phase: "ready", error: error instanceof Error ? error.message : String(error) });
  }
}

export function updateChannelLabel(): string {
  return "GitHub Releases · yiusnio/Tsukimi-for-Windows";
}
