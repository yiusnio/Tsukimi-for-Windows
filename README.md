# Tsukimi for Windows

受 [tsukinaha/tsukimi](https://github.com/tsukinaha/tsukimi) 启发的 **Windows 原生桌面端 Jellyfin / Emby 客户端**，基于 **Tauri v2 (Rust) + React + TypeScript** 构建。

## 核心特性

- **多服务器与多账号管理**：同时兼容 **Jellyfin** 与 **Emby**（自动探测 `/emby`、`/jellyfin` 子路径，支持账号密码与 Jellyfin **Quick Connect** 快速授权），每个账号可独立设置 **HTTP / SOCKS5 代理** 与自签名证书信任。
- **Rust 本地流媒体与图片代理服务**：所有海报、直连视频（支持 `Range` 206 分段传输）及 `HLS (.m3u8)` 流自动经过本地回环代理转发，彻底解决桌面 WebView 跨域、自签名 HTTPS 与分账号代理问题。
- **双模式视频播放**：
  - **内置播放器**：原画 Direct Play + 自动/手动回退 HLS 转码、多音轨/字幕切换、倍速、剧集自动连播、快捷键支持。
  - **联动本地 MPV 播放器**：通过 Windows 命名管道 (`\\.\pipe\tsukimi-mpv-*`) 实时读取播放进度与暂停状态，在顶栏展示实时播放胶囊，并自动向 Emby/Jellyfin 同步观看进度。
- **60fps Canvas 弹幕引擎**：支持自动/手动匹配弹弹Play 兼容弹幕源（内置可选 AppId/AppSecret SHA256 签名）及导入本地 Bilibili `.xml` / `.json` 弹幕，支持时间轴偏移、透明度、字号、速度、区域与关键词过滤。
- **音乐媒体馆与常驻播放栏**：支持专辑、单曲列表、随机/单曲循环、播放队列及服务端 LRC 同步歌词高亮跳转。
- **服务端刮削与控制台**：支持管理员在线修改元数据、远程识别刮削（TMDB / Bangumi 等）、在线搜索更换或本地上传海报图片、触发全库扫描与计划任务。
- **内置离线演示媒体库**：无需配置服务器也可一键进入演示环境，体验全部浏览、视频弹幕、合成弦乐音频与刮削交互。
- **系统托盘驻留**：关闭主窗口时隐藏到系统托盘；左键单击或托盘菜单可恢复窗口，托盘菜单也提供显式退出。
- **应用内自动更新**：基于 `tauri-plugin-updater`，从 GitHub Releases 的 `latest.json` 清单检查更新，下载后自动校验 **minisign 签名**，确认无误即以 Passive 模式静默安装并在重启后进入新版本（设置 → 应用更新）；应用启动 3.5 秒后还会静默探测一次，仅提示不打扰。

## 开发与打包命令

```powershell
# 安装前端依赖
pnpm install

# 启动开发模式（热重载桌面窗口）
pnpm tauri dev

# 播放器与账号切换回归测试（模拟媒体事件，无需服务器）
pnpm test

# Rust 单元测试
cargo test --locked --manifest-path src-tauri/Cargo.toml

# 构建前端静态产物
pnpm build

# 编译生成 Windows 原生 .exe 与 .msi / NSIS 安装包（同时产出更新包与 .sig 签名）
$env:TAURI_SIGNING_PRIVATE_KEY = (Get-Content -Raw "$env:USERPROFILE\.tauri\tsukimi-updater.key").Trim()
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""
pnpm tauri build
```

> 发布更新：把 `bundle/nsis/*.exe`、`bundle/msi/*.msi` 及其 `.sig` 上传到 GitHub Release，并附带一份 `latest.json` 清单（`platforms` 中写 `windows-x86_64-nsis` / `windows-x86_64-msi` / `windows-x86_64`），端点会读取 `releases/latest/download/latest.json`。

## 播放器快捷键

- `Space`：播放 / 暂停
- `←` / `→`：快退 / 快进 5 秒
- `↑` / `↓` 或鼠标滚轮：增大 / 减小音量
- `M`：静音切换
- `F` 或双击画面：切换全屏
- `D`：快速开关弹幕
- `Esc`：退出全屏或返回详情页
