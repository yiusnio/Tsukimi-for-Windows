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

  const [qcCode, setQcCode] = useState<string | null>(null);
  const [qcSecret, setQcSecret] = useState<string | null>(null);

  // Editing proxy/remark on an existing account
  const [editingAcc, setEditingAcc] = useState<ServerAccount | null>(null);

  useEffect(() => {
    if (!qcSecret) return;
    let cancelled = false;
    const timer = setInterval(async () => {
      try {
        const maybeCfg = await pollQuickConnect({
          serverUrl,
          secret: qcSecret,
          proxyUrl: proxyUrl.trim() || null,
          acceptInvalidCerts,
          remark: remark.trim() || null,
        });
        if (!cancelled && maybeCfg) {
          setQcSecret(null);
          setQcCode(null);
          onConfigChange(maybeCfg);
          onEnterHome();
        }
      } catch {
        // continue polling
      }
    }, 2500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [qcSecret, serverUrl, proxyUrl, acceptInvalidCerts, remark]);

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
    } catch (e: any) {
      setProbeInfo(null);
      setErrorMsg(String(e?.message || e));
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
    } catch (err: any) {
      setErrorMsg(String(err?.message || err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleStartQuickConnect = async () => {
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const res = await initiateQuickConnect(
        serverUrl.trim(),
        proxyUrl.trim() || null,
        acceptInvalidCerts
      );
      setQcCode(res.code);
      setQcSecret(res.secret);
    } catch (err: any) {
      setErrorMsg(String(err?.message || err));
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
    <div className="max-w-5xl mx-auto py-8 px-6 space-y-8 animate-fade-in">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-100">服务器与多账号管理</h1>
          <p className="text-sm text-slate-400 mt-1">
            同时支持 Jellyfin 与 Emby 服务端，可为每个账号单独配置 HTTP / SOCKS5 代理与自签名证书信任
          </p>
        </div>

        <button
          onClick={handleEnterDemo}
          className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-amber-500/20 to-indigo-500/20 hover:from-amber-500/30 hover:to-indigo-500/30 border border-amber-400/30 text-amber-200 text-sm font-medium transition shadow-sm"
        >
          <Sparkles className="w-4 h-4 text-amber-300" />
          一键体验内置演示媒体库
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Saved Accounts Column */}
        <div className="lg:col-span-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-300 flex items-center gap-2">
            <Server className="w-4 h-4 text-indigo-400" />
            已保存的媒体库账号 ({config.accounts.length})
          </h2>

          {config.accounts.length === 0 ? (
            <div className="rounded-2xl bg-[#161925] border border-white/[0.06] p-6 text-center space-y-3">
              <Server className="w-10 h-10 text-slate-600 mx-auto" />
              <div className="text-sm text-slate-300 font-medium">尚未添加任何服务器</div>
              <p className="text-xs text-slate-500 leading-relaxed">
                在右侧输入你的 Jellyfin 或 Emby 地址即可连接，或点击右上角进入演示媒体库立即体验全部界面与功能。
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {config.accounts.map((acc) => {
                const isActive = config.activeAccountId === acc.id;
                return (
                  <div
                    key={acc.id}
                    className={`rounded-2xl p-4 border transition ${
                      isActive
                        ? "bg-indigo-500/10 border-indigo-400/40 shadow-md"
                        : "bg-[#161925] border-white/[0.06] hover:border-white/[0.15]"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div
                        className="cursor-pointer flex-1 min-w-0"
                        onClick={async () => {
                          const next = await setActiveAccount(acc.id);
                          onConfigChange(next);
                          onEnterHome();
                        }}
                      >
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-slate-100 truncate">{acc.name}</span>
                          <span
                            className={`text-[10px] px-1.5 py-0.5 rounded uppercase font-bold ${
                              acc.serverType === "emby"
                                ? "bg-emerald-500/20 text-emerald-300"
                                : acc.serverType === "demo"
                                  ? "bg-amber-500/20 text-amber-300"
                                  : "bg-sky-500/20 text-sky-300"
                            }`}
                          >
                            {acc.serverType}
                          </span>
                          {isActive && (
                            <span className="flex items-center gap-1 text-[11px] text-indigo-300 font-medium">
                              <CheckCircle2 className="w-3.5 h-3.5" /> 当前使用
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-400 mt-1 truncate">
                          用户：{acc.username} · {acc.serverUrl}
                        </div>
                        {acc.proxyUrl && (
                          <div className="inline-flex items-center gap-1 mt-1.5 px-2 py-0.5 rounded bg-white/[0.05] text-[11px] text-indigo-300">
                            <Globe className="w-3 h-3" /> 独立代理：{acc.proxyUrl}
                          </div>
                        )}
                        {acc.remark && (
                          <div className="text-[11px] text-slate-500 mt-1">{acc.remark}</div>
                        )}
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          onClick={() => setEditingAcc({ ...acc })}
                          className="px-2 py-1 rounded-lg text-xs text-slate-400 hover:text-slate-100 hover:bg-white/[0.07]"
                        >
                          编辑代理
                        </button>
                        <button
                          onClick={async () => {
                            const next = await removeAccount(acc.id);
                            onConfigChange(next);
                          }}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-500/10"
                          title="移除账号"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {editingAcc && (
            <div className="rounded-2xl bg-[#1a1f2e] border border-indigo-400/30 p-4 space-y-3">
              <div className="text-xs font-semibold text-indigo-300">
                编辑账号网络配置：{editingAcc.name} ({editingAcc.username})
              </div>
              <div>
                <label className="text-xs text-slate-400 block mb-1">
                  账号独立代理 (支持 http:// 或 socks5://，留空则直连或跟随全局)
                </label>
                <input
                  value={editingAcc.proxyUrl || ""}
                  onChange={(e) => setEditingAcc({ ...editingAcc, proxyUrl: e.target.value })}
                  placeholder="例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080"
                  className="w-full h-9 px-3 rounded-lg bg-black/30 border border-white/10 text-xs text-slate-100 outline-none focus:border-indigo-400"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editingAcc.acceptInvalidCerts}
                  onChange={(e) =>
                    setEditingAcc({ ...editingAcc, acceptInvalidCerts: e.target.checked })
                  }
                />
                信任自签名 HTTPS 证书（NAS 局域网常用）
              </label>
              <div className="flex justify-end gap-2">
                <button
                  onClick={() => setEditingAcc(null)}
                  className="px-3 py-1.5 rounded-lg text-xs text-slate-400 hover:bg-white/5"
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
                  className="px-3 py-1.5 rounded-lg text-xs bg-indigo-500 hover:bg-indigo-400 text-white font-medium"
                >
                  保存修改
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Add New Server Column */}
        <div className="lg:col-span-7 rounded-2xl bg-[#161925] border border-white/[0.06] p-6 space-y-5">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
              <Plus className="w-4 h-4 text-indigo-400" />
              添加新的 Jellyfin / Emby 服务器
            </h2>
            <div className="flex rounded-lg bg-black/30 p-0.5 border border-white/[0.06] text-xs">
              <button
                type="button"
                onClick={() => setAuthTab("password")}
                className={`px-3 py-1 rounded-md transition flex items-center gap-1.5 ${
                  authTab === "password"
                    ? "bg-indigo-500 text-white font-medium"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <KeyRound className="w-3.5 h-3.5" /> 账号密码
              </button>
              <button
                type="button"
                onClick={() => setAuthTab("quickconnect")}
                className={`px-3 py-1 rounded-md transition flex items-center gap-1.5 ${
                  authTab === "quickconnect"
                    ? "bg-indigo-500 text-white font-medium"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <QrCode className="w-3.5 h-3.5" /> Quick Connect
              </button>
            </div>
          </div>

          {/* Server URL & Probe */}
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                服务器地址 (支持自动识别 /emby 或 /jellyfin 子路径)
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={serverUrl}
                  onChange={(e) => setServerUrl(e.target.value)}
                  placeholder="https://media.example.com:8920 或 http://192.168.1.10:8096"
                  className="flex-1 h-10 px-3.5 rounded-xl bg-black/25 border border-white/10 focus:border-indigo-400 text-sm text-slate-100 outline-none"
                />
                <button
                  type="button"
                  onClick={handleProbe}
                  disabled={probing || !serverUrl.trim()}
                  className="px-4 h-10 rounded-xl bg-white/[0.07] hover:bg-white/[0.12] border border-white/10 text-xs font-medium text-slate-200 flex items-center gap-1.5 shrink-0 disabled:opacity-40 transition"
                >
                  {probing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  探测连接
                </button>
              </div>
            </div>

            {probeInfo && (
              <div className="rounded-xl bg-emerald-500/10 border border-emerald-400/25 px-3.5 py-2.5 text-xs text-emerald-200 flex items-center justify-between">
                <div>
                  已识别服务器：<strong>{probeInfo.serverName}</strong> ({probeInfo.serverType.toUpperCase()}{" "}
                  v{probeInfo.version})
                </div>
                {probeInfo.quickConnectEnabled && (
                  <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-medium">
                    支持 Quick Connect
                  </span>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-slate-400 mb-1">服务器类型</label>
                <select
                  value={serverType}
                  onChange={(e) => setServerType(e.target.value as any)}
                  className="w-full h-9 px-3 rounded-xl bg-[#10131c] border border-white/10 text-xs text-slate-200 outline-none"
                >
                  <option value="auto">自动检测 (Jellyfin / Emby)</option>
                  <option value="jellyfin">Jellyfin</option>
                  <option value="emby">Emby</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  账号独立代理 (可选 HTTP / SOCKS5)
                </label>
                <input
                  type="text"
                  value={proxyUrl}
                  onChange={(e) => setProxyUrl(e.target.value)}
                  placeholder="http://127.0.0.1:7890 或 socks5://..."
                  className="w-full h-9 px-3 rounded-xl bg-black/25 border border-white/10 text-xs text-slate-100 outline-none focus:border-indigo-400"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={acceptInvalidCerts}
                  onChange={(e) => setAcceptInvalidCerts(e.target.checked)}
                />
                <ShieldAlert className="w-3.5 h-3.5 text-amber-400" />
                允许自签名/内网 HTTPS 证书
              </label>

              <input
                type="text"
                value={remark}
                onChange={(e) => setRemark(e.target.value)}
                placeholder="备注（如：家庭 NAS / 公网服）"
                className="h-8 px-3 rounded-lg bg-black/25 border border-white/10 text-xs text-slate-200 outline-none w-52"
              />
            </div>
          </div>

          {errorMsg && (
            <div className="rounded-xl bg-rose-500/10 border border-rose-400/30 px-3.5 py-2.5 text-xs text-rose-200">
              {errorMsg}
            </div>
          )}

          {authTab === "password" ? (
            <form onSubmit={handlePasswordLogin} className="space-y-4 pt-2 border-t border-white/[0.06]">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">用户名</label>
                  <input
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="输入用户名"
                    className="w-full h-10 px-3.5 rounded-xl bg-black/25 border border-white/10 focus:border-indigo-400 text-sm text-slate-100 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    密码（无密码可留空）
                  </label>
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full h-10 px-3.5 rounded-xl bg-black/25 border border-white/10 focus:border-indigo-400 text-sm text-slate-100 outline-none"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-10 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white font-medium text-sm flex items-center justify-center gap-2 shadow-lg shadow-indigo-950/50 disabled:opacity-50 transition"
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
            <div className="space-y-4 pt-2 border-t border-white/[0.06] text-center">
              {qcCode ? (
                <div className="py-4 space-y-3">
                  <div className="text-xs text-slate-400">
                    请在已登录的 Jellyfin 客户端或网页端「快速连接」中输入以下授权码：
                  </div>
                  <div className="text-3xl font-mono font-bold tracking-[0.35em] text-amber-300 bg-black/30 inline-block px-6 py-3 rounded-2xl border border-amber-400/30">
                    {qcCode}
                  </div>
                  <div className="flex items-center justify-center gap-2 text-xs text-indigo-300">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    正在等待服务端授权确认...
                  </div>
                </div>
              ) : (
                <div className="py-3 space-y-3">
                  <p className="text-xs text-slate-400">
                    Jellyfin Quick Connect 支持免输密码快速登录（需服务端启用快速连接）
                  </p>
                  <button
                    type="button"
                    onClick={handleStartQuickConnect}
                    disabled={submitting}
                    className="px-6 h-10 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white text-sm font-medium inline-flex items-center gap-2 transition"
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
