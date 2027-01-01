use crate::client::execute_api_request;
use crate::models::{MpvControlAction, PlayerAvailability, PlayerConfig, ServerAccount};
use crate::proxy_server::is_local_proxy_url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::ClientOptions;
use tokio::process::Command;
use tokio::time::{sleep, Duration, Instant};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalPlayRequest {
    pub item_id: String,
    pub title: String,
    pub stream_url: String,
    pub media_source_id: Option<String>,
    pub play_session_id: Option<String>,
    pub start_seconds: f64,
    pub mpv_audio_id: Option<u32>,
    #[serde(default)]
    pub mpv_subtitle_id: Option<u32>,
    #[serde(default)]
    pub disable_subtitles: bool,
    pub subtitle_urls: Vec<String>,
    pub use_external_player: bool, // false = MPV, true = external player (PotPlayer/VLC)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MpvProgressEvent {
    pub item_id: String,
    pub title: String,
    pub position_sec: f64,
    pub duration_sec: f64,
    pub paused: bool,
    pub active: bool,
    /// 非致命但用户可见的异常（如命名管道连接失败），前端据此提示而不是假装在播
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub struct ActiveMpvSession {
    pub pipe_name: String,
    pub item_id: String,
}

pub fn detect_players_impl(
    player_cfg: &PlayerConfig,
    app_data_dir: Option<&Path>,
) -> PlayerAvailability {
    let (mpv_resolved, mpv_configured_invalid, managed_mpv_path) =
        resolve_mpv_binary_detailed(&player_cfg.mpv_path, app_data_dir);
    let ext_resolved = resolve_external_binary(&player_cfg.external_player_path);

    PlayerAvailability {
        mpv_found: mpv_resolved.is_some(),
        mpv_resolved_path: mpv_resolved,
        mpv_configured_invalid,
        managed_mpv_path,
        external_found: ext_resolved.is_some(),
        external_resolved_path: ext_resolved,
    }
}

fn prefer_gui_mpv_sibling(path: &Path) -> PathBuf {
    if path
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.eq_ignore_ascii_case("mpv.com"))
    {
        if let Some(parent) = path.parent() {
            let gui = parent.join("mpv.exe");
            if gui.is_file() {
                return gui;
            }
        }
    }
    path.to_path_buf()
}

pub(crate) fn resolve_mpv_binary_for_launch(
    configured: &str,
    app_data_dir: Option<&Path>,
) -> Option<String> {
    resolve_mpv_binary_detailed(configured, app_data_dir).0
}

fn resolve_mpv_binary_detailed(
    configured: &str,
    app_data_dir: Option<&Path>,
) -> (Option<String>, bool, Option<String>) {
    let managed_mpv = app_data_dir
        .map(|dir| dir.join("mpv").join("mpv.exe"))
        .filter(|p| p.is_file())
        .map(|p| p.to_string_lossy().to_string());

    let trimmed = configured
        .trim()
        .trim_matches('"')
        .trim_matches('\'')
        .trim();
    let mut configured_invalid = false;

    if !trimmed.is_empty() {
        let candidate_path = Path::new(trimmed);
        if candidate_path.is_file() {
            let preferred = prefer_gui_mpv_sibling(candidate_path);
            return (
                Some(preferred.to_string_lossy().to_string()),
                false,
                managed_mpv,
            );
        }
        if candidate_path.is_dir() {
            for bin in ["mpv.exe", "mpvnet.exe"] {
                let inside = candidate_path.join(bin);
                if inside.is_file() {
                    return (
                        Some(inside.to_string_lossy().to_string()),
                        false,
                        managed_mpv,
                    );
                }
            }
        }
        configured_invalid = true;
    }

    if let Some(ref managed) = managed_mpv {
        return (Some(managed.clone()), configured_invalid, managed_mpv);
    }

    if let Some(found) = find_in_path("mpv.exe") {
        return (Some(found), configured_invalid, managed_mpv);
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(home) = std::env::var("USERPROFILE") {
        candidates.push(PathBuf::from(&home).join("scoop\\apps\\mpv\\current\\mpv.exe"));
        candidates.push(PathBuf::from(&home).join("scoop\\shims\\mpv.exe"));
        candidates
            .push(PathBuf::from(&home).join("AppData\\Local\\Microsoft\\WinGet\\Links\\mpv.exe"));
        candidates.push(PathBuf::from(&home).join("AppData\\Local\\Programs\\mpv\\mpv.exe"));
        candidates
            .push(PathBuf::from(&home).join("AppData\\Local\\Programs\\MPV Player\\mpv.exe"));
    }
    candidates.push(PathBuf::from("C:\\Program Files\\mpv\\mpv.exe"));
    candidates.push(PathBuf::from("C:\\Program Files\\MPV Player\\mpv.exe"));
    candidates.push(PathBuf::from("C:\\Program Files (x86)\\mpv\\mpv.exe"));
    candidates.push(PathBuf::from("C:\\Program Files (x86)\\MPV Player\\mpv.exe"));
    candidates.push(PathBuf::from("C:\\ProgramData\\chocolatey\\bin\\mpv.exe"));

    for c in candidates {
        if c.is_file() {
            return (
                Some(c.to_string_lossy().to_string()),
                configured_invalid,
                managed_mpv,
            );
        }
    }
    (None, configured_invalid, managed_mpv)
}

fn resolve_external_binary(configured: &str) -> Option<String> {
    let trimmed = configured
        .trim()
        .trim_matches('"')
        .trim_matches('\'')
        .trim();
    if !trimmed.is_empty() && Path::new(trimmed).is_file() {
        return Some(trimmed.to_string());
    }

    let candidates = [
        "C:\\Program Files\\DAUM\\PotPlayer\\PotPlayerMini64.exe",
        "C:\\Program Files (x86)\\DAUM\\PotPlayer\\PotPlayerMini.exe",
        "C:\\Program Files\\VideoLAN\\VLC\\vlc.exe",
    ];
    for c in candidates {
        if Path::new(c).exists() {
            return Some(c.to_string());
        }
    }
    None
}

fn find_in_path(bin_name: &str) -> Option<String> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let full = dir.join(bin_name);
        if full.is_file() {
            return Some(full.to_string_lossy().to_string());
        }
    }
    None
}

