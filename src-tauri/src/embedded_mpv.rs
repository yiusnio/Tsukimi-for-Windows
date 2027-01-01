use crate::models::{PlayerConfig, ServerAccount, UiConfig};
use crate::mpv::{
    resolve_mpv_binary_for_launch, sanitize_lang_list, sanitize_mpv_extra_args,
    sanitized_mpv_stream_url, strip_auth_query_from_url, write_mpv_auth_config,
};
use crate::proxy_server::is_local_proxy_url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::ClientOptions;
use tokio::process::Command;
use tokio::sync::{mpsc, oneshot};
use tokio::time::{sleep, Duration, Instant};
use uuid::Uuid;

static EMBED_VISIBLE: AtomicBool = AtomicBool::new(false);
static PERSISTENT_HOST_HWND: AtomicIsize = AtomicIsize::new(0);
static SUBCLASS_INSTALLED: AtomicBool = AtomicBool::new(false);
static EMBED_GENERATION: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddedMpvStartRequest {
    pub session_token: String,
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
    pub external_subtitle_url: Option<String>,
    #[serde(default)]
    pub disable_subtitles: bool,
    pub volume: f64,
    pub muted: bool,
    pub speed: f64,
    pub sub_scale: f64,
    pub sub_delay: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum EmbeddedMpvCommand {
    SetPause {
        paused: bool,
    },
    SeekAbsolute {
        seconds: f64,
        #[serde(default)]
        fast: bool,
    },
    SeekRelative {
        delta: f64,
    },
    SetVolume {
        volume: f64,
        muted: bool,
    },
    SetSpeed {
        rate: f64,
    },
    SetAudioTrack {
        #[serde(rename = "mpvAudioId")]
        mpv_audio_id: u32,
    },
    SetSubtitleTrack {
        #[serde(rename = "mpvSubtitleId")]
        mpv_subtitle_id: Option<u32>,
        #[serde(rename = "externalUrl")]
        external_url: Option<String>,
    },
    SetSubtitleStyle {
        scale: f64,
        #[serde(rename = "delaySec")]
        delay_sec: f64,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddedMpvStateEvent {
    pub session_token: String,
    pub item_id: String,
    pub position_sec: f64,
    pub duration_sec: f64,
    pub buffered_sec: f64,
    pub paused: bool,
    pub buffering: bool,
    pub video_ready: bool,
    pub eof_reached: bool,
    pub ended: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

struct ActiveEmbeddedSession {
    generation: u64,
    session_token: String,
    cmd_tx: mpsc::UnboundedSender<String>,
    kill_tx: Option<oneshot::Sender<()>>,
    via_local_proxy: bool,
    has_auth_config: bool,
    local_proxy_port: u16,
    local_proxy_capability: String,
}

#[derive(Default)]
pub struct EmbeddedMpvManager {
    active: Mutex<Option<ActiveEmbeddedSession>>,
}

impl EmbeddedMpvManager {
    pub fn new() -> Self {
        Self {
            active: Mutex::new(None),
        }
    }

    pub fn has_active_session(&self) -> bool {
        EMBED_VISIBLE.load(Ordering::SeqCst)
            || self
                .active
                .lock()
                .ok()
                .map(|g| g.is_some())
                .unwrap_or(false)
    }

    pub fn send_command(&self, cmd: EmbeddedMpvCommand) -> Result<(), String> {
        let guard = self
            .active
            .lock()
            .map_err(|_| "内嵌 MPV 会话锁失败".to_string())?;
        let session = guard
            .as_ref()
            .ok_or_else(|| "当前没有活动的内嵌 MPV 播放会话".to_string())?;
        let lines = build_ipc_command_lines(
            &cmd,
            session.has_auth_config,
            session.local_proxy_port,
            &session.local_proxy_capability,
        )?;
        for line in lines {
            session
                .cmd_tx
                .send(line)
                .map_err(|_| "内嵌 MPV 命令通道已关闭".to_string())?;
        }
        let _ = session.via_local_proxy;
        Ok(())
    }

    pub fn stop_session(
        &self,
        app: &AppHandle,
        session_token: Option<&str>,
        ui_cfg: &UiConfig,
    ) -> bool {
        let taken = {
            let Ok(mut guard) = self.active.lock() else {
                return false;
            };
            if let Some(expected) = session_token {
                if guard
                    .as_ref()
                    .map(|s| s.session_token.as_str() != expected)
                    .unwrap_or(true)
                {
                    return false;
                }
            }
            guard.take()
        };

        if let Some(mut old) = taken {
            let _ = old.cmd_tx.send("{\"command\":[\"quit\"]}\n".to_string());
            if let Some(kill_tx) = old.kill_tx.take() {
                let _ = kill_tx.send(());
            }
            let current_gen = old.generation;
            let app_clone = app.clone();
            let ui_clone = ui_cfg.clone();
            // Brief 90ms debounce before restoring Mica so back-to-back episode transitions
            // reuse the black host window smoothly without a 1-frame Mica flash.
            tauri::async_runtime::spawn(async move {
                sleep(Duration::from_millis(90)).await;
                let any_active = app_clone
                    .try_state::<crate::AppState>()
                    .and_then(|st| st.embedded_mpv.active.lock().ok().map(|g| g.is_some()))
                    .unwrap_or(false);
                if !any_active && EMBED_GENERATION.load(Ordering::SeqCst) == current_gen {
                    teardown_host_window_and_restore_mica(&app_clone, &ui_clone);
                }
            });
            true
        } else {
            false
        }
    }

    pub fn force_stop_all_blocking(&self, app: &AppHandle, ui_cfg: &UiConfig) {
        let taken = self.active.lock().ok().and_then(|mut g| g.take());
        if let Some(mut old) = taken {
            let _ = old.cmd_tx.send("{\"command\":[\"quit\"]}\n".to_string());
            if let Some(kill_tx) = old.kill_tx.take() {
                let _ = kill_tx.send(());
            }
        }
        teardown_host_window_and_restore_mica(app, ui_cfg);
    }
}

pub struct EmbeddedMpvLaunchContext {
    pub account: Option<ServerAccount>,
    pub global_proxy: Option<String>,
    pub player_cfg: PlayerConfig,
    pub ui_cfg: UiConfig,
    pub local_proxy_port: u16,
    pub local_proxy_capability: String,
    pub app_data_dir: Option<PathBuf>,
}

pub fn build_ipc_command_lines(
    cmd: &EmbeddedMpvCommand,
    has_auth_config: bool,
    local_proxy_port: u16,
    local_proxy_capability: &str,
) -> Result<Vec<String>, String> {
    let mut payloads: Vec<Value> = Vec::with_capacity(2);
    match cmd {
        EmbeddedMpvCommand::SetPause { paused } => {
            payloads.push(json!({ "command": ["set_property", "pause", paused] }));
        }
        EmbeddedMpvCommand::SeekAbsolute { seconds, fast } => {
            let safe_sec = seconds.max(0.0);
            let mode = if *fast { "keyframes" } else { "exact" };
            payloads.push(json!({ "command": ["seek", safe_sec, "absolute", mode] }));
        }
        EmbeddedMpvCommand::SeekRelative { delta } => {
            payloads.push(json!({ "command": ["seek", delta, "relative", "exact"] }));
        }
        EmbeddedMpvCommand::SetVolume { volume, muted } => {
            let pct = (volume * 100.0).clamp(0.0, 100.0);
            payloads.push(json!({ "command": ["set_property", "volume", pct] }));
            payloads.push(json!({ "command": ["set_property", "mute", muted] }));
        }
        EmbeddedMpvCommand::SetSpeed { rate } => {
            let clamped = rate.clamp(0.1, 8.0);
            payloads.push(json!({ "command": ["set_property", "speed", clamped] }));
        }
        EmbeddedMpvCommand::SetAudioTrack { mpv_audio_id } => {
            if *mpv_audio_id > 0 {
                payloads.push(json!({ "command": ["set_property", "aid", mpv_audio_id] }));
            }
        }
        EmbeddedMpvCommand::SetSubtitleTrack {
            mpv_subtitle_id,
            external_url,
        } => {
            if let Some(raw_url) = external_url.as_deref().map(str::trim).filter(|s| !s.is_empty())
            {
                let validated = sanitized_mpv_stream_url(raw_url)?;
                let via_proxy =
                    is_local_proxy_url(&validated, local_proxy_port, local_proxy_capability);
                let final_url = if has_auth_config || via_proxy {
                    strip_auth_query_from_url(&validated)
                } else {
                    validated
                };
                payloads.push(json!({ "command": ["sub-add", final_url, "select"] }));
            } else if let Some(sid) = mpv_subtitle_id.filter(|&id| id > 0) {
                payloads.push(json!({ "command": ["set_property", "sid", sid] }));
            } else {
                payloads.push(json!({ "command": ["set_property", "sid", "no"] }));
            }
        }
        EmbeddedMpvCommand::SetSubtitleStyle { scale, delay_sec } => {
            let clamped_scale = scale.clamp(0.3, 3.0);
            let clamped_delay = delay_sec.clamp(-120.0, 120.0);
            payloads.push(json!({ "command": ["set_property", "sub-scale", clamped_scale] }));
            payloads.push(json!({ "command": ["set_property", "sub-delay", clamped_delay] }));
        }
    }

    Ok(payloads
        .into_iter()
        .map(|v| format!("{}\n", v))
        .collect())
}

pub async fn start_embedded_mpv(
    app: AppHandle,
    manager: Arc<EmbeddedMpvManager>,
    ctx: EmbeddedMpvLaunchContext,
    req: EmbeddedMpvStartRequest,
) -> Result<String, String> {
    let EmbeddedMpvLaunchContext {
        account,
        global_proxy,
        player_cfg,
        ui_cfg,
        local_proxy_port,
        local_proxy_capability,
        app_data_dir,
    } = ctx;

    let mpv_bin = resolve_mpv_binary_for_launch(&player_cfg.mpv_path, app_data_dir.as_deref())
        .ok_or_else(|| {
            "未检测到 mpv.exe！可在「设置 → 播放器」中点击「一键自动下载并配置 MPV」".to_string()
        })?;

    let via_local_proxy =
        is_local_proxy_url(&req.stream_url, local_proxy_port, &local_proxy_capability);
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

    // Stop any previous embedded session immediately without restoring Mica in between.
    let generation = EMBED_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let prev = manager.active.lock().ok().and_then(|mut g| g.take());
    if let Some(mut old) = prev {
        let _ = old.cmd_tx.send("{\"command\":[\"quit\"]}\n".to_string());
        if let Some(kill_tx) = old.kill_tx.take() {
            let _ = kill_tx.send(());
        }
    }

    let wid = prepare_host_window(&app).await?;

    let auth_config_path = if let Some(acc) = account
        .as_ref()
        .filter(|acc| acc.server_type != "demo" && !via_local_proxy)
    {
        match write_mpv_auth_config(&acc.access_token) {
            Ok(path) => Some(path),
            Err(e) => {
                teardown_host_window_and_restore_mica(&app, &ui_cfg);
                return Err(e);
            }
        }
    } else {
        None
    };

    let pipe_name = format!(r"\\.\pipe\tsukimi-embed-mpv-{}", Uuid::new_v4());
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
        .arg(format!("--wid={}", wid))
        .arg(format!("--input-ipc-server={}", pipe_name))
        .arg(format!("--force-media-title={}", req.title))
        .arg("--force-window=immediate")
        .arg("--keep-open=yes")
        .arg("--osc=no")
        .arg("--osd-level=0")
        .arg("--input-default-bindings=no")
        .arg("--input-vo-keyboard=no")
        .arg("--cursor-autohide=no")
        .arg("--resume-playback=no")
        .arg(format!("--start=+{:.3}", req.start_seconds.max(0.0)))
        .arg(format!(
            "--volume={:.0}",
            (req.volume * 100.0).clamp(0.0, 100.0)
        ))
        .arg(format!(
            "--mute={}",
            if req.muted { "yes" } else { "no" }
        ))
        .arg(format!("--speed={:.3}", req.speed.clamp(0.1, 8.0)))
        .arg(format!("--sub-scale={:.3}", req.sub_scale.clamp(0.3, 3.0)))
        .arg(format!(
            "--sub-delay={:.3}",
            req.sub_delay.clamp(-120.0, 120.0)
        ))
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    if let Some(path) = auth_config_path.as_ref() {
        cmd.arg(format!("--include={}", path.to_string_lossy()));
    }
    if !player_cfg.hwdec.trim().is_empty() {
        cmd.arg(format!("--hwdec={}", player_cfg.hwdec.trim()));
    }

    if let Some(aid) = req.mpv_audio_id.filter(|&id| id > 0) {
        cmd.arg(format!("--aid={}", aid));
    } else if !has_user_alang {
        if let Some(alang) = sanitize_lang_list(&player_cfg.default_audio_lang) {
            cmd.arg(format!("--alang={}", alang));
        }
    }

    let ext_sub_clean = req
        .external_subtitle_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if req.disable_subtitles {
        cmd.arg("--sid=no");
    } else if let Some(ext_url) = ext_sub_clean {
        if let Ok(valid_sub) = sanitized_mpv_stream_url(ext_url) {
            let sub_via_proxy =
                is_local_proxy_url(&valid_sub, local_proxy_port, &local_proxy_capability);
            let final_sub = if auth_config_path.is_some() || sub_via_proxy {
                strip_auth_query_from_url(&valid_sub)
            } else {
                valid_sub
            };
            cmd.arg(format!("--sub-file={}", final_sub));
        }
    } else if let Some(sid) = req.mpv_subtitle_id.filter(|&id| id > 0) {
        cmd.arg(format!("--sid={}", sid));
    } else if !has_user_slang {
        if let Some(slang) = sanitize_lang_list(&player_cfg.default_subtitle_lang) {
            cmd.arg(format!("--slang={}", slang));
        }
    }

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

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            if let Some(path) = auth_config_path.as_ref() {
                let _ = fs::remove_file(path);
            }
            teardown_host_window_and_restore_mica(&app, &ui_cfg);
            return Err(format!("启动内嵌 MPV 失败 ({}): {}", mpv_bin, e));
        }
    };

    #[cfg(windows)]
    if let Some(pid) = child.id() {
        attach_pid_to_kill_job(pid);
    }

    let (cmd_tx, mut cmd_rx) = mpsc::unbounded_channel::<String>();
    let (kill_tx, mut kill_rx) = oneshot::channel::<()>();
    let session_token = req.session_token.clone();
    let item_id = req.item_id.clone();

    {
        let mut guard = manager
            .active
            .lock()
            .map_err(|_| "内嵌 MPV 会话锁失败".to_string())?;
        *guard = Some(ActiveEmbeddedSession {
            generation,
            session_token: session_token.clone(),
            cmd_tx,
            kill_tx: Some(kill_tx),
            via_local_proxy,
            has_auth_config: auth_config_path.is_some(),
            local_proxy_port,
            local_proxy_capability,
        });
    }

    let manager_clone = manager.clone();
    let app_clone = app.clone();
    let initial_pos = req.start_seconds.max(0.0);

    tokio::spawn(async move {
        let mut pipe_client = None;
        for _ in 0..50 {
            if kill_rx.try_recv().is_ok() {
                let _ = child.kill().await;
                if let Some(path) = auth_config_path.as_ref() {
                    let _ = fs::remove_file(path);
                }
                return;
            }
            match ClientOptions::new().open(&pipe_name) {
                Ok(client) => {
                    pipe_client = Some(client);
                    break;
                }
                Err(_) => {
                    if let Ok(Some(status)) = child.try_wait() {
                        let _ = app_clone.emit(
                            "mpv-embed-event",
                            EmbeddedMpvStateEvent {
                                session_token: session_token.clone(),
                                item_id: item_id.clone(),
                                position_sec: initial_pos,
                                duration_sec: 0.0,
                                buffered_sec: 0.0,
                                paused: true,
                                buffering: false,
                                video_ready: false,
                                eof_reached: false,
                                ended: true,
                                error: Some(format!("MPV 进程提前退出 ({})", status)),
                            },
                        );
                        break;
                    }
                    sleep(Duration::from_millis(80)).await;
                }
            }
        }

        if let Some(pipe) = pipe_client {
            let (reader, mut writer) = tokio::io::split(pipe);
            let init_observers = concat!(
                "{\"command\":[\"observe_property\",1,\"time-pos\"]}\n",
                "{\"command\":[\"observe_property\",2,\"duration\"]}\n",
                "{\"command\":[\"observe_property\",3,\"pause\"]}\n",
                "{\"command\":[\"observe_property\",4,\"paused-for-cache\"]}\n",
                "{\"command\":[\"observe_property\",5,\"core-idle\"]}\n",
                "{\"command\":[\"observe_property\",6,\"demuxer-cache-time\"]}\n",
                "{\"command\":[\"observe_property\",7,\"eof-reached\"]}\n",
                "{\"command\":[\"observe_property\",8,\"video-params/w\"]}\n"
            );
            let _ = writer.write_all(init_observers.as_bytes()).await;

            let writer_handle = tokio::spawn(async move {
                while let Some(msg) = cmd_rx.recv().await {
                    if writer.write_all(msg.as_bytes()).await.is_err() {
                        break;
                    }
                }
            });

            let mut lines = BufReader::new(reader).lines();
            let mut position_sec = initial_pos;
            let mut duration_sec = 0.0_f64;
            let mut buffered_sec = initial_pos;
            let mut paused = false;
            let mut paused_for_cache = false;
            let mut core_idle = true;
            let mut video_ready = false;
            let mut eof_reached = false;
            let mut last_tick_emit = Instant::now() - Duration::from_secs(1);

            loop {
                tokio::select! {
                    _ = &mut kill_rx => {
                        let _ = child.kill().await;
                        break;
                    }
                    line_res = lines.next_line() => {
                        let Ok(Some(line)) = line_res else {
                            break;
                        };
                        let Ok(val) = serde_json::from_str::<Value>(&line) else {
                            continue;
                        };
                        let event_name = val.get("event").and_then(|v| v.as_str()).unwrap_or("");
                        let mut force_emit = false;
                        let mut fatal_err: Option<String> = None;

                        if event_name == "file-loaded" {
                            video_ready = true;
                            force_emit = true;
                        } else if event_name == "end-file" {
                            let reason = val.get("reason").and_then(|v| v.as_str()).unwrap_or("");
                            if reason == "error" {
                                let detail = val
                                    .get("file_error")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("无法打开或解码此媒体流");
                                fatal_err = Some(format!("MPV 播放错误：{}", detail));
                                force_emit = true;
                            }
                        } else if event_name == "property-change" {
                            let prop = val.get("name").and_then(|v| v.as_str()).unwrap_or("");
                            match prop {
                                "time-pos" => {
                                    if let Some(t) = val.get("data").and_then(|v| v.as_f64()) {
                                        position_sec = t.max(0.0);
                                        if buffered_sec < position_sec {
                                            buffered_sec = position_sec;
                                        }
                                        if !video_ready {
                                            video_ready = true;
                                            force_emit = true;
                                        }
                                    }
                                }
                                "duration" => {
                                    if let Some(d) = val.get("data").and_then(|v| v.as_f64()) {
                                        if d > 0.0 {
                                            duration_sec = d;
                                            force_emit = true;
                                        }
                                    }
                                }
                                "demuxer-cache-time" => {
                                    if let Some(c) = val.get("data").and_then(|v| v.as_f64()) {
                                        buffered_sec = c.max(position_sec);
                                    }
                                }
                                "pause" => {
                                    if let Some(p) = val.get("data").and_then(|v| v.as_bool()) {
                                        if paused != p {
                                            paused = p;
                                            force_emit = true;
                                        }
                                    }
                                }
                                "paused-for-cache" => {
                                    if let Some(b) = val.get("data").and_then(|v| v.as_bool()) {
                                        if paused_for_cache != b {
                                            paused_for_cache = b;
                                            force_emit = true;
                                        }
                                    }
                                }
                                "core-idle" => {
                                    if let Some(idle) = val.get("data").and_then(|v| v.as_bool()) {
                                        if core_idle != idle {
                                            core_idle = idle;
                                            force_emit = true;
                                        }
                                    }
                                }
                                "eof-reached" => {
                                    if let Some(eof) = val.get("data").and_then(|v| v.as_bool()) {
                                        if eof_reached != eof {
                                            eof_reached = eof;
                                            force_emit = true;
                                        }
                                    }
                                }
                                "video-params/w" => {
                                    if val.get("data").and_then(|v| v.as_i64()).unwrap_or(0) > 0 && !video_ready {
                                        video_ready = true;
                                        force_emit = true;
                                    }
                                }
                                _ => {}
                            }
                        }

                        if force_emit || last_tick_emit.elapsed() >= Duration::from_millis(90) {
                            last_tick_emit = Instant::now();
                            let buffering = !eof_reached && (paused_for_cache || (!video_ready && core_idle));
                            let _ = app_clone.emit(
                                "mpv-embed-event",
                                EmbeddedMpvStateEvent {
                                    session_token: session_token.clone(),
                                    item_id: item_id.clone(),
                                    position_sec,
                                    duration_sec,
                                    buffered_sec,
                                    paused: paused || eof_reached,
                                    buffering,
                                    video_ready,
                                    eof_reached,
                                    ended: fatal_err.is_some(),
                                    error: fatal_err,
                                },
                            );
                        }
                    }
                }
            }
            writer_handle.abort();
        } else {
            let _ = app_clone.emit(
                "mpv-embed-event",
                EmbeddedMpvStateEvent {
                    session_token: session_token.clone(),
                    item_id: item_id.clone(),
                    position_sec: initial_pos,
                    duration_sec: 0.0,
                    buffered_sec: 0.0,
                    paused: true,
                    buffering: false,
                    video_ready: false,
                    eof_reached: false,
                    ended: true,
                    error: Some("无法连接内嵌 MPV 控制管道".to_string()),
                },
            );
            let _ = child.kill().await;
        }

        let _ = child.wait().await;
        if let Some(path) = auth_config_path.as_ref() {
            let _ = fs::remove_file(path);
        }

        let still_current = manager_clone
            .active
            .lock()
            .ok()
            .and_then(|mut g| {
                if g.as_ref().map(|s| s.generation) == Some(generation) {
                    g.take()
                } else {
                    None
                }
            })
            .is_some();

        if still_current {
            teardown_host_window_and_restore_mica(&app_clone, &ui_cfg);
        }
    });

    Ok(mpv_bin)
}

pub fn notify_main_window_changed(window: &WebviewWindow) {
    #[cfg(windows)]
    {
        if EMBED_VISIBLE.load(Ordering::SeqCst) {
            if let Ok(hwnd) = window.hwnd() {
                unsafe {
                    win32::sync_mpv_host_geometry(hwnd.0 as isize);
                }
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = window;
    }
}

async fn prepare_host_window(app: &AppHandle) -> Result<i64, String> {
    #[cfg(windows)]
    {
        let (tx, rx) = oneshot::channel::<Result<i64, String>>();
        let app_clone = app.clone();
        app.run_on_main_thread(move || {
            let res = (|| {
                let win = app_clone
                    .get_webview_window("main")
                    .ok_or_else(|| "主窗口不存在".to_string())?;
                let main_hwnd = win
                    .hwnd()
                    .map_err(|e| format!("读取主窗口句柄失败: {}", e))?
                    .0 as isize;
                let _ = win.set_effects(None);
                let host_hwnd = unsafe { win32::activate_host_for_main(main_hwnd)? };
                Ok(host_hwnd as i64)
            })();
            let _ = tx.send(res);
        })
        .map_err(|e| format!("调度主线程创建 MPV 渲染层失败: {}", e))?;

        rx.await
            .map_err(|_| "等待 MPV 渲染层句柄返回失败".to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Err("内嵌 MPV 渲染仅支持 Windows 桌面端".to_string())
    }
}

fn teardown_host_window_and_restore_mica(app: &AppHandle, ui_cfg: &UiConfig) {
    EMBED_VISIBLE.store(false, Ordering::SeqCst);
    #[cfg(windows)]
    {
        let app_clone = app.clone();
        let ui_clone = ui_cfg.clone();
        let _ = app.run_on_main_thread(move || {
            unsafe {
                win32::hide_host_window();
            }
            crate::sync_main_window_appearance(&app_clone, &ui_clone);
        });
    }
    #[cfg(not(windows))]
    {
        let _ = (app, ui_cfg);
    }
}

#[cfg(windows)]
fn attach_pid_to_kill_job(pid: u32) {
    unsafe {
        win32::assign_pid_to_kill_on_close_job(pid);
    }
}

#[cfg(windows)]
mod win32 {
    use super::{EMBED_VISIBLE, PERSISTENT_HOST_HWND, SUBCLASS_INSTALLED};
    use std::ffi::c_void;
    use std::sync::atomic::Ordering;
    use std::sync::OnceLock;

    const WS_POPUP: u32 = 0x8000_0000;
    const WS_CLIPCHILDREN: u32 = 0x0200_0000;
    const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
    const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
    const WS_EX_NOACTIVATE: u32 = 0x0800_0000;

    const CS_HREDRAW: u32 = 0x0002;
    const CS_VREDRAW: u32 = 0x0001;
    const BLACK_BRUSH: i32 = 4;

    const SW_HIDE: i32 = 0;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_SHOWWINDOW: u32 = 0x0040;
    const SWP_NOOWNERZORDER: u32 = 0x0200;

    const WM_MOVE: u32 = 0x0003;
    const WM_SIZE: u32 = 0x0005;
    const WM_ACTIVATE: u32 = 0x0006;
    const WM_SHOWWINDOW: u32 = 0x0018;
    const WM_MOUSEACTIVATE: u32 = 0x0021;
    const WM_WINDOWPOSCHANGED: u32 = 0x0047;
    const WM_NCHITTEST: u32 = 0x0084;
    const WM_DPICHANGED: u32 = 0x02E0;

    const MA_NOACTIVATEANDEAT: isize = 4;
    const HTTRANSPARENT: isize = -1;

    const DWM_BB_ENABLE: u32 = 0x0000_0001;
    const DWM_BB_BLURREGION: u32 = 0x0000_0002;
    const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
    const DWMWA_SYSTEMBACKDROP_TYPE: u32 = 38;
    const DWMWCP_DONOTROUND: u32 = 1;
    const DWMWCP_ROUND: u32 = 2;
    const DWMSBT_NONE: u32 = 1;

    const MONITOR_DEFAULTTONEAREST: u32 = 2;

    const JOB_OBJECT_EXTENDED_LIMIT_CLASS: i32 = 9;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;
    const PROCESS_TERMINATE: u32 = 0x0001;
    const PROCESS_SET_QUOTA: u32 = 0x0100;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Point {
        x: i32,
        y: i32,
    }

    #[repr(C)]
    struct MonitorInfo {
        cb_size: u32,
        rc_monitor: Rect,
        rc_work: Rect,
        dw_flags: u32,
    }

    #[repr(C)]
    struct DwmBlurBehind {
        dw_flags: u32,
        f_enable: i32,
        h_rgn_blur: isize,
        f_transition_on_maximized: i32,
    }

    #[repr(C)]
    struct WndClassExW {
        cb_size: u32,
        style: u32,
        lpfn_wnd_proc: unsafe extern "system" fn(isize, u32, usize, isize) -> isize,
        cb_cls_extra: i32,
        cb_wnd_extra: i32,
        h_instance: isize,
        h_icon: isize,
        h_cursor: isize,
        hbr_background: isize,
        lpsz_menu_name: *const u16,
        lpsz_class_name: *const u16,
        h_icon_sm: isize,
    }

    #[repr(C)]
    #[derive(Default)]
    struct JobBasicLimitInfo {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct IoCounters {
        read_operation_count: u64,
        write_operation_count: u64,
        other_operation_count: u64,
        read_transfer_count: u64,
        write_transfer_count: u64,
        other_transfer_count: u64,
    }

    #[repr(C)]
    #[derive(Default)]
    struct JobExtendedLimitInfo {
        basic: JobBasicLimitInfo,
        io_info: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    type SubclassProc =
        unsafe extern "system" fn(isize, u32, usize, isize, usize, usize) -> isize;

    #[link(name = "User32")]
    extern "system" {
        fn RegisterClassExW(lpwcx: *const WndClassExW) -> u16;
        fn CreateWindowExW(
            dw_ex_style: u32,
            lp_class_name: *const u16,
            lp_window_name: *const u16,
            dw_style: u32,
            x: i32,
            y: i32,
            n_width: i32,
            n_height: i32,
            h_wnd_parent: isize,
            h_menu: isize,
            h_instance: isize,
            lp_param: *const c_void,
        ) -> isize;
        fn DefWindowProcW(hwnd: isize, msg: u32, wparam: usize, lparam: isize) -> isize;
        fn ShowWindow(hwnd: isize, n_cmd_show: i32) -> i32;
        fn IsWindow(hwnd: isize) -> i32;
        fn IsWindowVisible(hwnd: isize) -> i32;
        fn IsIconic(hwnd: isize) -> i32;
        fn IsZoomed(hwnd: isize) -> i32;
        fn GetClientRect(hwnd: isize, lp_rect: *mut Rect) -> i32;
        fn ClientToScreen(hwnd: isize, lp_point: *mut Point) -> i32;
        fn SetWindowPos(
            hwnd: isize,
            hwnd_insert_after: isize,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            u_flags: u32,
        ) -> i32;
        fn MonitorFromWindow(hwnd: isize, dw_flags: u32) -> isize;
        fn GetMonitorInfoW(h_monitor: isize, lpmi: *mut MonitorInfo) -> i32;
    }

    #[link(name = "Gdi32")]
    extern "system" {
        fn GetStockObject(i: i32) -> isize;
        fn CreateRectRgn(x1: i32, y1: i32, x2: i32, y2: i32) -> isize;
        fn DeleteObject(ho: isize) -> i32;
    }

    #[link(name = "Kernel32")]
    extern "system" {
        fn GetModuleHandleW(lp_module_name: *const u16) -> isize;
        fn CreateJobObjectW(lp_job_attributes: *const c_void, lp_name: *const u16) -> isize;
        fn SetInformationJobObject(
            h_job: isize,
            job_object_info_class: i32,
            lp_job_object_info: *const c_void,
            cb_job_object_info_len: u32,
        ) -> i32;
        fn OpenProcess(dw_desired_access: u32, b_inherit_handle: i32, dw_process_id: u32) -> isize;
        fn AssignProcessToJobObject(h_job: isize, h_process: isize) -> i32;
        fn CloseHandle(h_object: isize) -> i32;
    }

    #[link(name = "Dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: isize,
            dw_attribute: u32,
            pv_attribute: *const c_void,
            cb_attribute: u32,
        ) -> i32;
        fn DwmEnableBlurBehindWindow(hwnd: isize, p_blur_behind: *const DwmBlurBehind) -> i32;
    }

    #[link(name = "Comctl32")]
    extern "system" {
        fn SetWindowSubclass(
            hwnd: isize,
            pfn_subclass: SubclassProc,
            u_id_subclass: usize,
            dw_ref_data: usize,
        ) -> i32;
        fn DefSubclassProc(hwnd: isize, u_msg: u32, w_param: usize, l_param: isize) -> isize;
    }

    static CLASS_REGISTERED: OnceLock<()> = OnceLock::new();
    static KILL_JOB_HANDLE: OnceLock<isize> = OnceLock::new();

    unsafe extern "system" fn mpv_host_wnd_proc(
        hwnd: isize,
        msg: u32,
        wparam: usize,
        lparam: isize,
    ) -> isize {
        match msg {
            WM_MOUSEACTIVATE => MA_NOACTIVATEANDEAT,
            WM_NCHITTEST => HTTRANSPARENT,
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    unsafe extern "system" fn main_window_subclass_proc(
        hwnd: isize,
        msg: u32,
        wparam: usize,
        lparam: isize,
        _uid: usize,
        _ref_data: usize,
    ) -> isize {
        let res = DefSubclassProc(hwnd, msg, wparam, lparam);
        if matches!(
            msg,
            WM_WINDOWPOSCHANGED | WM_SIZE | WM_MOVE | WM_ACTIVATE | WM_SHOWWINDOW | WM_DPICHANGED
        ) && EMBED_VISIBLE.load(Ordering::SeqCst)
        {
            sync_mpv_host_geometry(hwnd);
        }
        res
    }

    unsafe fn ensure_dwm_per_pixel_transparency(main_hwnd: isize) {
        let none_backdrop = DWMSBT_NONE;
        let _ = DwmSetWindowAttribute(
            main_hwnd,
            DWMWA_SYSTEMBACKDROP_TYPE,
            &none_backdrop as *const _ as *const c_void,
            std::mem::size_of::<u32>() as u32,
        );
        let rgn = CreateRectRgn(0, 0, -1, -1);
        let bb = DwmBlurBehind {
            dw_flags: DWM_BB_ENABLE | DWM_BB_BLURREGION,
            f_enable: 1,
            h_rgn_blur: rgn,
            f_transition_on_maximized: 0,
        };
        let _ = DwmEnableBlurBehindWindow(main_hwnd, &bb);
        if rgn != 0 {
            let _ = DeleteObject(rgn);
        }
    }

    pub unsafe fn activate_host_for_main(main_hwnd: isize) -> Result<isize, String> {
        let hinstance = GetModuleHandleW(std::ptr::null());
        let class_name: Vec<u16> = "TsukimiEmbeddedMpvHost\0".encode_utf16().collect();

        CLASS_REGISTERED.get_or_init(|| {
            let wc = WndClassExW {
                cb_size: std::mem::size_of::<WndClassExW>() as u32,
                style: CS_HREDRAW | CS_VREDRAW,
                lpfn_wnd_proc: mpv_host_wnd_proc,
                cb_cls_extra: 0,
                cb_wnd_extra: 0,
                h_instance: hinstance,
                h_icon: 0,
                h_cursor: 0,
                hbr_background: GetStockObject(BLACK_BRUSH),
                lpsz_menu_name: std::ptr::null(),
                lpsz_class_name: class_name.as_ptr(),
                h_icon_sm: 0,
            };
            let _ = RegisterClassExW(&wc);
        });

        let mut host_hwnd = PERSISTENT_HOST_HWND.load(Ordering::SeqCst);
        if host_hwnd == 0 || IsWindow(host_hwnd) == 0 {
            let title: Vec<u16> = "Tsukimi MPV Surface\0".encode_utf16().collect();
            host_hwnd = CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                class_name.as_ptr(),
                title.as_ptr(),
                WS_POPUP | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
                0,
                0,
                1,
                1,
                0,
                0,
                hinstance,
                std::ptr::null(),
            );
            if host_hwnd == 0 {
                return Err(format!(
                    "创建内嵌 MPV 视频宿主窗口失败: {}",
                    std::io::Error::last_os_error()
                ));
            }
            PERSISTENT_HOST_HWND.store(host_hwnd, Ordering::SeqCst);
        }

        if !SUBCLASS_INSTALLED.swap(true, Ordering::SeqCst) {
            let _ = SetWindowSubclass(main_hwnd, main_window_subclass_proc, 0x5453_4D50, 0);
        }

        ensure_dwm_per_pixel_transparency(main_hwnd);
        EMBED_VISIBLE.store(true, Ordering::SeqCst);
        sync_mpv_host_geometry(main_hwnd);
        Ok(host_hwnd)
    }

    pub unsafe fn sync_mpv_host_geometry(main_hwnd: isize) {
        let host_hwnd = PERSISTENT_HOST_HWND.load(Ordering::SeqCst);
        if host_hwnd == 0 || IsWindow(host_hwnd) == 0 || IsWindow(main_hwnd) == 0 {
            return;
        }
        if !EMBED_VISIBLE.load(Ordering::SeqCst)
            || IsIconic(main_hwnd) != 0
            || IsWindowVisible(main_hwnd) == 0
        {
            let _ = ShowWindow(host_hwnd, SW_HIDE);
            return;
        }

        let mut rc = Rect::default();
        if GetClientRect(main_hwnd, &mut rc) == 0 {
            return;
        }
        let mut pt = Point {
            x: rc.left,
            y: rc.top,
        };
        let _ = ClientToScreen(main_hwnd, &mut pt);
        let width = (rc.right - rc.left).max(1);
        let height = (rc.bottom - rc.top).max(1);

        let mut is_fullscreen_rect = false;
        let hmon = MonitorFromWindow(main_hwnd, MONITOR_DEFAULTTONEAREST);
        if hmon != 0 {
            let mut mi = MonitorInfo {
                cb_size: std::mem::size_of::<MonitorInfo>() as u32,
                rc_monitor: Rect::default(),
                rc_work: Rect::default(),
                dw_flags: 0,
            };
            if GetMonitorInfoW(hmon, &mut mi) != 0 {
                let mw = mi.rc_monitor.right - mi.rc_monitor.left;
                let mh = mi.rc_monitor.bottom - mi.rc_monitor.top;
                is_fullscreen_rect =
                    pt.x <= mi.rc_monitor.left && pt.y <= mi.rc_monitor.top && width >= mw && height >= mh;
            }
        }

        let corner_pref: u32 = if IsZoomed(main_hwnd) != 0 || is_fullscreen_rect {
            DWMWCP_DONOTROUND
        } else {
            DWMWCP_ROUND
        };
        let _ = DwmSetWindowAttribute(
            host_hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            &corner_pref as *const _ as *const c_void,
            std::mem::size_of::<u32>() as u32,
        );

        let _ = SetWindowPos(
            host_hwnd,
            main_hwnd,
            pt.x,
            pt.y,
            width,
            height,
            SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_SHOWWINDOW,
        );
    }

    pub unsafe fn hide_host_window() {
        let host_hwnd = PERSISTENT_HOST_HWND.load(Ordering::SeqCst);
        if host_hwnd != 0 && IsWindow(host_hwnd) != 0 {
            let _ = ShowWindow(host_hwnd, SW_HIDE);
        }
    }

    pub unsafe fn assign_pid_to_kill_on_close_job(pid: u32) {
        let &job = KILL_JOB_HANDLE.get_or_init(|| {
            let h = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if h != 0 {
                let mut info = JobExtendedLimitInfo::default();
                info.basic.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let _ = SetInformationJobObject(
                    h,
                    JOB_OBJECT_EXTENDED_LIMIT_CLASS,
                    &info as *const _ as *const c_void,
                    std::mem::size_of::<JobExtendedLimitInfo>() as u32,
                );
            }
            h
        });
        if job == 0 {
            return;
        }
        let proc_handle = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
        if proc_handle != 0 {
            let _ = AssignProcessToJobObject(job, proc_handle);
            let _ = CloseHandle(proc_handle);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{build_ipc_command_lines, EmbeddedMpvCommand};
    use serde_json::Value;

    #[test]
    fn serializes_embedded_mpv_ipc_commands_safely() {
        let speed_lines = build_ipc_command_lines(
            &EmbeddedMpvCommand::SetSpeed { rate: 3.0 },
            false,
            18080,
            "cap",
        )
        .unwrap();
        let v: Value = serde_json::from_str(&speed_lines[0]).unwrap();
        assert_eq!(v["command"], serde_json::json!(["set_property", "speed", 3.0]));

        let seek_lines = build_ipc_command_lines(
            &EmbeddedMpvCommand::SeekAbsolute {
                seconds: 123.5,
                fast: false,
            },
            false,
            18080,
            "cap",
        )
        .unwrap();
        let v: Value = serde_json::from_str(&seek_lines[0]).unwrap();
        assert_eq!(
            v["command"],
            serde_json::json!(["seek", 123.5, "absolute", "exact"])
        );

        let sub_lines = build_ipc_command_lines(
            &EmbeddedMpvCommand::SetSubtitleTrack {
                mpv_subtitle_id: None,
                external_url: Some(
                    "http://127.0.0.1:18080/proxy/cap/acc/Videos/item/ms/Subtitles/2/0/Stream.ass?api_key=secret"
                        .to_string(),
                ),
            },
            false,
            18080,
            "cap",
        )
        .unwrap();
        let v: Value = serde_json::from_str(&sub_lines[0]).unwrap();
        assert_eq!(v["command"][0], "sub-add");
        assert!(!v["command"][1].as_str().unwrap().contains("secret"));
    }
}
