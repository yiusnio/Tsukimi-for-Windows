pub mod client;
pub mod danmaku;
pub mod models;
pub mod mpv;
pub mod proxy_server;

use client::{
    authenticate_by_name_impl, execute_api_request, probe_server_impl, quick_connect_init_impl,
    quick_connect_poll_impl, upload_item_image_impl,
};
use danmaku::{fetch_dandan_comments, load_local_danmaku, search_dandan_episodes};
use models::{
    AppConfig, DanmakuComment, DanmakuEpisodeMatch, PlayerAvailability, QuickConnectInitResult,
    RuntimeInfo, ServerAccount, ServerProbeResult,
};
use mpv::{
    detect_players_impl, launch_player_and_sync, send_mpv_ipc_command, ActiveMpvSession,
    ExternalPlayRequest,
};
use proxy_server::start_local_proxy_server;
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};
use tauri::{AppHandle, Manager, State};

pub struct AppState {
    pub config: Arc<RwLock<AppConfig>>,
    pub config_path: PathBuf,
    pub proxy_port: Arc<RwLock<u16>>,
    pub active_mpv: Arc<Mutex<Option<ActiveMpvSession>>>,
}

impl AppState {
    pub fn persist(&self) -> Result<(), String> {
        let cfg = self
            .config
            .read()
            .map_err(|_| "配置锁读取失败".to_string())?
            .clone();
        if let Some(parent) = self.config_path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败: {}", e))?;
        }
        let content = serde_json::to_string_pretty(&cfg)
            .map_err(|e| format!("序列化配置失败: {}", e))?;
        fs::write(&self.config_path, content).map_err(|e| format!("保存配置失败: {}", e))
    }
}

fn load_config_from_disk(path: &PathBuf) -> AppConfig {
    if let Ok(raw) = fs::read_to_string(path) {
        if let Ok(cfg) = serde_json::from_str::<AppConfig>(&raw) {
            return cfg;
        }
    }
    AppConfig::default()
}

#[tauri::command]
fn get_runtime_info(state: State<'_, AppState>) -> Result<RuntimeInfo, String> {
    let port = *state
        .proxy_port
        .read()
        .map_err(|_| "读取代理端口锁失败".to_string())?;
    Ok(RuntimeInfo {
        proxy_port: port,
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
fn save_config(state: State<'_, AppState>, config: AppConfig) -> Result<AppConfig, String> {
    {
        let mut guard = state
            .config
            .write()
            .map_err(|_| "写入配置失败".to_string())?;
        *guard = config.clone();
    }
    state.persist()?;
    Ok(config)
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
        &server_url,
        server_type.as_deref(),
        &username,
        &password,
        proxy_url,
        accept_invalid_certs,
        remark,
        &snapshot,
    )
    .await?;

    let updated = {
        let mut guard = state
            .config
            .write()
            .map_err(|_| "写入配置失败".to_string())?;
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
        guard.clone()
    };

    state.persist()?;
    Ok(updated)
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
        let updated = {
            let mut guard = state
                .config
                .write()
                .map_err(|_| "写入配置失败".to_string())?;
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
            guard.clone()
        };
        state.persist()?;
        Ok(Some(updated))
    } else {
        Ok(None)
    }
}

#[tauri::command]
fn upsert_account(state: State<'_, AppState>, account: ServerAccount) -> Result<AppConfig, String> {
    let updated = {
        let mut guard = state
            .config
            .write()
            .map_err(|_| "写入配置失败".to_string())?;
        if let Some(existing) = guard.accounts.iter_mut().find(|a| a.id == account.id) {
            *existing = account;
        } else {
            guard.active_account_id = Some(account.id.clone());
            guard.accounts.push(account);
        }
        guard.clone()
    };
    state.persist()?;
    Ok(updated)
}

#[tauri::command]
fn remove_account(state: State<'_, AppState>, account_id: String) -> Result<AppConfig, String> {
    let updated = {
        let mut guard = state
            .config
            .write()
            .map_err(|_| "写入配置失败".to_string())?;
        guard.accounts.retain(|a| a.id != account_id);
        if guard.active_account_id.as_deref() == Some(account_id.as_str()) {
            guard.active_account_id = guard.accounts.first().map(|a| a.id.clone());
        }
        guard.clone()
    };
    state.persist()?;
    Ok(updated)
}

#[tauri::command]
fn set_active_account(
    state: State<'_, AppState>,
    account_id: Option<String>,
) -> Result<AppConfig, String> {
    let updated = {
        let mut guard = state
            .config
            .write()
            .map_err(|_| "写入配置失败".to_string())?;
        guard.active_account_id = account_id;
        guard.clone()
    };
    state.persist()?;
    Ok(updated)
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
        (acc, guard.device_id.clone(), guard.ui.global_proxy_url.clone())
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
        (acc, guard.device_id.clone(), guard.ui.global_proxy_url.clone())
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
    Ok(detect_players_impl(&guard.player))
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

    launch_player_and_sync(
        app,
        state.active_mpv.clone(),
        account,
        device_id,
        global_proxy,
        player_cfg,
        request,
    )
    .await
}

#[tauri::command]
async fn control_mpv(state: State<'_, AppState>, command_json: String) -> Result<(), String> {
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
    send_mpv_ipc_command(&pipe_name, &command_json).await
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_config_dir()
                .unwrap_or_else(|_| PathBuf::from("."));
            let config_path = app_data_dir.join("config.json");
            let initial_cfg = load_config_from_disk(&config_path);

            let config_arc = Arc::new(RwLock::new(initial_cfg));
            let proxy_port_arc = Arc::new(RwLock::new(0_u16));

            let cfg_for_proxy = config_arc.clone();
            let port_for_proxy = proxy_port_arc.clone();
            tauri::async_runtime::spawn(async move {
                if let Ok(port) = start_local_proxy_server(cfg_for_proxy).await {
                    if let Ok(mut w) = port_for_proxy.write() {
                        *w = port;
                    }
                }
            });

            app.manage(AppState {
                config: config_arc,
                config_path,
                proxy_port: proxy_port_arc,
                active_mpv: Arc::new(Mutex::new(None)),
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
            play_in_external,
            control_mpv,
            dandan_search,
            dandan_comments,
            load_danmaku_file,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Tsukimi for Windows");
}