pub(crate) fn strip_auth_query_from_url(stream_url: &str) -> String {
    let mut url = match reqwest::Url::parse(stream_url) {
        Ok(url) if url.scheme() == "http" || url.scheme() == "https" => url,
        _ => return stream_url.to_string(),
    };
    let retained: Vec<(String, String)> = url
        .query_pairs()
        .filter(|(key, _)| {
            !matches!(
                key.to_ascii_lowercase().as_str(),
                "api_key"
                    | "apikey"
                    | "token"
                    | "x-emby-token"
                    | "x-mediabrowser-token"
                    | "access_token"
                    | "authorization"
            )
        })
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect();
    url.query_pairs_mut().clear().extend_pairs(retained);
    url.to_string()
}

pub(crate) fn sanitized_mpv_stream_url(stream_url: &str) -> Result<String, String> {
    let url = reqwest::Url::parse(stream_url).map_err(|e| format!("MPV 流地址无效: {}", e))?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err("MPV 流地址必须使用 HTTP 或 HTTPS".to_string());
    }
    Ok(strip_auth_query_from_url(stream_url))
}

fn tokenize_mpv_args(input: &str) -> Result<Vec<String>, String> {
    const MAX_INPUT_BYTES: usize = 16 * 1024;
    const MAX_ARGS: usize = 64;
    const MAX_ARG_BYTES: usize = 4096;

    if input.len() > MAX_INPUT_BYTES {
        return Err("MPV 附加参数超过 16 KiB 限制".to_string());
    }

    let mut args = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut escaped = false;
    let mut started = false;

    for ch in input.chars() {
        if ch == '\0' || ch == '\n' || ch == '\r' {
            return Err("MPV 附加参数包含控制字符".to_string());
        }
        if escaped {
            current.push(ch);
            escaped = false;
            started = true;
        } else if quote == Some('\'') {
            if ch == '\'' {
                quote = None;
            } else {
                current.push(ch);
            }
            started = true;
        } else if quote == Some('"') {
            match ch {
                '"' => quote = None,
                '\\' => escaped = true,
                _ => current.push(ch),
            }
            started = true;
        } else {
            match ch {
                '\'' | '"' => {
                    quote = Some(ch);
                    started = true;
                }
                '\\' => {
                    escaped = true;
                    started = true;
                }
                ch if ch.is_whitespace() => {
                    if started {
                        if current.len() > MAX_ARG_BYTES {
                            return Err("单个 MPV 附加参数超过 4 KiB 限制".to_string());
                        }
                        args.push(std::mem::take(&mut current));
                        started = false;
                        if args.len() > MAX_ARGS {
                            return Err("MPV 附加参数最多允许 64 项".to_string());
                        }
                    }
                }
                _ => {
                    current.push(ch);
                    started = true;
                }
            }
        }
        if current.len() > MAX_ARG_BYTES {
            return Err("单个 MPV 附加参数超过 4 KiB 限制".to_string());
        }
    }

    if escaped {
        return Err("MPV 附加参数包含未完成的转义".to_string());
    }
    if quote.is_some() {
        return Err("MPV 附加参数包含未闭合引号".to_string());
    }
    if started {
        args.push(current);
    }
    if args.len() > MAX_ARGS {
        return Err("MPV 附加参数最多允许 64 项".to_string());
    }
    Ok(args)
}

