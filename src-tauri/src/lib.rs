pub mod client;
pub mod danmaku;
pub mod embedded_mpv;
pub mod mkv_subtitles;
pub mod models;
pub mod mpv;
pub mod mpv_installer;
pub mod proxy_server;
mod secrets;

use client::{
    authenticate_by_name_impl, execute_api_request, probe_server_impl, quick_connect_init_impl,
    quick_connect_poll_impl, upload_item_image_impl, AuthByNameRequest,
};
use danmaku::{fetch_dandan_comments, load_local_danmaku, search_dandan_episodes};
use embedded_mpv::{
    start_embedded_mpv, EmbeddedMpvCommand, EmbeddedMpvLaunchContext, EmbeddedMpvManager,
    EmbeddedMpvStartRequest,
};
use models::{
    AppConfig, DanmakuComment, DanmakuEpisodeMatch, MpvControlAction, MpvInstallResult,
    PlayerAvailability, QuickConnectInitResult, RuntimeInfo, ServerAccount, ServerProbeResult,
    UiConfig,
};
use mpv::{
    detect_players_impl, launch_player_and_sync, send_mpv_ipc_action, ActiveMpvSession,
    ExternalPlayRequest, PlayerLaunchContext,
};
use proxy_server::start_local_proxy_server;
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::window::{Effect, EffectsBuilder};
use tauri::{AppHandle, Emitter, Manager, State, Theme, WindowEvent};

#[cfg(windows)]
fn apply_windows_preferred_app_mode(theme: &str) {
    use std::ffi::c_void;

    #[repr(C)]
    struct OsVersionInfoW {
        os_version_info_size: u32,
        major_version: u32,
        minor_version: u32,
        build_number: u32,
        platform_id: u32,
        csd_version: [u16; 128],
    }

    #[link(name = "ntdll")]
    extern "system" {
        fn RtlGetVersion(version_info: *mut OsVersionInfoW) -> i32;
    }

    #[link(name = "Kernel32")]
    extern "system" {
        fn LoadLibraryA(name: *const u8) -> *mut c_void;
        fn GetProcAddress(module: *mut c_void, proc_name: *const u8) -> *mut c_void;
    }

    unsafe {
        let mut version: OsVersionInfoW = std::mem::zeroed();
        version.os_version_info_size = std::mem::size_of::<OsVersionInfoW>() as u32;
        if RtlGetVersion(&mut version) != 0 || version.build_number < 18362 {
            return;
        }

        let uxtheme = LoadLibraryA(b"uxtheme.dll\0".as_ptr());
        if uxtheme.is_null() {
            return;
        }

        // Ordinal 135 (Win10 1903+): SetPreferredAppMode (1 = AllowDark, 2 = ForceDark, 3 = ForceLight)
        let set_mode_ptr = GetProcAddress(uxtheme, 135usize as *const u8);
        if !set_mode_ptr.is_null() {
            let set_preferred_app_mode: unsafe extern "system" fn(i32) -> i32 =
                std::mem::transmute(set_mode_ptr);
            let preferred_mode = match theme {
                "dark" => 2,
                "light" => 3,
                _ => 1,
            };
            let _ = set_preferred_app_mode(preferred_mode);
        }

        // Ordinal 104: RefreshImmersiveColorPolicyState
        let refresh_ptr = GetProcAddress(uxtheme, 104usize as *const u8);
        if !refresh_ptr.is_null() {
            let refresh_policy: unsafe extern "system" fn() = std::mem::transmute(refresh_ptr);
            refresh_policy();
        }
    }
}

