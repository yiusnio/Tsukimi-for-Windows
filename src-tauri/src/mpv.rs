use crate::client::execute_api_request;
use crate::models::{PlayerAvailability, PlayerConfig, ServerAccount};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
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
}

pub struct ActiveMpvSession {
    pub pipe_name: String,
    pub item_id: String,
}

pub fn detect_players_impl(player_cfg: &PlayerConfig) -> PlayerAvailability {
    let mpv_resolved = resolve_mpv_binary(&player_cfg.mpv_path);
    let ext_resolved = resolve_external_binary(&player_cfg.external_player_path);

    PlayerAvailability {
        mpv_found: mpv_resolved.is_some(),
        mpv_resolved_path: mpv_resolved,
        external_found: ext_resolved.is_some(),
        external_resolved_path: ext_resolved,
    }
}

fn resolve_mpv_binary(configured: &str) -> Option<String> {
    let trimmed = configured.trim();
    if !trimmed.is_empty() && Path::new(trimmed).exists() {
        return Some(trimmed.to_string());
    }

    if let Some(found) = find_in_path("mpv.exe") {
        return Some(found);
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(home) = std::env::var("USERPROFILE") {
        candidates.push(PathBuf::from(&home).join("scoop\\apps\\mpv\\current\\mpv.exe"));
        candidates.push(PathBuf::from(&home).join("scoop\\shims\\mpv.exe"));
        candidates.push(
            PathBuf::from(&home).join("AppData\\Local\\Microsoft\\WinGet\\Links\\mpv.exe"),
        );
        candidates.push(PathBuf::from(&home).join("AppData\\Local\\Programs\\mpv\\mpv.exe"));
    }
    candidates.push(PathBuf::from("C:\\Program Files\\mpv\\mpv.exe"));
    candidates.push(PathBuf::from("C:\\ProgramData\\chocolatey\\bin\\mpv.exe"));

    for c in candidates {
        if c.exists() {
            return Some(c.to_string_lossy().to_string());
        }
    }
    None
}

fn resolve_external_binary(configured: &str) -> Option<String> {
    let trimmed = configured.trim();
    if !trimmed.is_empty() && Path::new(trimmed).exists() {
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

pub async fn launch_player_and_sync(
    app: AppHandle,
    active_mpv: Arc<Mutex<Option<ActiveMpvSession>>>,
    account: Option<ServerAccount>,
    device_id: String,
    global_proxy: Option<String>,
    player_cfg: PlayerConfig,
    req: ExternalPlayRequest,
) -> Result<String, String> {
    if req.use_external_player {
        let ext_bin = resolve_external_binary(&player_cfg.external_player_path)
            .ok_or_else(|| "未找到外部播放器，请在「设置 → 播放器」中指定 PotPlayer 或 VLC 可执行文件路径".to_string())?;

        let mut cmd = Command::new(&ext_bin);
        cmd.arg(&req.stream_url);
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("启动外部播放器失败: {}", e))?;

        let app_clone = app.clone();
        let item_id = req.item_id.clone();
        let title = req.title.clone();
        tokio::spawn(async move {
            let _ = app_clone.emit(
                "mpv-progress",
                MpvProgressEvent {
                    item_id: item_id.clone(),
                    title: title.clone(),
                    position_sec: req.start_seconds,
                    duration_sec: 0.0,
                    paused: false,
                    active: true,
                },
            );
            let _ = child.wait().await;
            let _ = app_clone.emit(
                "mpv-progress",
                MpvProgressEvent {
                    item_id,
                    title,
                    position_sec: 0.0,
                    duration_sec: 0.0,
                    paused: true,
                    active: false,
                },
            );
        });

        return Ok(ext_bin);
    }

    let mpv_bin = resolve_mpv_binary(&player_cfg.mpv_path).ok_or_else(|| {
        "未检测到 mpv.exe！可通过 winget install mpv 安装，或在「设置 → 播放器」中手动选择 mpv.exe 路径".to_string()
    })?;

    let session_uuid = Uuid::new_v4().to_string();
    let pipe_name = format!(r"\\.\pipe\tsukimi-mpv-{}", session_uuid);

    let mut cmd = Command::new(&mpv_bin);
    cmd.arg(&req.stream_url)
        .arg(format!("--input-ipc-server={}", pipe_name))
        .arg(format!("--force-media-title={}", req.title))
        .arg("--force-window=immediate")
        .arg("--keep-open=no")
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    if !player_cfg.hwdec.trim().is_empty() {
        cmd.arg(format!("--hwdec={}", player_cfg.hwdec.trim()));
    }

    if req.start_seconds > 2.0 {
        cmd.arg(format!("--start=+{:.1}", req.start_seconds));
    }

    if let Some(ref acc) = account {
        if acc.server_type != "demo" {
            cmd.arg(format!(
                "--http-header-fields=X-Emby-Token: {}",
                acc.access_token
            ));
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

    for sub_url in &req.subtitle_urls {
        if !sub_url.trim().is_empty() {
            cmd.arg(format!("--sub-file={}", sub_url));
        }
    }

    if !player_cfg.mpv_extra_args.trim().is_empty() {
        for token in player_cfg.mpv_extra_args.split_whitespace() {
            cmd.arg(token);
        }
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动 MPV 失败 ({}): {}", mpv_bin, e))?;

    {
        if let Ok(mut guard) = active_mpv.lock() {
            *guard = Some(ActiveMpvSession {
                pipe_name: pipe_name.clone(),
                item_id: req.item_id.clone(),
            });
        }
    }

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
            },
        );
    });

    Ok(mpv_bin)
}

pub async fn send_mpv_ipc_command(pipe_name: &str, command_json: &str) -> Result<(), String> {
    let mut client = ClientOptions::new()
        .open(pipe_name)
        .map_err(|e| format!("无法连接运行中的 MPV 管道: {}", e))?;
    let payload = format!("{}\n", command_json.trim());
    client
        .write_all(payload.as_bytes())
        .await
        .map_err(|e| format!("发送 MPV 指令失败: {}", e))?;
    Ok(())
}