pub(crate) fn sanitize_mpv_extra_args(input: &str) -> Result<Vec<String>, String> {
    const BLOCKED_OPTIONS: &[&str] = &[
        "input-ipc-server",
        "input-ipc-client",
        "include",
        "config",
        "config-dir",
        "input-conf",
        "script",
        "scripts",
        "script-opts",
        "playlist",
        "playlist-start",
        "playlist-pos",
        "merge-files",
        "http-header-fields",
        "http-header-fields-append",
        "cookie-file",
        "cookies",
        "stream-lavf-o",
        "force-media-title",
        "force-window",
        "keep-open",
        "start",
        "hwdec",
        "http-proxy",
        "tls-verify",
        "sub-file",
    ];
    const VALUE_OPTIONS: &[&str] = &[
        "profile",
        "vo",
        "gpu-api",
        "gpu-context",
        "video-sync",
        "interpolation",
        "tscale",
        "scale",
        "cscale",
        "dscale",
        "dither-depth",
        "audio-device",
        "audio-channels",
        "af",
        "vf",
        "sub-font",
        "sub-font-size",
        "sub-color",
        "sub-border-size",
        "sub-margin-y",
        "cache",
        "demuxer-readahead-secs",
        "demuxer-max-bytes",
        "volume",
        "speed",
        "window-scale",
        "geometry",
        "alang",
        "slang",
        "aid",
        "sid",
        "osd-level",
        "osd-font-size",
        "osd-font",
        "audio-pitch-correction",
    ];

    let tokens = tokenize_mpv_args(input)?;
    let mut result = Vec::with_capacity(tokens.len());
    let mut index = 0;
    while index < tokens.len() {
        let token = &tokens[index];
        let Some(option) = token.strip_prefix("--") else {
            return Err("MPV 附加参数仅接受 --option 格式，不接受额外媒体源或位置参数".to_string());
        };
        let (raw_name, inline_value) = option
            .split_once('=')
            .map(|(name, value)| (name, Some(value)))
            .unwrap_or((option, None));
        if raw_name.is_empty()
            || !raw_name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
        {
            return Err("MPV 附加参数包含无效选项名".to_string());
        }
        let normalized = raw_name.to_ascii_lowercase().replace('_', "-");
        let normalized = normalized.strip_prefix("no-").unwrap_or(&normalized);
        if BLOCKED_OPTIONS.contains(&normalized)
            || normalized.starts_with("script-")
            || normalized.starts_with("load-script")
        {
            return Err(format!("MPV 附加参数覆盖受保护选项: --{}", raw_name));
        }
        if let Some(value) = inline_value {
            if value.is_empty()
                || value.contains('\0')
                || value.contains('\n')
                || value.contains('\r')
            {
                return Err(format!("MPV 选项 --{} 的值无效", raw_name));
            }
            result.push(token.clone());
        } else if VALUE_OPTIONS.contains(&normalized) {
            index += 1;
            let value = tokens
                .get(index)
                .ok_or_else(|| format!("MPV 选项 --{} 缺少参数", raw_name))?;
            if value.starts_with("--")
                || value.is_empty()
                || value.contains('\0')
                || value.contains('\n')
                || value.contains('\r')
            {
                return Err(format!("MPV 选项 --{} 的值无效", raw_name));
            }
            result.push(token.clone());
            result.push(value.clone());
        } else {
            result.push(token.clone());
        }
        index += 1;
    }
    Ok(result)
}

#[cfg(windows)]
fn restrict_auth_config_acl(path: &Path) -> Result<(), String> {
    use std::{ffi::c_void, io, os::windows::ffi::OsStrExt};

    #[link(name = "Advapi32")]
    extern "system" {
        fn ConvertStringSecurityDescriptorToSecurityDescriptorW(
            descriptor: *const u16,
            revision: u32,
            output: *mut *mut c_void,
            size: *mut u32,
        ) -> i32;
        fn SetFileSecurityW(path: *const u16, information: u32, descriptor: *mut c_void) -> i32;
    }
    #[link(name = "Kernel32")]
    extern "system" {
        fn LocalFree(memory: *mut c_void) -> *mut c_void;
    }

    const SDDL_REVISION_1: u32 = 1;
    const DACL_SECURITY_INFORMATION: u32 = 0x0000_0004;
    let path_wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let sddl: Vec<u16> = "D:P(A;;FA;;;OW)".encode_utf16().chain(Some(0)).collect();
    let mut descriptor = std::ptr::null_mut();
    let converted = unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            SDDL_REVISION_1,
            &mut descriptor,
            std::ptr::null_mut(),
        )
    };
    if converted == 0 {
        return Err(format!(
            "创建 MPV 临时配置安全描述符失败: {}",
            io::Error::last_os_error()
        ));
    }
    let applied =
        unsafe { SetFileSecurityW(path_wide.as_ptr(), DACL_SECURITY_INFORMATION, descriptor) };
    unsafe {
        LocalFree(descriptor);
    }
    if applied == 0 {
        return Err(format!(
            "限制 MPV 临时配置访问权限失败: {}",
            io::Error::last_os_error()
        ));
    }
    Ok(())
}

