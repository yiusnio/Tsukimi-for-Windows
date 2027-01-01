use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerAccount {
    pub id: String,
    pub name: String,
    pub server_url: String,
    pub server_type: String, // "jellyfin" | "emby" | "demo"
    pub username: String,
    pub user_id: String,
    pub access_token: String,
    pub avatar_tag: Option<String>,
    pub is_admin: bool,
    pub proxy_url: Option<String>,
    pub accept_invalid_certs: bool,
    pub remark: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PlayerConfig {
    pub default_player: String, // "builtin" | "mpv" | "external"
    pub mpv_path: String,
    pub external_player_path: String,
    pub hwdec: String,
    pub mpv_extra_args: String,
    pub prefer_direct_play: bool,
    pub max_streaming_bitrate: Option<u64>,
    pub default_audio_lang: String,
    pub default_subtitle_lang: String,
    pub auto_play_next: bool,
}

impl Default for PlayerConfig {
    fn default() -> Self {
        Self {
            default_player: "builtin".to_string(),
            mpv_path: String::new(),
            external_player_path: String::new(),
            hwdec: "auto-safe".to_string(),
            mpv_extra_args: String::new(),
            prefer_direct_play: true,
            max_streaming_bitrate: None,
            default_audio_lang: "chi,zho,jpn,eng".to_string(),
            default_subtitle_lang: "chi,zho,chs".to_string(),
            auto_play_next: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DanmakuConfig {
    pub enabled: bool,
    pub api_base_url: String,
    pub app_id: String,
    pub app_secret: String,
    pub opacity: f64,
    pub font_size: u32,
    pub speed: f64,
    pub display_area: f64,
    pub block_top: bool,
    pub block_bottom: bool,
    pub block_color: bool,
    pub block_keywords: Vec<String>,
    pub auto_match: bool,
}

impl Default for DanmakuConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            api_base_url: "https://api.dandanplay.net".to_string(),
            app_id: String::new(),
            app_secret: String::new(),
            opacity: 0.85,
            font_size: 24,
            speed: 1.0,
            display_area: 0.75,
            block_top: false,
            block_bottom: false,
            block_color: false,
            block_keywords: Vec::new(),
            auto_match: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct UiConfig {
    pub theme: String,
    pub accent_color: String,
    pub poster_density: String,
    pub backdrop_blur: bool,
    pub close_to_tray: bool,
    pub global_proxy_url: Option<String>,
}

impl Default for UiConfig {
    fn default() -> Self {
        Self {
            theme: "dark".to_string(),
            accent_color: "#7aa2f7".to_string(),
            poster_density: "comfortable".to_string(),
            backdrop_blur: true,
            close_to_tray: true,
            global_proxy_url: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    pub device_id: String,
    pub active_account_id: Option<String>,
    pub accounts: Vec<ServerAccount>,
    #[serde(default)]
    pub player: PlayerConfig,
    #[serde(default)]
    pub danmaku: DanmakuConfig,
    #[serde(default)]
    pub ui: UiConfig,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            device_id: Uuid::new_v4().to_string(),
            active_account_id: None,
            accounts: Vec::new(),
            player: PlayerConfig::default(),
            danmaku: DanmakuConfig::default(),
            ui: UiConfig::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerProbeResult {
    pub resolved_url: String,
    pub server_name: String,
    pub version: String,
    pub server_type: String, // "jellyfin" | "emby"
    pub server_id: String,
    pub quick_connect_enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickConnectInitResult {
    pub secret: String,
    pub code: String,
    pub resolved_url: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MpvControlAction {
    TogglePause,
    Pause,
    Play,
    Quit,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DanmakuComment {
    pub time: f64,
    pub mode: u8, // 1 = scroll, 4 = bottom, 5 = top
    pub font_size: u8,
    pub color: u32,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DanmakuEpisodeMatch {
    pub anime_id: i64,
    pub anime_title: String,
    pub episode_id: i64,
    pub episode_title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerAvailability {
    pub mpv_found: bool,
    pub mpv_resolved_path: Option<String>,
    #[serde(default)]
    pub mpv_configured_invalid: bool,
    #[serde(default)]
    pub managed_mpv_path: Option<String>,
    pub external_found: bool,
    pub external_resolved_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MpvInstallProgressEvent {
    pub phase: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub progress: u8,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MpvInstallResult {
    pub config: AppConfig,
    pub availability: PlayerAvailability,
    pub version_tag: String,
    pub installed_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInfo {
    pub proxy_port: u16,
    pub proxy_capability: String,
    pub platform: String,
    pub version: String,
}
