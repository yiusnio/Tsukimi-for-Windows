import React, { useEffect, useState } from "react";
import {
  CheckCircle2,
  Globe,
  KeyRound,
  Loader2,
  Plus,
  QrCode,
  Server,
  ShieldAlert,
  Sparkles,
  Trash2,
  UserCheck,
} from "lucide-react";
import { AppConfig, ServerAccount, ServerProbeResult } from "../types/media";
import {
  initiateQuickConnect,
  loginMediaAccount,
  pollQuickConnect,
  probeMediaServer,
  removeAccount,
  setActiveAccount,
  upsertAccount,
} from "../services/bridge";
import { createDemoAccount } from "../services/demoData";
import { SegmentedTabs, ToggleSwitch } from "./ui";

interface AccountManagerViewProps {
  config: AppConfig;
  onConfigChange: (cfg: AppConfig) => void;
  onEnterHome: () => void;
}

export const AccountManagerView: React.FC<AccountManagerViewProps> = ({
  config,
  onConfigChange,
  onEnterHome,
}) => {
  const [serverUrl, setServerUrl] = useState("http://127.0.0.1:8096");
  const [serverType, setServerType] = useState<"auto" | "jellyfin" | "emby">("auto");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [proxyUrl, setProxyUrl] = useState("");
  const [acceptInvalidCerts, setAcceptInvalidCerts] = useState(false);
  const [remark, setRemark] = useState("");

  const [authTab, setAuthTab] = useState<"password" | "quickconnect">("password");
  const [probeInfo, setProbeInfo] = useState<ServerProbeResult | null>(null);
  const [probing, setProbing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [accountActionError, setAccountActionError] = useState<string | null>(null);
  const [switchingAccountId, setSwitchingAccountId] = useState<string | null>(null);
  const [removingAccountId, setRemovingAccountId] = useState<string | null>(null);

  const [quickConnect, setQuickConnect] = useState<{
    code: string;
    secret: string;
    serverUrl: string;
    proxyUrl: string | null;
    acceptInvalidCerts: boolean;
    remark: string | null;
  } | null>(null);
  const [editingAcc, setEditingAcc] = useState<ServerAccount | null>(null);
  const activeAccountInfo =
    config.accounts.find((acc) => acc.id === config.activeAccountId) ?? null;

  useEffect(() => {
    if (!quickConnect) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const poll = async () => {
      try {
        const maybeCfg = await pollQuickConnect({
          serverUrl: quickConnect.serverUrl,
          secret: quickConnect.secret,
          proxyUrl: quickConnect.proxyUrl,
          acceptInvalidCerts: quickConnect.acceptInvalidCerts,
          remark: quickConnect.remark,
        });
        if (cancelled) return;
        if (maybeCfg) {
          setQuickConnect(null);
          setErrorMsg(null);
          onConfigChange(maybeCfg);
          onEnterHome();
          return;
        }
        setErrorMsg(null);
      } catch (error) {
        if (!cancelled) {
          setErrorMsg(
            `快速连接暂时不可用，仍在重试：${error instanceof Error ? error.message : String(error)}`
          );
        }
      }
      if (!cancelled) timer = setTimeout(() => void poll(), 2500);
    };

    timer = setTimeout(() => void poll(), 2500);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [quickConnect]);

  const handleProbe = async () => {
    setErrorMsg(null);
    setProbing(true);
    try {
      const res = await probeMediaServer(
        serverUrl,
        proxyUrl.trim() || null,
        acceptInvalidCerts
      );
      setProbeInfo(res);
      setServerUrl(res.resolvedUrl);
    } catch (error: unknown) {
      setProbeInfo(null);
      setErrorMsg(error instanceof Error ? error.message : String(error));
    } finally {
      setProbing(false);
    }
  };

  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!serverUrl.trim() || !username.trim()) {
      setErrorMsg("请填写服务器地址与用户名");
      return;
    }
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const nextCfg = await loginMediaAccount({
        serverUrl: serverUrl.trim(),
        serverType: serverType === "auto" ? undefined : serverType,
        username: username.trim(),
        password,
        proxyUrl: proxyUrl.trim() || null,
        acceptInvalidCerts,
        remark: remark.trim() || null,
      });
      onConfigChange(nextCfg);
      onEnterHome();
    } catch (error: unknown) {
      setErrorMsg(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  };

  const handleStartQuickConnect = async () => {
    const normalizedServerUrl = serverUrl.trim();
    if (!normalizedServerUrl) {
      setErrorMsg("请先填写服务器地址");
      return;
    }
    // 演示账号是内置离线环境，发请求只会得到一条看不懂的网络错误，直接说清楚
    const currentAccount = activeAccountInfo;
    if (
      currentAccount?.serverType === "demo" &&
      normalizedServerUrl.replace(/\/+$/, "") === currentAccount.serverUrl.replace(/\/+$/, "")
    ) {
      setErrorMsg(
        "内置演示媒体库是离线数据，不支持 Quick Connect 登录；请填写真实 Jellyfin / Emby 服务器地址"
      );
      return;
    }
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const normalizedProxyUrl = proxyUrl.trim() || null;
      const normalizedRemark = remark.trim() || null;
      const res = await initiateQuickConnect(
        normalizedServerUrl,
        normalizedProxyUrl,
        acceptInvalidCerts
      );
      setQuickConnect({
        code: res.code,
        secret: res.secret,
        serverUrl: normalizedServerUrl,
        proxyUrl: normalizedProxyUrl,
        acceptInvalidCerts,
        remark: normalizedRemark,
      });
    } catch (error: unknown) {
      setErrorMsg(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  };

  const handleEnterDemo = async () => {
    const demo = createDemoAccount();
    const nextCfg = await upsertAccount(demo);
    const activeCfg = await setActiveAccount(demo.id);
    onConfigChange(activeCfg || nextCfg);
    onEnterHome();
  };

  return (
    <div className="max-w-5xl mx-auto py-8 px-6 space-y-7 pb-24 animate-fade-in">
      {/* Header Banner */}
      <div className="rounded-3xl bg-app-elevated border border-line-subtle p-6 shadow-card flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-extrabold text-ink tracking-tight">
            服务器与多账号中心
          </h1>
          <p className="text-xs sm:text-sm text-ink-secondary">
            原生兼容 Jellyfin 与 Emby，支持分账号独立 HTTP / SOCKS5 代理与内网自签名证书
          </p>
        </div>

        <button
          onClick={handleEnterDemo}
          className="flex items-center gap-2 px-5 py-2.5 rounded-full bg-accent/15 hover:bg-accent/25 border border-accent/30 text-accent text-xs sm:text-sm font-bold transition active:scale-95"
        >
          <Sparkles className="w-4 h-4" />
          一键体验内置演示媒体库
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Saved Accounts Column */}
        <div className="lg:col-span-5 space-y-3.5">
          <h2 className="text-sm font-bold text-ink flex items-center gap-2 px-1">
            <Server className="w-4 h-4 text-accent" />
            已保存账号 ({config.accounts.length})
          </h2>

          {accountActionError && (
            <div role="alert" className="rounded-xl bg-rose-500/12 border border-rose-500/25 px-3.5 py-2.5 text-xs text-rose-600 dark:text-rose-300 font-medium">
              {accountActionError}
            </div>
          )}

          {config.accounts.length === 0 ? (
            <div className="rounded-3xl bg-app-elevated border border-line-subtle shadow-card p-8 text-center space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-accent/12 text-accent flex items-center justify-center mx-auto">
                <Server className="w-6 h-6" />
              </div>
              <div className="text-sm text-ink font-bold">尚未添加任何媒体服务器</div>
              <p className="text-xs text-ink-secondary leading-relaxed">
                在右侧填写你的 Jellyfin 或 Emby 地址即可连接，或点击右上角进入演示媒体库立即体验全部界面与功能。
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {config.accounts.map((acc) => {
                const isActive = config.activeAccountId === acc.id;
                return (
                  <div
                    key={acc.id}
                    className={`rounded-2xl p-4 border transition-all ${
                      isActive
                        ? "bg-accent/10 border-accent/45 shadow-card"
                        : "bg-app-elevated border-line-subtle hover:border-line-strong shadow-soft"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        aria-current={isActive ? "page" : undefined}
                        disabled={isActive || switchingAccountId !== null || removingAccountId !== null}
                        className="flex-1 min-w-0 text-left disabled:cursor-default"
                        onClick={async () => {
                          if (isActive) return;
                          setSwitchingAccountId(acc.id);
                          setAccountActionError(null);
                          try {
                            const next = await setActiveAccount(acc.id);
                            onConfigChange(next);
                            onEnterHome();
                          } catch (error) {
                            setAccountActionError(
                              error instanceof Error ? error.message : String(error)
                            );
                          } finally {
                            setSwitchingAccountId(null);
                          }
                        }}
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-sm text-ink truncate">{acc.name}</span>
                          <span
                            className={`text-[10px] px-2 py-0.5 rounded-full uppercase font-bold ${
                              acc.serverType === "emby"
                                ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                                : acc.serverType === "demo"
                                  ? "bg-amber-500/15 text-amber-600 dark:text-amber-300"
                                  : "bg-sky-500/15 text-sky-600 dark:text-sky-300"
                            }`}
                          >
                            {acc.serverType}
                          </span>
                          {switchingAccountId === acc.id ? (
                            <span className="flex items-center gap-1 text-[11px] text-accent font-semibold">
                              <Loader2 className="w-3.5 h-3.5 animate-spin" /> 正在切换
                            </span>
                          ) : isActive ? (
                            <span className="flex items-center gap-1 text-[11px] text-accent font-semibold">
                              <CheckCircle2 className="w-3.5 h-3.5" /> 当前连接
                            </span>
                          ) : null}
                        </div>
                        <div className="text-xs text-ink-secondary mt-1 truncate">
                          {acc.username} · {acc.serverUrl}
                        </div>
                        {acc.proxyUrl && (
                          <div className="inline-flex items-center gap-1 mt-2 px-2 py-0.5 rounded-full bg-app-subtle text-[11px] text-accent font-medium">
                            <Globe className="w-3 h-3" /> {acc.proxyUrl}
                          </div>
                        )}
                        {acc.remark && (
                          <div className="text-[11px] text-ink-muted mt-1">{acc.remark}</div>
                        )}
                      </button>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => setEditingAcc({ ...acc })}
                          className="px-2.5 py-1 rounded-lg text-xs font-medium text-ink-secondary hover:text-ink hover:bg-app-hover transition"
                        >
                          代理
                        </button>
                        <button
                          type="button"
                          disabled={removingAccountId !== null || switchingAccountId !== null}
                          onClick={async () => {
                            if (!window.confirm(`确定移除账号“${acc.name}”吗？`)) return;
                            setRemovingAccountId(acc.id);
                            setAccountActionError(null);
                            try {
                              const next = await removeAccount(acc.id);
                              onConfigChange(next);
                            } catch (error) {
                              setAccountActionError(
                                error instanceof Error ? error.message : String(error)
                              );
                            } finally {
                              setRemovingAccountId(null);
                            }
                          }}
                          className="p-1.5 rounded-lg text-ink-muted hover:text-rose-500 hover:bg-rose-500/10 transition disabled:opacity-40"
                          title="移除账号"
                          aria-label={`移除账号 ${acc.name}`}
                        >
                          {removingAccountId === acc.id ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <Trash2 className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {editingAcc && (
            <div className="rounded-2xl bg-app-elevated border border-accent/40 p-4 space-y-3.5 shadow-card">
              <div className="text-xs font-bold text-accent">
                编辑账号网络设置 · {editingAcc.name}
              </div>
              <div>
                <label
                  htmlFor="account-edit-proxy"
                  className="text-xs text-ink-secondary block mb-1"
                >
                  账号独立代理 (支持 http:// 或 socks5://，留空则直连或跟随全局)
                </label>
                <input
                  id="account-edit-proxy"
                  value={editingAcc.proxyUrl || ""}
                  onChange={(e) => setEditingAcc({ ...editingAcc, proxyUrl: e.target.value })}
                  placeholder="http://127.0.0.1:7890 或 socks5://127.0.0.1:1080"
                  className="w-full h-9 px-3 rounded-xl bg-app-subtle border border-line-subtle text-xs text-ink outline-none focus:border-accent"
                />
              </div>
              <ToggleSwitch
                checked={editingAcc.acceptInvalidCerts}
                onChange={(v) => setEditingAcc({ ...editingAcc, acceptInvalidCerts: v })}
                label="信任自签名 HTTPS 证书"
              />
              <div className="flex justify-end gap-2">
                <button
                  onClick={() => setEditingAcc(null)}
                  className="px-3 py-1.5 rounded-xl text-xs text-ink-secondary hover:bg-app-hover"
                >
                  取消
                </button>
                <button
                  onClick={async () => {
                    const next = await upsertAccount({
                      ...editingAcc,
                      proxyUrl: editingAcc.proxyUrl?.trim() || null,
                    });
                    onConfigChange(next);
                    setEditingAcc(null);
                  }}
                  className="px-4 py-1.5 rounded-xl text-xs bg-accent text-white font-semibold"
                >
                  保存修改
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Add New Server Column */}
        <div className="lg:col-span-7 rounded-3xl bg-app-elevated border border-line-subtle shadow-card p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-bold text-ink flex items-center gap-2">
              <Plus className="w-4 h-4 text-accent" />
              连接新媒体服务器
            </h2>
            <SegmentedTabs
              size="xs"
              value={authTab}
              onChange={(tab) => {
                setAuthTab(tab);
                if (tab !== "quickconnect") {
                  setQuickConnect(null);
                  setErrorMsg(null);
                }
              }}
              options={[
                {
                  value: "password",
                  label: (
                    <>
                      <KeyRound className="w-3.5 h-3.5" /> 账号密码
                    </>
                  ),
                },
                {
                  value: "quickconnect",
                  label: (
                    <>
                      <QrCode className="w-3.5 h-3.5" /> 快速连接
                    </>
                  ),
                },
              ]}
            />
          </div>

          {/* Server URL & Probe */}
          <div className="space-y-3.5">
            <div>
              <label
                htmlFor="account-server-url"
                className="block text-xs font-semibold text-ink-secondary mb-1.5"
              >
                服务器地址 (自动兼容根路径、/emby 与 /jellyfin)
              </label>
              <div className="flex gap-2">
                <input
                  id="account-server-url"
                  type="text"
                  value={serverUrl}
                  onChange={(e) => setServerUrl(e.target.value)}
                  placeholder="https://media.example.com:8920 或 http://192.168.1.10:8096"
                  className="flex-1 h-10 px-3.5 rounded-xl bg-app-subtle border border-line-subtle focus:border-accent focus:bg-app-elevated text-sm text-ink outline-none transition"
                />
                <button
                  type="button"
                  onClick={handleProbe}
                  disabled={probing || !serverUrl.trim()}
                  className="px-4 h-10 rounded-xl bg-app-subtle hover:bg-app-hover border border-line-subtle text-xs font-semibold text-ink flex items-center gap-1.5 shrink-0 disabled:opacity-40 transition"
                >
                  {probing && <Loader2 className="w-3.5 h-3.5 animate-spin text-accent" />}
                  探测连接
                </button>
              </div>
            </div>

            {probeInfo && (
              <div className="rounded-xl bg-emerald-500/12 border border-emerald-500/25 px-3.5 py-2.5 text-xs text-emerald-700 dark:text-emerald-300 flex items-center justify-between">
                <div>
                  已识别：<strong>{probeInfo.serverName}</strong> (
                  {probeInfo.serverType.toUpperCase()} v{probeInfo.version})
                </div>
                {probeInfo.quickConnectEnabled && (
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 font-semibold">
                    Quick Connect 可用
                  </span>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="account-server-type"
                  className="block text-xs font-medium text-ink-secondary mb-1"
                >
                  协议类型
                </label>
                <select
                  id="account-server-type"
                  value={serverType}
                  onChange={(e) => setServerType(e.target.value as "auto" | "jellyfin" | "emby")}
                  className="w-full h-9 px-3 rounded-xl bg-app-subtle border border-line-subtle text-xs font-medium text-ink outline-none focus:border-accent"
                >
                  <option value="auto">自动检测 (Jellyfin / Emby)</option>
                  <option value="jellyfin">Jellyfin</option>
                  <option value="emby">Emby</option>
                </select>
              </div>
              <div>
                <label
                  htmlFor="account-proxy-url"
                  className="block text-xs font-medium text-ink-secondary mb-1"
                >
                  账号独立代理 (可选 HTTP / SOCKS5)
                </label>
                <input
                  id="account-proxy-url"
                  type="text"
                  value={proxyUrl}
                  onChange={(e) => setProxyUrl(e.target.value)}
                  placeholder="http://127.0.0.1:7890 或 socks5://..."
                  className="w-full h-9 px-3 rounded-xl bg-app-subtle border border-line-subtle text-xs text-ink outline-none focus:border-accent"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center pt-1">
              <ToggleSwitch
                checked={acceptInvalidCerts}
                onChange={setAcceptInvalidCerts}
                label={
                  <>
                    <ShieldAlert className="w-3.5 h-3.5 text-amber-500" />
                    允许自签名 HTTPS 证书
                  </>
                }
              />

              <input
                type="text"
                value={remark}
                onChange={(e) => setRemark(e.target.value)}
                placeholder="备注（如：家庭 NAS / 公网服）"
                aria-label="服务器备注"
                className="h-9 px-3 rounded-xl bg-app-subtle border border-line-subtle text-xs text-ink outline-none focus:border-accent"
              />
            </div>
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl bg-rose-500/12 border border-rose-500/25 px-3.5 py-2.5 text-xs text-rose-600 dark:text-rose-300 font-medium"
            >
              {errorMsg}
            </div>
          )}

          {authTab === "password" ? (
            <form
              onSubmit={handlePasswordLogin}
              className="space-y-4 pt-3 border-t border-line-subtle"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="account-username"
                    className="block text-xs font-semibold text-ink-secondary mb-1"
                  >
                    用户名
                  </label>
                  <input
                    id="account-username"
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="输入用户名"
                    className="w-full h-10 px-3.5 rounded-xl bg-app-subtle border border-line-subtle focus:border-accent focus:bg-app-elevated text-sm text-ink outline-none transition"
                  />
                </div>
                <div>
                  <label
                    htmlFor="account-password"
                    className="block text-xs font-semibold text-ink-secondary mb-1"
                  >
                    密码（无密码可留空）
                  </label>
                  <input
                    id="account-password"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full h-10 px-3.5 rounded-xl bg-app-subtle border border-line-subtle focus:border-accent focus:bg-app-elevated text-sm text-ink outline-none transition"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-10.5 py-2.5 rounded-xl bg-accent hover:opacity-95 active:scale-[0.99] text-white font-semibold text-sm flex items-center justify-center gap-2 shadow-glow disabled:opacity-50 transition"
              >
                {submitting ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <UserCheck className="w-4 h-4" />
                )}
                登录并保存服务器账号
              </button>
            </form>
          ) : (
            <div className="space-y-4 pt-3 border-t border-line-subtle text-center">
              {quickConnect ? (
                <div className="py-4 space-y-3">
                  <div className="text-xs text-ink-secondary">
                    请在已登录的 Jellyfin 客户端或网页端「快速连接」中输入以下授权码：
                  </div>
                  <div className="text-3xl font-mono font-bold tracking-[0.35em] text-accent bg-app-subtle inline-block px-6 py-3 rounded-2xl border border-accent/30">
                    {quickConnect.code}
                  </div>
                  <div className="flex items-center justify-center gap-2 text-xs text-accent font-medium">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    正在等待服务端授权确认...
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setQuickConnect(null);
                      setErrorMsg(null);
                    }}
                    className="px-3 py-1.5 rounded-full text-xs text-ink-secondary hover:text-ink hover:bg-app-hover transition"
                  >
                    取消快速连接
                  </button>
                </div>
              ) : (
                <div className="py-3 space-y-3">
                  <p className="text-xs text-ink-secondary">
                    Jellyfin Quick Connect 支持免输密码快速登录（需服务端启用快速连接）
                  </p>
                  {activeAccountInfo?.serverType === "demo" && (
                    <p className="text-xs text-amber-600 dark:text-amber-400 max-w-md mx-auto leading-relaxed">
                      当前连接的是内置演示媒体库（离线数据），快速连接只对真实 Jellyfin / Emby
                      服务器可用；请先把上方服务器地址改成你的服务器再获取授权码。
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={handleStartQuickConnect}
                    disabled={submitting}
                    className="px-6 h-10 rounded-full bg-accent hover:opacity-95 text-white text-sm font-semibold inline-flex items-center gap-2 shadow-glow transition"
                  >
                    {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                    获取 Quick Connect 授权码
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