#[cfg(not(windows))]
fn restrict_auth_config_acl(_path: &Path) -> Result<(), String> {
    Ok(())
}

fn clear_reserved_session(active_mpv: &Arc<Mutex<Option<ActiveMpvSession>>>, pipe_name: &str) {
    if let Ok(mut guard) = active_mpv.lock() {
        if guard
            .as_ref()
            .map(|session| session.pipe_name == pipe_name)
            .unwrap_or(false)
        {
            *guard = None;
        }
    }
}

pub(crate) fn write_mpv_auth_config(token: &str) -> Result<PathBuf, String> {
    if token.is_empty()
        || !token
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"+/=_.-".contains(&byte))
    {
        return Err("MPV 认证令牌包含不支持的字符".to_string());
    }
    let path = std::env::temp_dir().join(format!("tsukimi-mpv-auth-{}.conf", Uuid::new_v4()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|e| format!("创建 MPV 临时认证配置失败: {}", e))?;
    if let Err(error) = restrict_auth_config_acl(&path) {
        let _ = fs::remove_file(&path);
        return Err(error);
    }
    let config = format!("http-header-fields=\"X-Emby-Token: {}\"\n", token);
    if let Err(error) = file
        .write_all(config.as_bytes())
        .and_then(|_| file.sync_all())
    {
        let _ = fs::remove_file(&path);
        return Err(format!("写入 MPV 临时认证配置失败: {}", error));
    }
    Ok(path)
}

pub(crate) fn sanitize_lang_list(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return None;
    }
    if trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b',' | b'-' | b'_'))
    {
        Some(trimmed.to_string())
    } else {
        None
    }
}

fn apply_mpv_playback_options(cmd: &mut Command, start_seconds: f64, audio_id: Option<u32>) {
    // 以应用交接的位置为准，包括用户刚刚拖回的零秒。
    cmd.arg("--resume-playback=no")
        .arg(format!("--start=+{start_seconds:.3}"));
    if let Some(id) = audio_id.filter(|&id| id > 0) {
        cmd.arg(format!("--aid={id}"));
    }
}

fn apply_mpv_subtitle_options(
    cmd: &mut Command,
    disable_subtitles: bool,
    subtitle_id: Option<u32>,
    no_external_subs: bool,
    has_user_slang: bool,
    default_subtitle_lang: &str,
) {
    if disable_subtitles {
        cmd.arg("--sid=no");
    } else if let Some(sid) = subtitle_id.filter(|&id| id > 0) {
        cmd.arg(format!("--sid={sid}"));
    } else if no_external_subs && !has_user_slang {
        if let Some(slang) = sanitize_lang_list(default_subtitle_lang) {
            cmd.arg(format!("--slang={slang}"));
        }
    }
}

pub struct PlayerLaunchContext {
    pub account: Option<ServerAccount>,
    pub device_id: String,
    pub global_proxy: Option<String>,
    pub player_cfg: PlayerConfig,
    pub local_proxy_port: u16,
    pub local_proxy_capability: String,
    pub app_data_dir: Option<PathBuf>,
}