pub(crate) fn sync_main_window_appearance(app: &AppHandle, ui: &UiConfig) {
    #[cfg(windows)]
    apply_windows_preferred_app_mode(&ui.theme);

    let embedded_active = app
        .try_state::<AppState>()
        .map(|s| s.is_embedded_mpv_active())
        .unwrap_or(false);

    if let Some(window) = app.get_webview_window("main") {
        let target_theme = match ui.theme.as_str() {
            "dark" => Some(Theme::Dark),
            "light" => Some(Theme::Light),
            _ => None,
        };
        let _ = window.set_theme(target_theme);

        if embedded_active {
            // Keep DWM backdrop cleared while embedded MPV renders directly behind main window.
            let _ = window.set_effects(None);
        } else if ui.backdrop_blur {
            let effect = match ui.theme.as_str() {
                "dark" => Effect::MicaDark,
                "light" => Effect::MicaLight,
                _ => Effect::Mica,
            };
            let _ = window.set_effects(EffectsBuilder::new().effect(effect).build());
        } else {
            let _ = window.set_effects(None);
        }
    }
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

pub struct AppState {
    pub config: Arc<RwLock<AppConfig>>,
    pub config_path: PathBuf,
    pub proxy_port: Arc<RwLock<u16>>,
    pub proxy_capability: String,
    pub mkv_subtitles: Arc<mkv_subtitles::MkvSubtitleCache>,
    pub active_mpv: Arc<Mutex<Option<ActiveMpvSession>>>,
    pub embedded_mpv: Arc<EmbeddedMpvManager>,
    pub persist_lock: Mutex<()>,
}

impl AppState {
    pub fn app_data_dir(&self) -> Option<PathBuf> {
        self.config_path.parent().map(Path::to_path_buf)
    }

    pub fn is_embedded_mpv_active(&self) -> bool {
        self.embedded_mpv.has_active_session()
    }

    pub(crate) fn update_config<F>(&self, update: F) -> Result<AppConfig, String>
    where
        F: FnOnce(&mut AppConfig),
    {
        let _persist_guard = self
            .persist_lock
            .lock()
            .map_err(|_| "配置保存锁失败".to_string())?;
        let mut config_guard = self
            .config
            .write()
            .map_err(|_| "配置锁写入失败".to_string())?;
        let previous = config_guard.clone();
        update(&mut config_guard);
        let updated = config_guard.clone();

        if let Err(err) = write_config_file(&self.config_path, &updated) {
            *config_guard = previous;
            return Err(err);
        }
        Ok(updated)
    }
}

fn replace_config_atomically(temp_path: &Path, path: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "Kernel32")]
        extern "system" {
            fn MoveFileExW(existing: *const u16, replacement: *const u16, flags: u32) -> i32;
        }
        const MOVEFILE_REPLACE_EXISTING: u32 = 0x1;
        const MOVEFILE_WRITE_THROUGH: u32 = 0x8;
        let existing: Vec<u16> = temp_path.as_os_str().encode_wide().chain(Some(0)).collect();
        let replacement: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        let ok = unsafe {
            MoveFileExW(
                existing.as_ptr(),
                replacement.as_ptr(),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        };
        if ok == 0 {
            return Err(format!(
                "原子替换配置失败: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        fs::rename(temp_path, path).map_err(|e| format!("原子替换配置失败: {}", e))
    }
}

fn write_config_file(path: &Path, config: &AppConfig) -> Result<(), String> {
    let stored = secrets::protect_config(config)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败: {}", e))?;
    }
    let content =
        serde_json::to_vec_pretty(&stored).map_err(|e| format!("序列化配置失败: {}", e))?;
    let temp_path = path.with_extension(format!("json.{}.tmp", uuid::Uuid::new_v4()));
    let backup_path = path.with_extension("json.bak");
    let mut file = fs::File::create(&temp_path).map_err(|e| format!("创建临时配置失败: {}", e))?;
    use std::io::Write;
    if let Err(error) = file.write_all(&content).and_then(|_| file.sync_all()) {
        let _ = fs::remove_file(&temp_path);
        return Err(format!("写入临时配置失败: {}", error));
    }
    drop(file);

    // Back up a protected representation; legacy plaintext secrets never persist in .bak.
    if path.exists() {
        if let Ok(raw) = fs::read_to_string(path) {
            if let Ok(mut previous) = serde_json::from_str::<AppConfig>(&raw) {
                let backup_bytes = if secrets::is_config_protected(&previous) {
                    Some(raw.into_bytes())
                } else if secrets::unprotect_config(&mut previous).is_ok() {
                    secrets::protect_config(&previous)
                        .ok()
                        .and_then(|p| serde_json::to_vec_pretty(&p).ok())
                } else {
                    None
                };
                if let Some(bytes) = backup_bytes {
                    let backup_temp = backup_path
                        .with_extension(format!("json.{}.bak-tmp", uuid::Uuid::new_v4()));
                    if fs::write(&backup_temp, bytes).is_ok() {
                        let _ = fs::remove_file(&backup_path);
                        let _ = fs::rename(&backup_temp, &backup_path);
                    }
                }
            }
        }
    }
    if let Err(error) = replace_config_atomically(&temp_path, path) {
        let _ = fs::remove_file(&temp_path);
        return Err(error);
    }
    Ok(())
}

fn load_config_from_disk(path: &Path) -> Result<AppConfig, String> {
    if !path.exists() {
        let backup_path = path.with_extension("json.bak");
        if backup_path.exists() {
            fs::rename(&backup_path, path)
                .map_err(|e| format!("恢复配置备份失败，备份文件保留: {}", e))?;
        }
    }
    match fs::read_to_string(path) {
        Ok(raw) => {
            let mut config = serde_json::from_str::<AppConfig>(&raw)
                .map_err(|e| format!("配置文件解析失败，保留原文件: {}", e))?;
            let migrated = secrets::unprotect_config(&mut config)?;
            if migrated {
                write_config_file(path, &config)
                    .map_err(|e| format!("旧配置凭证迁移失败，原配置保留: {}", e))?;
            }
            Ok(config)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(AppConfig::default()),
        Err(e) => Err(format!("读取配置文件失败: {}", e)),
    }
}

#[tauri::command]
fn get_runtime_info(state: State<'_, AppState>) -> Result<RuntimeInfo, String> {
    let port = *state
        .proxy_port
        .read()
        .map_err(|_| "读取代理端口锁失败".to_string())?;
    Ok(RuntimeInfo {
        proxy_port: port,
        proxy_capability: state.proxy_capability.clone(),
        platform: std::env::consts::OS.to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
    })
}

#[tauri::command]
fn get_config(state: State<'_, AppState>) -> Result<AppConfig, String> {
    state
        .config
        .read()
        .map(|g| g.clone())
        .map_err(|_| "读取配置失败".to_string())
}

#[tauri::command]
fn save_config(
    app: AppHandle,
    state: State<'_, AppState>,
    config: AppConfig,
) -> Result<AppConfig, String> {
    let updated = state.update_config(|current| *current = config)?;
    sync_main_window_appearance(&app, &updated.ui);
    Ok(updated)
}

#[tauri::command]
async fn probe_server(
    state: State<'_, AppState>,
    server_url: String,
    proxy_url: Option<String>,
    accept_invalid_certs: bool,
) -> Result<ServerProbeResult, String> {
    let (device_id, global_proxy) = {
        let guard = state
            .config
            .read()
            .map_err(|_| "读取配置失败".to_string())?;
        (guard.device_id.clone(), guard.ui.global_proxy_url.clone())
    };
    probe_server_impl(
        &server_url,
        proxy_url.as_deref(),
        global_proxy.as_deref(),
        accept_invalid_certs,
        &device_id,
    )
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn login_account(
    state: State<'_, AppState>,
    server_url: String,
    server_type: Option<String>,
    username: String,
    password: String,
    proxy_url: Option<String>,
    accept_invalid_certs: bool,
    remark: Option<String>,
) -> Result<AppConfig, String> {
    let snapshot = state
        .config
        .read()
        .map_err(|_| "读取配置失败".to_string())?
        .clone();

    let new_account = authenticate_by_name_impl(
        AuthByNameRequest {
            server_url: &server_url,
            server_type_hint: server_type.as_deref(),
            username: &username,
            password: &password,
            proxy_url,
            accept_invalid_certs,
            remark,
        },
        &snapshot,
    )
    .await?;

    state.update_config(|guard| {
        // Replace if same server_url + user_id already exists
        if let Some(existing) = guard
            .accounts
            .iter_mut()
            .find(|a| a.server_url == new_account.server_url && a.user_id == new_account.user_id)
        {
            let keep_id = existing.id.clone();
            *existing = new_account;
            existing.id = keep_id.clone();
            guard.active_account_id = Some(keep_id);
        } else {
            guard.active_account_id = Some(new_account.id.clone());
            guard.accounts.push(new_account);
        }
    })
}

#[tauri::command]
async fn quick_connect_init(
    state: State<'_, AppState>,
    server_url: String,
    proxy_url: Option<String>,
    accept_invalid_certs: bool,
) -> Result<QuickConnectInitResult, String> {
    let snapshot = state
        .config
        .read()
        .map_err(|_| "读取配置失败".to_string())?
        .clone();
    quick_connect_init_impl(
        &server_url,
        proxy_url.as_deref(),
        accept_invalid_certs,
        &snapshot,
    )
    .await
}

#[tauri::command]
async fn quick_connect_poll(
    state: State<'_, AppState>,
    server_url: String,
    secret: String,
    proxy_url: Option<String>,
    accept_invalid_certs: bool,
    remark: Option<String>,
) -> Result<Option<AppConfig>, String> {
    let snapshot = state
        .config
        .read()
        .map_err(|_| "读取配置失败".to_string())?
        .clone();

    let maybe_acc = quick_connect_poll_impl(
        &server_url,
        &secret,
        proxy_url,
        accept_invalid_certs,
        remark,
        &snapshot,
    )
    .await?;

    if let Some(new_account) = maybe_acc {
        state
            .update_config(|guard| {
                if let Some(existing) = guard.accounts.iter_mut().find(|a| {
                    a.server_url == new_account.server_url && a.user_id == new_account.user_id
                }) {
                    let keep_id = existing.id.clone();
                    *existing = new_account;
                    existing.id = keep_id.clone();
                    guard.active_account_id = Some(keep_id);
                } else {
                    guard.active_account_id = Some(new_account.id.clone());
                    guard.accounts.push(new_account);
                }
            })
            .map(Some)
    } else {
        Ok(None)
    }
}

#[tauri::command]
fn upsert_account(state: State<'_, AppState>, account: ServerAccount) -> Result<AppConfig, String> {
    state.update_config(|guard| {
        if let Some(existing) = guard.accounts.iter_mut().find(|a| a.id == account.id) {
            *existing = account;
        } else {
            guard.active_account_id = Some(account.id.clone());
            guard.accounts.push(account);
        }
    })
}

#[tauri::command]
fn remove_account(state: State<'_, AppState>, account_id: String) -> Result<AppConfig, String> {
    state.update_config(|guard| {
        guard.accounts.retain(|a| a.id != account_id);
        if guard.active_account_id.as_deref() == Some(account_id.as_str()) {
            guard.active_account_id = guard.accounts.first().map(|a| a.id.clone());
        }
    })
}

#[tauri::command]
fn set_active_account(
    state: State<'_, AppState>,
    account_id: Option<String>,
) -> Result<AppConfig, String> {
    state.update_config(|guard| guard.active_account_id = account_id)
}

#[tauri::command]
async fn api_request(
    state: State<'_, AppState>,
    account_id: String,
    method: String,
    endpoint: String,
    query: Option<HashMap<String, String>>,
    body: Option<Value>,
) -> Result<Value, String> {
    let (account, device_id, global_proxy) = {
        let guard = state
            .config
            .read()
            .map_err(|_| "读取配置失败".to_string())?;
        let acc = guard
            .accounts
            .iter()
            .find(|a| a.id == account_id)
            .cloned()
            .ok_or_else(|| "未找到当前媒体库账号".to_string())?;
        (
            acc,
            guard.device_id.clone(),
            guard.ui.global_proxy_url.clone(),
        )
    };

    execute_api_request(
        &account,
        &device_id,
        global_proxy.as_deref(),
        &method,
        &endpoint,
        query,
        body,
    )
    .await
}

#[tauri::command]
async fn upload_item_image(
    state: State<'_, AppState>,
    account_id: String,
    item_id: String,
    image_type: String,
    content_type: String,
    base64_data: String,
) -> Result<(), String> {
    let (account, device_id, global_proxy) = {
        let guard = state
            .config
            .read()
            .map_err(|_| "读取配置失败".to_string())?;
        let acc = guard
            .accounts
            .iter()
            .find(|a| a.id == account_id)
            .cloned()
            .ok_or_else(|| "未找到当前媒体库账号".to_string())?;
        (
            acc,
            guard.device_id.clone(),
            guard.ui.global_proxy_url.clone(),
        )
    };

    upload_item_image_impl(
        &account,
        &device_id,
        global_proxy.as_deref(),
        &item_id,
        &image_type,
        &content_type,
        &base64_data,
    )
    .await
}

#[tauri::command]
fn detect_players(state: State<'_, AppState>) -> Result<PlayerAvailability, String> {
    let guard = state
        .config
        .read()
        .map_err(|_| "读取配置失败".to_string())?;
    let app_dir = state.app_data_dir();
    Ok(detect_players_impl(&guard.player, app_dir.as_deref()))
}

#[tauri::command]
async fn install_portable_mpv(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<MpvInstallResult, String> {
    mpv_installer::install_portable_mpv_impl(app, &state).await
}

#[tauri::command]
async fn mpv_embed_start(
    app: AppHandle,
    state: State<'_, AppState>,
    account_id: Option<String>,
    request: EmbeddedMpvStartRequest,
) -> Result<String, String> {
    let (account, global_proxy, player_cfg, ui_cfg) = {
        let guard = state
            .config
            .read()
            .map_err(|_| "读取配置失败".to_string())?;
        let acc = account_id
            .as_ref()
            .and_then(|id| guard.accounts.iter().find(|a| &a.id == id))
            .cloned();
        (
            acc,
            guard.ui.global_proxy_url.clone(),
            guard.player.clone(),
            guard.ui.clone(),
        )
    };
    let local_proxy_port = state.proxy_port.read().map(|g| *g).unwrap_or(0);

    start_embedded_mpv(
        app,
        state.embedded_mpv.clone(),
        EmbeddedMpvLaunchContext {
            account,
            global_proxy,
            player_cfg,
            ui_cfg,
            local_proxy_port,
            local_proxy_capability: state.proxy_capability.clone(),
            app_data_dir: state.app_data_dir(),
        },
        request,
    )
    .await
}

#[tauri::command]
fn mpv_embed_command(
    state: State<'_, AppState>,
    command: EmbeddedMpvCommand,
) -> Result<(), String> {
    state.embedded_mpv.send_command(command)
}

#[tauri::command]
fn mpv_embed_stop(
    app: AppHandle,
    state: State<'_, AppState>,
    session_token: Option<String>,
) -> Result<(), String> {
    let ui_cfg = state
        .config
        .read()
        .map(|g| g.ui.clone())
        .unwrap_or_default();
    state
        .embedded_mpv
        .stop_session(&app, session_token.as_deref(), &ui_cfg);
    Ok(())
}

#[tauri::command]
async fn play_in_external(
    app: AppHandle,
    state: State<'_, AppState>,
    account_id: Option<String>,
    request: ExternalPlayRequest,
) -> Result<String, String> {
    let (account, device_id, global_proxy, player_cfg) = {
        let guard = state
            .config
            .read()
            .map_err(|_| "读取配置失败".to_string())?;
        let acc = account_id
            .as_ref()
            .and_then(|id| guard.accounts.iter().find(|a| &a.id == id))
            .cloned();
        (
            acc,
            guard.device_id.clone(),
            guard.ui.global_proxy_url.clone(),
            guard.player.clone(),
        )
    };

    let local_proxy_port = state.proxy_port.read().map(|g| *g).unwrap_or(0);

    launch_player_and_sync(
        app,
        state.active_mpv.clone(),
        PlayerLaunchContext {
            account,
            device_id,
            global_proxy,
            player_cfg,
            local_proxy_port,
            local_proxy_capability: state.proxy_capability.clone(),
            app_data_dir: state.app_data_dir(),
        },
        request,
    )
    .await
}

#[tauri::command]
async fn control_mpv(state: State<'_, AppState>, action: MpvControlAction) -> Result<(), String> {
    let pipe_name = {
        let guard = state
            .active_mpv
            .lock()
            .map_err(|_| "MPV 状态锁失败".to_string())?;
        guard
            .as_ref()
            .map(|s| s.pipe_name.clone())
            .ok_or_else(|| "当前没有正在运行的 MPV 会话".to_string())?
    };
    send_mpv_ipc_action(&pipe_name, action).await
}

#[tauri::command]
async fn dandan_search(
    state: State<'_, AppState>,
    anime: String,
    episode: Option<String>,
) -> Result<Vec<DanmakuEpisodeMatch>, String> {
    let (danmaku_cfg, global_proxy) = {
        let guard = state
            .config
            .read()
            .map_err(|_| "读取配置失败".to_string())?;
        (guard.danmaku.clone(), guard.ui.global_proxy_url.clone())
    };
    search_dandan_episodes(
        &danmaku_cfg,
        global_proxy.as_deref(),
        &anime,
        episode.as_deref(),
    )
    .await
}

#[tauri::command]
async fn dandan_comments(
    state: State<'_, AppState>,
    episode_id: i64,
) -> Result<Vec<DanmakuComment>, String> {
    let (danmaku_cfg, global_proxy) = {
        let guard = state
            .config
            .read()
            .map_err(|_| "读取配置失败".to_string())?;
        (guard.danmaku.clone(), guard.ui.global_proxy_url.clone())
    };
    fetch_dandan_comments(&danmaku_cfg, global_proxy.as_deref(), episode_id).await
}

#[tauri::command]
fn load_danmaku_file(file_path: String) -> Result<Vec<DanmakuComment>, String> {
    load_local_danmaku(&file_path)
}

#[tauri::command]
fn get_embedded_subtitles(
    state: State<'_, AppState>,
    account_id: String,
    item_id: String,
    media_source_id: String,
    sub_ordinal: usize,
    since_version: Option<u64>,
) -> mkv_subtitles::EmbeddedSubtitleSnapshot {
    state.mkv_subtitles.get_snapshot(
        &account_id,
        &item_id,
        &media_source_id,
        sub_ordinal,
        since_version,
    )
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .on_window_event(|window, event| {
            if window.label() == "main" {
                match event {
                    WindowEvent::Moved(_)
                    | WindowEvent::Resized(_)
                    | WindowEvent::Focused(true) => {
                        if let Some(wv) = window.app_handle().get_webview_window("main") {
                            embedded_mpv::notify_main_window_changed(&wv);
                        }
                    }
                    WindowEvent::CloseRequested { api, .. } => {
                        let close_to_tray = window
                            .app_handle()
                            .try_state::<AppState>()
                            .and_then(|s| s.config.read().ok().map(|c| c.ui.close_to_tray))
                            .unwrap_or(true);
                        if close_to_tray {
                            // Keep the app and media services alive; explicit exit is available in tray menu.
                            api.prevent_close();
                            let _ = window.hide();
                            if let Some(wv) = window.app_handle().get_webview_window("main") {
                                embedded_mpv::notify_main_window_changed(&wv);
                            }
                            let _ = window.app_handle().emit("main-window-hidden", ());
                        } else if let Some(st) = window.app_handle().try_state::<AppState>() {
                            let ui = st.config.read().map(|c| c.ui.clone()).unwrap_or_default();
                            st.embedded_mpv
                                .force_stop_all_blocking(window.app_handle(), &ui);
                        }
                    }
                    _ => {}
                }
            }
        })
        .setup(|app| {
            let show_item = MenuItem::with_id(app, "show", "打开 Tsukimi", true, None::<&str>)?;
            let separator = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出 Tsukimi", true, None::<&str>)?;
            let tray_menu = Menu::with_items(app, &[&show_item, &separator, &quit_item])?;
            let tray_icon = app
                .default_window_icon()
                .cloned()
                .ok_or_else(|| std::io::Error::other("默认窗口图标未配置"))?;

            TrayIconBuilder::with_id("main")
                .icon(tray_icon)
                .tooltip("Tsukimi")
                .menu(&tray_menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "show" => show_main_window(app),
                    "quit" => {
                        if let Some(st) = app.try_state::<AppState>() {
                            let ui = st.config.read().map(|c| c.ui.clone()).unwrap_or_default();
                            st.embedded_mpv.force_stop_all_blocking(app, &ui);
                        }
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if matches!(
                        event,
                        TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        } | TrayIconEvent::DoubleClick {
                            button: MouseButton::Left,
                            ..
                        }
                    ) {
                        show_main_window(tray.app_handle());
                    }
                })
                .build(app)?;

            let app_data_dir = app
                .path()
                .app_config_dir()
                .unwrap_or_else(|_| PathBuf::from("."));
            let config_path = app_data_dir.join("config.json");
            let initial_cfg = load_config_from_disk(&config_path)
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
            sync_main_window_appearance(app.handle(), &initial_cfg.ui);

            let config_arc = Arc::new(RwLock::new(initial_cfg));
            let proxy_capability = uuid::Uuid::new_v4().simple().to_string();
            let mkv_subtitles_arc = Arc::new(mkv_subtitles::MkvSubtitleCache::new());
            let initial_port = start_local_proxy_server(
                config_arc.clone(),
                proxy_capability.clone(),
                mkv_subtitles_arc.clone(),
            )
            .unwrap_or(0);
            let proxy_port_arc = Arc::new(RwLock::new(initial_port));

            app.manage(AppState {
                config: config_arc,
                config_path,
                proxy_port: proxy_port_arc,
                proxy_capability,
                mkv_subtitles: mkv_subtitles_arc,
                active_mpv: Arc::new(Mutex::new(None)),
                embedded_mpv: Arc::new(EmbeddedMpvManager::new()),
                persist_lock: Mutex::new(()),
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_runtime_info,
            get_config,
            save_config,
            probe_server,
            login_account,
            quick_connect_init,
            quick_connect_poll,
            upsert_account,
            remove_account,
            set_active_account,
            api_request,
            upload_item_image,
            detect_players,
            install_portable_mpv,
            mpv_embed_start,
            mpv_embed_command,
            mpv_embed_stop,
            play_in_external,
            control_mpv,
            dandan_search,
            dandan_comments,
            load_danmaku_file,
            get_embedded_subtitles,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Tsukimi for Windows");
}

#[cfg(test)]
mod config_persistence_tests {
    use super::{load_config_from_disk, AppState};
    use crate::models::AppConfig;
    use std::fs;
    use std::path::PathBuf;
    use std::sync::{Arc, Mutex, RwLock};

    fn unique_path(label: &str) -> PathBuf {
        std::env::temp_dir().join(format!("tsukimi-{label}-{}.json", uuid::Uuid::new_v4()))
    }

    #[test]
    fn update_config_rolls_back_memory_when_disk_write_fails() {
        let blocker = unique_path("config-parent-blocker");
        fs::write(&blocker, b"not a directory").unwrap();
        let initial = AppConfig::default();
        let state = AppState {
            config: Arc::new(RwLock::new(initial.clone())),
            config_path: blocker.join("config.json"),
            proxy_port: Arc::new(RwLock::new(0)),
            proxy_capability: String::new(),
            mkv_subtitles: Arc::new(crate::mkv_subtitles::MkvSubtitleCache::new()),
            active_mpv: Arc::new(Mutex::new(None)),
            embedded_mpv: Arc::new(crate::embedded_mpv::EmbeddedMpvManager::new()),
            persist_lock: Mutex::new(()),
        };

        let result = state.update_config(|config| config.device_id = "changed".into());
        assert!(result.is_err());
        assert_eq!(state.config.read().unwrap().device_id, initial.device_id);
        fs::remove_file(blocker).unwrap();
    }

    #[test]
    fn missing_config_recovers_backup_file() {
        let path = unique_path("config-recovery");
        let backup_path = path.with_extension("json.bak");
        let expected = AppConfig {
            device_id: "recovered-device".into(),
            ..AppConfig::default()
        };
        fs::write(&backup_path, serde_json::to_vec_pretty(&expected).unwrap()).unwrap();

        let loaded = load_config_from_disk(&path).expect("backup should recover missing config");
        assert_eq!(loaded.device_id, expected.device_id);
        assert!(path.exists());
        assert!(!backup_path.exists());
        fs::remove_file(path).unwrap();
    }
}

#[cfg(all(test, windows))]
mod config_secret_migration_tests {
    use super::load_config_from_disk;
    use crate::models::{AppConfig, ServerAccount};
    use std::{fs, path::PathBuf};

    #[test]
    fn legacy_plaintext_credentials_are_migrated_on_load() {
        let path: PathBuf = std::env::temp_dir().join(format!(
            "tsukimi-config-migration-{}.json",
            uuid::Uuid::new_v4()
        ));
        let mut legacy = AppConfig::default();
        legacy.accounts.push(ServerAccount {
            id: "account-id".into(),
            name: "account".into(),
            server_url: "http://localhost".into(),
            server_type: "jellyfin".into(),
            username: "user".into(),
            user_id: "user-id".into(),
            access_token: "legacy-access-token".into(),
            avatar_tag: None,
            is_admin: false,
            proxy_url: None,
            accept_invalid_certs: false,
            remark: None,
        });
        legacy.danmaku.app_secret = "legacy-danmaku-secret".into();
        fs::write(&path, serde_json::to_vec_pretty(&legacy).unwrap()).unwrap();

        let loaded = load_config_from_disk(&path).expect("legacy config migrates successfully");
        assert_eq!(loaded.accounts[0].access_token, "legacy-access-token");
        assert_eq!(loaded.danmaku.app_secret, "legacy-danmaku-secret");
        let stored = fs::read_to_string(&path).unwrap();
        assert!(stored.contains("dpapi:v1:"));
        assert!(!stored.contains("legacy-access-token"));
        assert!(!stored.contains("legacy-danmaku-secret"));
        fs::remove_file(path).unwrap();
    }
}