pub async fn launch_player_and_sync(
    app: AppHandle,
    active_mpv: Arc<Mutex<Option<ActiveMpvSession>>>,
    ctx: PlayerLaunchContext,
    req: ExternalPlayRequest,
) -> Result<String, String> {
    let PlayerLaunchContext {
        account,
        device_id,
        global_proxy,
        player_cfg,
        local_proxy_port,
        local_proxy_capability,
        app_data_dir,
    } = ctx;
    let via_local_proxy =
        is_local_proxy_url(&req.stream_url, local_proxy_port, &local_proxy_capability);

    if req.use_external_player {
        let ext_bin =
            resolve_external_binary(&player_cfg.external_player_path).ok_or_else(|| {
                "未找到外部播放器，请在「设置 → 播放器」中指定 PotPlayer 或 VLC 可执行文件路径"
                    .to_string()
            })?;

        // 本地回环代理已自带鉴权与上游代理；仅在直连远端服务器时才将 api_key 传入外部播放器参数。
        let external_url = match account.as_ref().filter(|a| a.server_type != "demo") {
            Some(acc) if !via_local_proxy && !req.stream_url.contains("api_key=") => {
                let sep = if req.stream_url.contains('?') {
                    '&'
                } else {
                    '?'
                };
                format!("{}{}api_key={}", req.stream_url, sep, acc.access_token)
            }
            _ => req.stream_url.clone(),
        };

        let mut cmd = Command::new(&ext_bin);
        cmd.arg(&external_url);
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("启动外部播放器失败: {}", e))?;

        let app_clone = app.clone();
        let item_id = req.item_id.clone();
        let title = req.title.clone();
        let start_seconds = req.start_seconds;
        tokio::spawn(async move {
            let _ = app_clone.emit(
                "mpv-progress",
                MpvProgressEvent {
                    item_id: item_id.clone(),
                    title: title.clone(),
                    position_sec: start_seconds,
                    duration_sec: 0.0,
                    paused: false,
                    active: true,
                    error: None,
                },
            );
            let _ = child.wait().await;
            // 外部播放器不提供 IPC：渲染位置未知，绝不能用 0 覆盖已知进度
            let _ = app_clone.emit(
                "mpv-progress",
                MpvProgressEvent {
                    item_id,
                    title,
                    position_sec: start_seconds,
                    duration_sec: 0.0,
                    paused: true,
                    active: false,
                    error: Some("外部播放器不回报播放位置，本次进度未同步到服务器".to_string()),
                },
            );
        });

        return Ok(ext_bin);
    }

    let mpv_bin = resolve_mpv_binary_for_launch(&player_cfg.mpv_path, app_data_dir.as_deref())
        .ok_or_else(|| {
            "未检测到 mpv.exe！可在「设置 → 播放器」中点击「一键自动下载配置 MPV」或手动选择 mpv.exe 路径".to_string()
        })?;

    let mpv_stream_url = if account
        .as_ref()
        .filter(|acc| acc.server_type != "demo")
        .is_some()
    {
        sanitized_mpv_stream_url(&req.stream_url)?
    } else {
        req.stream_url.clone()
    };
    let mpv_extra_args = sanitize_mpv_extra_args(&player_cfg.mpv_extra_args)?;

    let session_uuid = Uuid::new_v4().to_string();
    let pipe_name = format!(r"\\.\pipe\tsukimi-mpv-{}", session_uuid);
    let previous_pipe = {
        let mut guard = active_mpv
            .lock()
            .map_err(|_| "MPV 状态锁失败".to_string())?;
        let old = guard.take().map(|s| s.pipe_name);
        *guard = Some(ActiveMpvSession {
            pipe_name: pipe_name.clone(),
            item_id: req.item_id.clone(),
        });
        old
    };
    if let Some(old_pipe) = previous_pipe {
        let _ = send_mpv_ipc_action(&old_pipe, MpvControlAction::Quit).await;
    }

    let auth_config_path = if let Some(acc) = account
        .as_ref()
        .filter(|acc| acc.server_type != "demo" && !via_local_proxy)
    {
        match write_mpv_auth_config(&acc.access_token) {
            Ok(path) => Some(path),
            Err(error) => {
                clear_reserved_session(&active_mpv, &pipe_name);
                return Err(error);
            }
        }
    } else {
        None
    };

    let has_user_alang = mpv_extra_args
        .iter()
        .any(|t| t == "--alang" || t.starts_with("--alang="));
    let has_user_slang = mpv_extra_args
        .iter()
        .any(|t| t == "--slang" || t.starts_with("--slang="));

    let mut cmd = Command::new(&mpv_bin);
    for token in &mpv_extra_args {
        cmd.arg(token);
    }
    cmd.arg(&mpv_stream_url)
        .arg(format!("--input-ipc-server={}", pipe_name))
        .arg(format!("--force-media-title={}", req.title))
        .arg("--force-window=immediate")
        .arg("--keep-open=no")
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(path) = auth_config_path.as_ref() {
        cmd.arg(format!("--include={}", path.to_string_lossy()));
    }

    if !player_cfg.hwdec.trim().is_empty() {
        cmd.arg(format!("--hwdec={}", player_cfg.hwdec.trim()));
    }

    apply_mpv_playback_options(&mut cmd, req.start_seconds, req.mpv_audio_id);
    apply_mpv_subtitle_options(
        &mut cmd,
        req.disable_subtitles,
        req.mpv_subtitle_id,
        req.subtitle_urls.is_empty(),
        has_user_slang,
        &player_cfg.default_subtitle_lang,
    );
    if req.mpv_audio_id.is_none() && !has_user_alang {
        if let Some(alang) = sanitize_lang_list(&player_cfg.default_audio_lang) {
            cmd.arg(format!("--alang={alang}"));
        }
    }

    // 流地址已走本地回环代理时，上游代理（含 SOCKS5）与证书校验均由本地代理解析，
    // 绝不能再给 MPV 叠加 --http-proxy，否则对 127.0.0.1 的请求会被发往外部代理导致环路失败。
    if via_local_proxy {
        cmd.env("NO_PROXY", "127.0.0.1,localhost")
            .env("no_proxy", "127.0.0.1,localhost");
    } else if let Some(ref acc) = account {
        if acc.server_type != "demo" {
            let proxy_opt = acc
                .proxy_url
                .as_deref()
                .or(global_proxy.as_deref())
                .map(str::trim)
                .filter(|p| p.starts_with("http://") || p.starts_with("https://"));
            if let Some(http_proxy) = proxy_opt {
                cmd.arg(format!("--http-proxy={}", http_proxy));
            }
            if acc.accept_invalid_certs {
                cmd.arg("--tls-verify=no");
            }
        }
    }

    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    for sub_url in &req.subtitle_urls {
        if !sub_url.trim().is_empty() {
            let sub_via_local_proxy =
                is_local_proxy_url(sub_url, local_proxy_port, &local_proxy_capability);
            let sub_url = if auth_config_path.is_some() || sub_via_local_proxy {
                strip_auth_query_from_url(sub_url)
            } else {
                sub_url.clone()
            };
            cmd.arg(format!("--sub-file={}", sub_url));
        }
    }

    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(e) => {
            if let Some(path) = auth_config_path.as_ref() {
                let _ = fs::remove_file(path);
            }
            if let Ok(mut guard) = active_mpv.lock() {
                if guard
                    .as_ref()
                    .map(|s| s.pipe_name == pipe_name)
                    .unwrap_or(false)
                {
                    *guard = None;
                }
            }
            return Err(format!("启动 MPV 失败 ({}): {}", mpv_bin, e));
        }
    };

    // Spawn IPC monitor & Jellyfin/Emby playback progress reporter
    tokio::spawn(async move {
        let mut position_sec = req.start_seconds;
        let mut duration_sec = 0.0_f64;
        let mut paused = false;

        // Notify server playback started
        if let Some(ref acc) = account {
            if acc.server_type != "demo" {
                let start_body = json!({
                    "ItemId": req.item_id,
                    "MediaSourceId": req.media_source_id,
                    "PlaySessionId": req.play_session_id,
                    "PositionTicks": (position_sec * 10_000_000.0) as i64,
                    "CanSeek": true,
                    "PlayMethod": "DirectPlay",
                });
                let _ = execute_api_request(
                    acc,
                    &device_id,
                    global_proxy.as_deref(),
                    "POST",
                    "/Sessions/Playing",
                    None,
                    Some(start_body),
                )
                .await;
            }
        }

        let _ = app.emit(
            "mpv-progress",
            MpvProgressEvent {
                item_id: req.item_id.clone(),
                title: req.title.clone(),
                position_sec,
                duration_sec,
                paused: false,
                active: true,
                error: None,
            },
        );

        // Connect to MPV Windows Named Pipe (retry up to ~4 seconds while window opens)
        let mut pipe_client = None;
        for _ in 0..20 {
            match ClientOptions::new().open(&pipe_name) {
                Ok(client) => {
                    pipe_client = Some(client);
                    break;
                }
                Err(_) => {
                    sleep(Duration::from_millis(200)).await;
                }
            }
        }

        if pipe_client.is_none() {
            // 管道连不上时 mpv 往往已经在放画面，但进度/暂停/退出全部失控：
            // 必须显式告诉用户，而不是维持一个“正在同步”的假象
            let _ = app.emit(
                "mpv-progress",
                MpvProgressEvent {
                    item_id: req.item_id.clone(),
                    title: req.title.clone(),
                    position_sec,
                    duration_sec: 0.0,
                    paused: false,
                    active: false,
                    error: Some(
                        "无法连接 MPV 命名管道：本次播放的进度同步与暂停/关闭控制不可用"
                            .to_string(),
                    ),
                },
            );
        }

        if let Some(pipe) = pipe_client {
            let (reader, mut writer) = tokio::io::split(pipe);
            let observe_cmds = concat!(
                "{\"command\": [\"observe_property\", 1, \"time-pos\"]}\n",
                "{\"command\": [\"observe_property\", 2, \"duration\"]}\n",
                "{\"command\": [\"observe_property\", 3, \"pause\"]}\n"
            );
            let _ = writer.write_all(observe_cmds.as_bytes()).await;

            let mut lines = BufReader::new(reader).lines();
            let mut last_ui_emit = Instant::now() - Duration::from_secs(2);
            let mut last_server_sync = Instant::now();

            while let Ok(Some(line)) = lines.next_line().await {
                if let Ok(val) = serde_json::from_str::<Value>(&line) {
                    if val.get("event").and_then(|v| v.as_str()) == Some("property-change") {
                        let prop_name = val.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        match prop_name {
                            "time-pos" => {
                                if let Some(t) = val.get("data").and_then(|v| v.as_f64()) {
                                    position_sec = t;
                                }
                            }
                            "duration" => {
                                if let Some(d) = val.get("data").and_then(|v| v.as_f64()) {
                                    duration_sec = d;
                                }
                            }
                            "pause" => {
                                if let Some(p) = val.get("data").and_then(|v| v.as_bool()) {
                                    paused = p;
                                    // Immediately sync pause state to UI
                                    let _ = app.emit(
                                        "mpv-progress",
                                        MpvProgressEvent {
                                            item_id: req.item_id.clone(),
                                            title: req.title.clone(),
                                            position_sec,
                                            duration_sec,
                                            paused,
                                            active: true,
                                            error: None,
                                        },
                                    );
                                }
                            }
                            _ => {}
                        }

                        if last_ui_emit.elapsed() >= Duration::from_millis(800) {
                            last_ui_emit = Instant::now();
                            let _ = app.emit(
                                "mpv-progress",
                                MpvProgressEvent {
                                    item_id: req.item_id.clone(),
                                    title: req.title.clone(),
                                    position_sec,
                                    duration_sec,
                                    paused,
                                    active: true,
                                    error: None,
                                },
                            );
                        }

                        if last_server_sync.elapsed() >= Duration::from_secs(8) {
                            last_server_sync = Instant::now();
                            if let Some(ref acc) = account {
                                if acc.server_type != "demo" {
                                    let prog_body = json!({
                                        "ItemId": req.item_id,
                                        "MediaSourceId": req.media_source_id,
                                        "PlaySessionId": req.play_session_id,
                                        "PositionTicks": (position_sec * 10_000_000.0) as i64,
                                        "IsPaused": paused,
                                        "CanSeek": true,
                                        "PlayMethod": "DirectPlay",
                                    });
                                    let _ = execute_api_request(
                                        acc,
                                        &device_id,
                                        global_proxy.as_deref(),
                                        "POST",
                                        "/Sessions/Playing/Progress",
                                        None,
                                        Some(prog_body),
                                    )
                                    .await;
                                }
                            }
                        }
                    }
                }
            }
        }

        let _ = child.wait().await;
        if let Some(path) = auth_config_path.as_ref() {
            let _ = fs::remove_file(path);
        }

        // Report playback stopped
        if let Some(ref acc) = account {
            if acc.server_type != "demo" {
                let stop_body = json!({
                    "ItemId": req.item_id,
                    "MediaSourceId": req.media_source_id,
                    "PlaySessionId": req.play_session_id,
                    "PositionTicks": (position_sec * 10_000_000.0) as i64,
                });
                let _ = execute_api_request(
                    acc,
                    &device_id,
                    global_proxy.as_deref(),
                    "POST",
                    "/Sessions/Playing/Stopped",
                    None,
                    Some(stop_body),
                )
                .await;
            }
        }

        if let Ok(mut guard) = active_mpv.lock() {
            if guard
                .as_ref()
                .map(|s| s.pipe_name == pipe_name)
                .unwrap_or(false)
            {
                *guard = None;
            }
        }

        let _ = app.emit(
            "mpv-progress",
            MpvProgressEvent {
                item_id: req.item_id,
                title: req.title,
                position_sec,
                duration_sec,
                paused: true,
                active: false,
                error: None,
            },
        );
    });

    Ok(mpv_bin)
}

pub fn mpv_control_payload(action: MpvControlAction) -> &'static str {
    match action {
        MpvControlAction::TogglePause => "{\"command\":[\"cycle\",\"pause\"]}\n",
        MpvControlAction::Pause => "{\"command\":[\"set_property\",\"pause\",true]}\n",
        MpvControlAction::Play => "{\"command\":[\"set_property\",\"pause\",false]}\n",
        MpvControlAction::Quit => "{\"command\":[\"quit\"]}\n",
    }
}

pub async fn send_mpv_ipc_action(pipe_name: &str, action: MpvControlAction) -> Result<(), String> {
    let mut client = ClientOptions::new()
        .open(pipe_name)
        .map_err(|e| format!("无法连接运行中的 MPV 管道: {}", e))?;
    let payload = mpv_control_payload(action);
    client
        .write_all(payload.as_bytes())
        .await
        .map_err(|e| format!("发送 MPV 指令失败: {}", e))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        apply_mpv_playback_options, apply_mpv_subtitle_options, mpv_control_payload,
        sanitize_lang_list, sanitize_mpv_extra_args, strip_auth_query_from_url, tokenize_mpv_args,
        Command,
    };
    use crate::models::MpvControlAction;

    #[test]
    fn mpv_subtitle_options_respect_explicit_disable_and_sid() {
        let mut disabled_cmd = Command::new("mpv.exe");
        apply_mpv_subtitle_options(&mut disabled_cmd, true, Some(2), true, false, "chi,zho");
        let args: Vec<_> = disabled_cmd.as_std().get_args().collect();
        assert_eq!(args, ["--sid=no"]);

        let mut sid_cmd = Command::new("mpv.exe");
        apply_mpv_subtitle_options(&mut sid_cmd, false, Some(3), true, false, "chi,zho");
        let args: Vec<_> = sid_cmd.as_std().get_args().collect();
        assert_eq!(args, ["--sid=3"]);

        let mut slang_cmd = Command::new("mpv.exe");
        apply_mpv_subtitle_options(&mut slang_cmd, false, None, true, false, "chi,zho");
        let args: Vec<_> = slang_cmd.as_std().get_args().collect();
        assert_eq!(args, ["--slang=chi,zho"]);
    }

    #[test]
    fn mpv_control_actions_emit_fixed_safe_json_commands() {
        assert_eq!(
            mpv_control_payload(MpvControlAction::TogglePause),
            "{\"command\":[\"cycle\",\"pause\"]}\n"
        );
        assert_eq!(
            mpv_control_payload(MpvControlAction::Quit),
            "{\"command\":[\"quit\"]}\n"
        );
        assert_eq!(
            sanitize_lang_list("chi,zho,jpn,eng"),
            Some("chi,zho,jpn,eng".to_string())
        );
        assert_eq!(sanitize_lang_list("chi --script=evil.lua"), None);
    }

    #[test]
    fn mpv_handoff_preserves_zero_and_short_positions() {
        for (seconds, expected) in [
            (0.0, "--start=+0.000"),
            (1.125, "--start=+1.125"),
            (2.0, "--start=+2.000"),
            (39.5, "--start=+39.500"),
        ] {
            let mut cmd = Command::new("mpv.exe");
            apply_mpv_playback_options(&mut cmd, seconds, None);
            let args: Vec<_> = cmd.as_std().get_args().collect();
            assert_eq!(args, ["--resume-playback=no", expected]);
        }
    }

    #[test]
    fn mpv_handoff_sets_only_positive_audio_ids() {
        for id in [0, 2] {
            let mut cmd = Command::new("mpv.exe");
            apply_mpv_playback_options(&mut cmd, 0.0, Some(id));
            let args: Vec<_> = cmd.as_std().get_args().skip(2).collect();
            if id == 0 {
                assert!(args.is_empty());
            } else {
                assert_eq!(args, ["--aid=2"]);
            }
        }
    }

    #[test]
    fn mpv_extra_args_parse_quotes_and_escapes() {
        assert_eq!(
            sanitize_mpv_extra_args(r#"--profile "cinema room" --sub-font='Segoe UI' --volume -5"#)
                .expect("valid quoted options"),
            vec![
                "--profile",
                "cinema room",
                "--sub-font=Segoe UI",
                "--volume",
                "-5"
            ]
        );
        assert_eq!(
            tokenize_mpv_args(r#"--title=hello\ world"#).expect("escaped whitespace"),
            vec!["--title=hello world"]
        );
    }

    #[test]
    fn mpv_extra_args_reject_protected_options_and_positionals() {
        for input in [
            "--input-ipc-server=\\\\.\\pipe\\attacker",
            "--include=evil.conf",
            "--no-config",
            "--script=evil.lua",
            "--playlist movie.mkv",
            "--profile cinema movie.mkv",
            "-- source.mkv",
        ] {
            assert!(
                sanitize_mpv_extra_args(input).is_err(),
                "accepted {input:?}"
            );
        }
    }

    #[test]
    fn mpv_extra_args_reject_malformed_or_oversized_input() {
        assert!(tokenize_mpv_args("--profile 'unfinished").is_err());
        assert!(tokenize_mpv_args("--profile trailing\\").is_err());
        assert!(tokenize_mpv_args("--profile\ncinema").is_err());
        assert!(sanitize_mpv_extra_args(&format!("--profile {}", "x".repeat(16 * 1024))).is_err());
    }

    #[test]
    fn mpv_resource_urls_remove_auth_query_parameters() {
        let sanitized = strip_auth_query_from_url(
            "https://media.example/Videos/one?api_key=secret&MediaSourceId=source&Token=hidden",
        );
        assert!(!sanitized.contains("secret"));
        assert!(!sanitized.to_ascii_lowercase().contains("token="));
        assert!(sanitized.contains("MediaSourceId=source"));
    }
}
