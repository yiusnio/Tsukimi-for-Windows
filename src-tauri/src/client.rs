use crate::models::{AppConfig, QuickConnectInitResult, ServerAccount, ServerProbeResult};
use futures_util::future::join_all;
use reqwest::{Client, Method, Proxy};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{OnceLock, RwLock};
use std::time::Duration;
use uuid::Uuid;

pub fn normalize_url(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        format!("http://{}", trimmed)
    }
}

pub fn media_auth_header_name(server_type: &str) -> &'static str {
    if server_type.eq_ignore_ascii_case("emby") {
        "X-Emby-Authorization"
    } else {
        "Authorization"
    }
}

pub fn emby_auth_header(device_id: &str, token: Option<&str>) -> String {
    let mut value = format!(
        "MediaBrowser Client=\"Tsukimi for Windows\", Device=\"Windows Desktop\", DeviceId=\"{}\", Version=\"{}\"",
        device_id, env!("CARGO_PKG_VERSION")
    );
    if let Some(t) = token.filter(|t| !t.is_empty()) {
        value.push_str(&format!(", Token=\"{}\"", t));
    }
    value
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct HttpClientCacheKey {
    proxy: Option<String>,
    accept_invalid_certs: bool,
    timeout_secs: u64,
}

fn http_client_pool() -> &'static RwLock<HashMap<HttpClientCacheKey, Client>> {
    static POOL: OnceLock<RwLock<HashMap<HttpClientCacheKey, Client>>> = OnceLock::new();
    POOL.get_or_init(|| RwLock::new(HashMap::new()))
}

pub fn build_http_client(
    account_proxy: Option<&str>,
    global_proxy: Option<&str>,
    accept_invalid_certs: bool,
    timeout_secs: u64,
) -> Result<Client, String> {
    let chosen_proxy = account_proxy
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| global_proxy.map(str::trim).filter(|s| !s.is_empty()))
        .map(str::to_string);

    let cache_key = HttpClientCacheKey {
        proxy: chosen_proxy.clone(),
        accept_invalid_certs,
        timeout_secs,
    };

    if let Ok(guard) = http_client_pool().read() {
        if let Some(existing) = guard.get(&cache_key) {
            return Ok(existing.clone());
        }
    }

    let mut builder = Client::builder()
        .user_agent(concat!("Tsukimi-Windows/", env!("CARGO_PKG_VERSION")))
        .danger_accept_invalid_certs(accept_invalid_certs)
        .connect_timeout(Duration::from_secs(12))
        .pool_idle_timeout(Duration::from_secs(90))
        .tcp_keepalive(Duration::from_secs(30));

    if timeout_secs > 0 {
        builder = builder.timeout(Duration::from_secs(timeout_secs));
    }

    if let Some(ref proxy_str) = chosen_proxy {
        if proxy_str.eq_ignore_ascii_case("none") || proxy_str.eq_ignore_ascii_case("direct") {
            builder = builder.no_proxy();
        } else {
            let proxy = Proxy::all(proxy_str)
                .map_err(|e| format!("代理地址格式无效 ({}): {}", proxy_str, e))?;
            builder = builder.proxy(proxy);
        }
    }

    let client = builder
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {}", e))?;

    if let Ok(mut guard) = http_client_pool().write() {
        if guard.len() >= 32 {
            guard.clear();
        }
        guard.insert(cache_key, client.clone());
    }

    Ok(client)
}

/// reqwest 的错误原文是英文技术串（如 "error sending request for url ..."），
/// 直接弹给用户等于没解释。这里补一句可操作的中文判断，原始错误仍写日志方便排查。
/// 展示与日志都会去掉 query（其中可能带 api_key / token），避免把凭据漏到界面或日志里。
pub(crate) fn net_err(action: &str, target: &str, err: &reqwest::Error) -> String {
    let hint = if err.is_timeout() {
        "连接超时：请检查网络、端口或代理设置"
    } else if err.is_connect() {
        "无法建立连接：请确认地址与端口正确、服务器正在运行，必要时配置代理"
    } else if err.is_decode() {
        "响应无法解析：目标地址可能不是 Jellyfin / Emby 服务"
    } else if err.is_body() || err.is_request() {
        "请求未能发出：请检查服务器地址与代理配置"
    } else {
        "请检查服务器地址、网络与代理设置"
    };
    let display = target.split('?').next().unwrap_or(target);
    // reqwest 的 Display 自带 `for url (…)`，query 里可能带 secret / api_key，
    // 直接打日志等于把凭据写进日志文件；复用响应体的脱敏逻辑再落盘。
    let err_text = redact_sensitive_text_fields(&err.to_string());
    eprintln!("[tsukimi] {action}失败 target={display} error={err_text}");
    format!("{action}失败 — {hint}（{display}）")
}

pub async fn probe_server_impl(
    raw_url: &str,
    proxy_url: Option<&str>,
    global_proxy: Option<&str>,
    accept_invalid_certs: bool,
    device_id: &str,
) -> Result<ServerProbeResult, String> {
    let base = normalize_url(raw_url);
    let client = build_http_client(proxy_url, global_proxy, accept_invalid_certs, 12)?;

    let lower = base.to_ascii_lowercase();
    let candidates = if lower.ends_with("/emby") || lower.ends_with("/jellyfin") {
        vec![base]
    } else {
        vec![
            base.clone(),
            format!("{}/emby", base),
            format!("{}/jellyfin", base),
        ]
    };

    let auth_hdr = emby_auth_header(device_id, None);
    let tasks = candidates.into_iter().map(|candidate| {
        let client = client.clone();
        let auth_hdr = auth_hdr.clone();
        async move {
            let info_url = format!("{}/System/Info/Public", candidate);
            let resp = client
                .get(&info_url)
                .header("X-Emby-Authorization", auth_hdr)
                .send()
                .await
                .map_err(|e| net_err("探测媒体服务器", &info_url, &e))?;

            if !resp.status().is_success() {
                return Err(format!("服务器返回状态码 {} ({})", resp.status(), candidate));
            }
            let val = resp
                .json::<Value>()
                .await
                .map_err(|_| format!("响应无法解析为媒体服务器信息 ({})", candidate))?;

            let server_name = val
                .get("ServerName")
                .and_then(|v| v.as_str())
                .unwrap_or("Media Server")
                .to_string();
            let version = val
                .get("Version")
                .and_then(|v| v.as_str())
                .unwrap_or("Unknown")
                .to_string();
            let server_id = val
                .get("Id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let product = val
                .get("ProductName")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_lowercase();

            // Emby typically omits ProductName or sets "Emby Server"; Jellyfin sets "Jellyfin Server"
            // Also check if /QuickConnect/Enabled exists (Jellyfin feature)
            let qc_url = format!("{}/QuickConnect/Enabled", candidate);
            let mut quick_connect_enabled = false;
            let mut has_jellyfin_qc_endpoint = false;
            if let Ok(qc_resp) = client.get(&qc_url).send().await {
                if qc_resp.status().is_success() {
                    has_jellyfin_qc_endpoint = true;
                    if let Ok(enabled) = qc_resp.json::<bool>().await {
                        quick_connect_enabled = enabled;
                    }
                }
            }

            let server_type = if product.contains("jellyfin") || has_jellyfin_qc_endpoint {
                "jellyfin".to_string()
            } else if product.contains("emby")
                || candidate.to_ascii_lowercase().ends_with("/emby")
                || val.get("WanAddress").is_some()
            {
                "emby".to_string()
            } else {
                "jellyfin".to_string()
            };

            Ok(ServerProbeResult {
                resolved_url: candidate,
                server_name,
                version,
                server_type,
                server_id,
                quick_connect_enabled,
            })
        }
    });

    let results = join_all(tasks).await;
    let mut primary_err: Option<String> = None;
    for res in results {
        match res {
            Ok(probe) => return Ok(probe),
            Err(err) => {
                if primary_err.is_none() {
                    primary_err = Some(err);
                }
            }
        }
    }

    Err(primary_err.unwrap_or_else(|| "无法连接至媒体服务器".to_string()))
}

pub struct AuthByNameRequest<'a> {
    pub server_url: &'a str,
    pub server_type_hint: Option<&'a str>,
    pub username: &'a str,
    pub password: &'a str,
    pub proxy_url: Option<String>,
    pub accept_invalid_certs: bool,
    pub remark: Option<String>,
}

pub async fn authenticate_by_name_impl(
    req: AuthByNameRequest<'_>,
    config: &AppConfig,
) -> Result<ServerAccount, String> {
    let AuthByNameRequest {
        server_url,
        server_type_hint,
        username,
        password,
        proxy_url,
        accept_invalid_certs,
        remark,
    } = req;
    let probe = probe_server_impl(
        server_url,
        proxy_url.as_deref(),
        config.ui.global_proxy_url.as_deref(),
        accept_invalid_certs,
        &config.device_id,
    )
    .await?;

    let client = build_http_client(
        proxy_url.as_deref(),
        config.ui.global_proxy_url.as_deref(),
        accept_invalid_certs,
        20,
    )?;

    let auth_url = format!("{}/Users/AuthenticateByName", probe.resolved_url);
    let body = json!({
        "Username": username,
        "Pw": password,
    });

    let resp = client
        .post(&auth_url)
        .header(
            media_auth_header_name(server_type_hint.unwrap_or(&probe.server_type)),
            emby_auth_header(&config.device_id, None),
        )
        .json(&body)
        .send()
        .await
        .map_err(|e| net_err("登录请求", &auth_url, &e))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let err_text = resp.text().await.unwrap_or_default();
        return Err(format!("认证失败 ({}): {}", status, err_text));
    }

    let auth_json: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析登录响应失败: {}", e))?;

    parse_auth_response_to_account(
        &auth_json,
        &probe.resolved_url,
        &probe.server_name,
        server_type_hint.unwrap_or(&probe.server_type),
        proxy_url,
        accept_invalid_certs,
        remark,
    )
}

pub async fn quick_connect_init_impl(
    server_url: &str,
    proxy_url: Option<&str>,
    accept_invalid_certs: bool,
    config: &AppConfig,
) -> Result<QuickConnectInitResult, String> {
    let probe = probe_server_impl(
        server_url,
        proxy_url,
        config.ui.global_proxy_url.as_deref(),
        accept_invalid_certs,
        &config.device_id,
    )
    .await?;
    let base = probe.resolved_url;
    let client = build_http_client(
        proxy_url,
        config.ui.global_proxy_url.as_deref(),
        accept_invalid_certs,
        15,
    )?;
    let url = format!("{}/QuickConnect/Initiate", base);
    let resp = client
        .post(&url)
        .header("Authorization", emby_auth_header(&config.device_id, None))
        .send()
        .await
        .map_err(|e| net_err("发起 Quick Connect", &url, &e))?;

    if !resp.status().is_success() {
        return Err(format!(
            "服务器不支持或未启用 Quick Connect ({})",
            resp.status()
        ));
    }

    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析 QuickConnect 响应失败: {}", e))?;
    let secret = val
        .get("Secret")
        .and_then(|v| v.as_str())
        .ok_or("缺少 Secret")?
        .to_string();
    let code = val
        .get("Code")
        .and_then(|v| v.as_str())
        .ok_or("缺少 Code")?
        .to_string();

    Ok(QuickConnectInitResult {
        secret,
        code,
        resolved_url: base,
    })
}

pub async fn quick_connect_poll_impl(
    server_url: &str,
    secret: &str,
    proxy_url: Option<String>,
    accept_invalid_certs: bool,
    remark: Option<String>,
    config: &AppConfig,
) -> Result<Option<ServerAccount>, String> {
    let base = normalize_url(server_url);
    let client = build_http_client(
        proxy_url.as_deref(),
        config.ui.global_proxy_url.as_deref(),
        accept_invalid_certs,
        15,
    )?;

    let check_url = format!(
        "{}/QuickConnect/Connect?secret={}",
        base,
        urlencoding::encode(secret)
    );
    let resp = client
        .get(&check_url)
        .header("Authorization", emby_auth_header(&config.device_id, None))
        .send()
        .await
        .map_err(|e| net_err("检查 Quick Connect 状态", &check_url, &e))?;

    if !resp.status().is_success() {
        return Err(format!("QuickConnect 状态异常: {}", resp.status()));
    }

    let check_val: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析状态失败: {}", e))?;
    let authenticated = check_val
        .get("Authenticated")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    if !authenticated {
        return Ok(None);
    }

    let probe = probe_server_impl(
        &base,
        proxy_url.as_deref(),
        config.ui.global_proxy_url.as_deref(),
        accept_invalid_certs,
        &config.device_id,
    )
    .await?;

    let auth_url = format!("{}/Users/AuthenticateWithQuickConnect", probe.resolved_url);
    let auth_resp = client
        .post(&auth_url)
        .header(
            media_auth_header_name(&probe.server_type),
            emby_auth_header(&config.device_id, None),
        )
        .json(&json!({ "Secret": secret }))
        .send()
        .await
        .map_err(|e| net_err("Quick Connect 登录请求", &auth_url, &e))?;

    if !auth_resp.status().is_success() {
        return Err(format!("QuickConnect 换取令牌失败: {}", auth_resp.status()));
    }

    let auth_json: Value = auth_resp
        .json()
        .await
        .map_err(|e| format!("解析令牌失败: {}", e))?;

    let account = parse_auth_response_to_account(
        &auth_json,
        &probe.resolved_url,
        &probe.server_name,
        &probe.server_type,
        proxy_url,
        accept_invalid_certs,
        remark,
    )?;

    Ok(Some(account))
}

fn parse_auth_response_to_account(
    auth_json: &Value,
    resolved_url: &str,
    server_name: &str,
    server_type: &str,
    proxy_url: Option<String>,
    accept_invalid_certs: bool,
    remark: Option<String>,
) -> Result<ServerAccount, String> {
    let access_token = auth_json
        .get("AccessToken")
        .and_then(|v| v.as_str())
        .ok_or("登录响应缺少 AccessToken")?
        .to_string();

    let user = auth_json.get("User").ok_or("登录响应缺少 User 信息")?;
    let user_id = user
        .get("Id")
        .and_then(|v| v.as_str())
        .ok_or("缺少 User.Id")?
        .to_string();
    let username = user
        .get("Name")
        .and_then(|v| v.as_str())
        .unwrap_or("User")
        .to_string();
    let avatar_tag = user
        .get("PrimaryImageTag")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let is_admin = user
        .get("Policy")
        .and_then(|p| p.get("IsAdministrator"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    Ok(ServerAccount {
        id: Uuid::new_v4().to_string(),
        name: server_name.to_string(),
        server_url: resolved_url.to_string(),
        server_type: server_type.to_string(),
        username,
        user_id,
        access_token,
        avatar_tag,
        is_admin,
        proxy_url: proxy_url.filter(|s| !s.trim().is_empty()),
        accept_invalid_certs,
        remark: remark.filter(|s| !s.trim().is_empty()),
    })
}

pub(crate) async fn read_limited_response(
    response: reqwest::Response,
    limit: usize,
) -> Result<Vec<u8>, String> {
    if response
        .content_length()
        .map(|n| n > limit as u64)
        .unwrap_or(false)
    {
        return Err(format!("响应超过 {} 字节限制", limit));
    }
    let mut stream = response.bytes_stream();
    let mut collected = Vec::new();
    use futures_util::StreamExt;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("读取响应失败: {}", e))?;
        if collected.len().saturating_add(chunk.len()) > limit {
            return Err(format!("响应超过 {} 字节限制", limit));
        }
        collected.extend_from_slice(&chunk);
    }
    Ok(collected)
}

const MAX_API_BODY_BYTES: usize = 8 * 1024 * 1024;
const MAX_API_RESPONSE_BYTES: usize = 16 * 1024 * 1024;

fn normalize_api_endpoint(endpoint: &str) -> Result<String, String> {
    const MAX_ENDPOINT_BYTES: usize = 4096;
    const MAX_DECODE_ROUNDS: usize = 3;

    if endpoint.len() > MAX_ENDPOINT_BYTES
        || endpoint.starts_with("//")
        || endpoint.starts_with("\\\\")
        || endpoint.contains('?')
        || endpoint.contains('#')
        || endpoint.contains('\\')
        || endpoint.bytes().any(|byte| byte.is_ascii_control())
    {
        return Err("无效 API 路径".to_string());
    }

    let mut decoded = endpoint.trim_start_matches('/').to_string();
    if decoded.is_empty() {
        return Err("无效 API 路径".to_string());
    }

    for _ in 0..MAX_DECODE_ROUNDS {
        let bytes = decoded.as_bytes();
        let mut index = 0;
        while index < bytes.len() {
            if bytes[index] == b'%' {
                if index + 2 >= bytes.len() {
                    return Err("API 路径包含无效或过深百分号编码".to_string());
                }
                let hex = std::str::from_utf8(&bytes[index + 1..index + 3])
                    .map_err(|_| "API 路径包含无效百分号编码".to_string())?;
                let value = u8::from_str_radix(hex, 16)
                    .map_err(|_| "API 路径包含无效百分号编码".to_string())?;
                if value == b'/' || value == b'\\' || value.is_ascii_control() {
                    return Err("API 路径禁止编码的分隔符或控制字符".to_string());
                }
                index += 3;
            } else {
                index += 1;
            }
        }

        let next = urlencoding::decode(&decoded)
            .map_err(|_| "API 路径包含无效百分号编码".to_string())?
            .into_owned();
        if next == decoded {
            break;
        }
        decoded = next;
        if decoded.contains('?')
            || decoded.contains('#')
            || decoded.contains('\\')
            || decoded.bytes().any(|byte| byte.is_ascii_control())
            || decoded.starts_with('/')
            || is_absolute_endpoint_url(&decoded)
            || decoded.contains("://")
            || decoded
                .split('/')
                .any(|part| part.is_empty() || part == "." || part == "..")
        {
            return Err("API 路径包含禁止的 URL 结构或路径穿越".to_string());
        }
    }

    if decoded.contains('%') {
        return Err("API 路径百分号编码层数超过 3 层".to_string());
    }
    if decoded.starts_with('/')
        || is_absolute_endpoint_url(&decoded)
        || decoded.contains("://")
        || decoded
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
    {
        return Err("无效 API 路径".to_string());
    }
    Ok(decoded)
}

struct CappedJsonWriter {
    bytes: Vec<u8>,
    limit: usize,
}

impl std::io::Write for CappedJsonWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        if self.bytes.len().saturating_add(buf.len()) > self.limit {
            return Err(std::io::Error::other("JSON body limit exceeded"));
        }
        self.bytes.extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn serialize_json_limited(value: &Value) -> Result<Vec<u8>, String> {
    let mut writer = CappedJsonWriter {
        bytes: Vec::new(),
        limit: MAX_API_BODY_BYTES,
    };
    serde_json::to_writer(&mut writer, value)
        .map_err(|_| "API 请求体超过 8 MiB 限制或序列化失败".to_string())?;
    Ok(writer.bytes)
}

fn is_sensitive_error_key(key: &str) -> bool {
    let normalized: String = key
        .chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect();
    ["token", "apikey", "password", "passwd", "secret"]
        .iter()
        .any(|suffix| normalized == *suffix || normalized.ends_with(suffix))
}

fn redact_json_sensitive_fields(value: &mut Value) {
    match value {
        Value::Object(object) => {
            for (key, value) in object.iter_mut() {
                if is_sensitive_error_key(key) {
                    *value = Value::String("[REDACTED]".to_string());
                } else {
                    redact_json_sensitive_fields(value);
                }
            }
        }
        Value::Array(items) => {
            for item in items {
                redact_json_sensitive_fields(item);
            }
        }
        _ => {}
    }
}

fn redact_sensitive_text_fields(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut output = String::with_capacity(text.len());
    let mut index = 0;
    let mut copied_until = 0;

    while index < bytes.len() {
        if !(bytes[index].is_ascii_alphanumeric() || matches!(bytes[index], b'_' | b'-')) {
            index += 1;
            continue;
        }
        if index > 0
            && (bytes[index - 1].is_ascii_alphanumeric() || matches!(bytes[index - 1], b'_' | b'-'))
        {
            index += 1;
            continue;
        }
        let key_start = index;
        while index < bytes.len()
            && (bytes[index].is_ascii_alphanumeric() || matches!(bytes[index], b'_' | b'-'))
        {
            index += 1;
        }
        let key_end = index;
        let key = &text[key_start..key_end];
        if !is_sensitive_error_key(key) {
            continue;
        }

        let mut delimiter = key_end;
        while delimiter < bytes.len() && bytes[delimiter].is_ascii_whitespace() {
            delimiter += 1;
        }
        if delimiter >= bytes.len() || !matches!(bytes[delimiter], b':' | b'=') {
            continue;
        }
        let mut value_start = delimiter + 1;
        while value_start < bytes.len() && bytes[value_start].is_ascii_whitespace() {
            value_start += 1;
        }
        if value_start >= bytes.len() {
            continue;
        }

        let quote = if matches!(bytes[value_start], b'"' | b'\'') {
            let quote = bytes[value_start];
            value_start += 1;
            Some(quote)
        } else {
            None
        };
        let value_end = if let Some(quote) = quote {
            let mut cursor = value_start;
            let mut escaped = false;
            while cursor < bytes.len() {
                if escaped {
                    escaped = false;
                } else if bytes[cursor] == b'\\' {
                    escaped = true;
                } else if bytes[cursor] == quote {
                    break;
                }
                cursor += 1;
            }
            cursor
        } else {
            let mut cursor = value_start;
            while cursor < bytes.len()
                && !bytes[cursor].is_ascii_whitespace()
                && !matches!(bytes[cursor], b',' | b';' | b'&' | b'}' | b']')
            {
                cursor += 1;
            }
            cursor
        };
        if value_end <= value_start {
            continue;
        }

        output.push_str(&text[copied_until..value_start]);
        output.push_str("[REDACTED]");
        copied_until = value_end;
        index = value_end;
    }
    output.push_str(&text[copied_until..]);
    output
}

fn redact_error_text(text: &str, token: &str) -> String {
    let mut redacted = if token.is_empty() {
        text.to_string()
    } else {
        text.replace(token, "[REDACTED]")
    };
    if let Ok(mut json) = serde_json::from_str::<Value>(&redacted) {
        redact_json_sensitive_fields(&mut json);
        redacted =
            serde_json::to_string(&json).unwrap_or_else(|_| "[redacted error body]".to_string());
    }
    redacted = redact_sensitive_text_fields(&redacted);
    redacted.chars().take(4096).collect()
}

fn is_absolute_endpoint_url(path: &str) -> bool {
    let Some((scheme, _)) = path.split_once(':') else {
        return false;
    };
    !scheme.is_empty()
        && scheme.as_bytes()[0].is_ascii_alphabetic()
        && scheme
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'-' | b'.'))
}

fn decode_api_text_bytes(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let units: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let units: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    let body = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    String::from_utf8_lossy(body).to_string()
}

pub async fn execute_api_request(
    account: &ServerAccount,
    device_id: &str,
    global_proxy: Option<&str>,
    method: &str,
    endpoint: &str,
    query: Option<HashMap<String, String>>,
    body: Option<Value>,
) -> Result<Value, String> {
    let method_upper = method.to_ascii_uppercase();
    if !matches!(
        method_upper.as_str(),
        "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE"
    ) {
        return Err("不允许的 HTTP 方法".to_string());
    }
    let clean_ep = normalize_api_endpoint(endpoint)?;
    let is_subtitle_fetch = clean_ep
        .split('/')
        .any(|seg| seg.eq_ignore_ascii_case("Subtitles"));
    let timeout_secs = if is_subtitle_fetch { 90 } else { 30 };

    let client = build_http_client(
        account.proxy_url.as_deref(),
        global_proxy,
        account.accept_invalid_certs,
        timeout_secs,
    )?;

    let serialized_body = body.as_ref().map(serialize_json_limited).transpose()?;
    let url = format!("{}/{}", account.server_url.trim_end_matches('/'), clean_ep);

    let req_method = Method::from_bytes(method_upper.as_bytes())
        .map_err(|e| format!("无效 HTTP 方法 {}: {}", method, e))?;

    let mut req = client
        .request(req_method, &url)
        .header(
            media_auth_header_name(&account.server_type),
            emby_auth_header(device_id, Some(&account.access_token)),
        )
        .header("X-Emby-Token", &account.access_token);

    if let Some(q) = query {
        let pairs: Vec<(String, String)> = q.into_iter().collect();
        if !pairs.is_empty() {
            req = req.query(&pairs);
        }
    }

    if let Some(bytes) = serialized_body {
        req = req
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(bytes);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| net_err("API 请求", &url, &e))?;

    let status = resp.status();
    if !status.is_success() {
        let err_body = read_limited_response(resp, 64 * 1024)
            .await
            .map(|bytes| redact_error_text(&String::from_utf8_lossy(&bytes), &account.access_token))
            .unwrap_or_else(|_| "错误响应正文超出 64 KiB 限制".to_string());
        return Err(format!("服务器错误 ({}): {}", status, err_body));
    }

    if status.as_u16() == 204 {
        return Ok(Value::Null);
    }

    let bytes = read_limited_response(resp, MAX_API_RESPONSE_BYTES).await?;

    if bytes.is_empty() {
        return Ok(Value::Null);
    }

    if is_subtitle_fetch {
        return Ok(Value::String(decode_api_text_bytes(&bytes)));
    }

    match serde_json::from_slice::<Value>(&bytes) {
        Ok(val) => Ok(val),
        Err(_) => Ok(Value::String(decode_api_text_bytes(&bytes))),
    }
}

pub async fn upload_item_image_impl(
    account: &ServerAccount,
    device_id: &str,
    global_proxy: Option<&str>,
    item_id: &str,
    image_type: &str,
    content_type: &str,
    base64_data: &str,
) -> Result<(), String> {
    let client = build_http_client(
        account.proxy_url.as_deref(),
        global_proxy,
        account.accept_invalid_certs,
        45,
    )?;

    const MAX_IMAGE_BYTES: usize = 10 * 1024 * 1024;
    if item_id.is_empty()
        || item_id.len() > 256
        || !item_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("无效媒体项目 ID".to_string());
    }
    if image_type.is_empty()
        || image_type.len() > 32
        || !image_type
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("无效图片类型".to_string());
    }
    let allowed_types = ["image/jpeg", "image/png", "image/webp", "image/gif"];
    let mime = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if !allowed_types.contains(&mime.as_str()) {
        return Err("只接受 JPEG、PNG、WebP 或 GIF 图片".to_string());
    }
    if base64_data.len() > (MAX_IMAGE_BYTES * 4 / 3 + 16) {
        return Err("图片上传超过 10 MiB 限制".to_string());
    }
    let clean_b64 = base64_data
        .split_once(',')
        .map(|(_, payload)| payload)
        .unwrap_or(base64_data)
        .trim();
    let image_bytes = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, clean_b64)
        .map_err(|e| format!("图片 Base64 格式无效: {}", e))?;
    if image_bytes.is_empty() || image_bytes.len() > MAX_IMAGE_BYTES {
        return Err("图片为空或超过 10 MiB 限制".to_string());
    }
    let detected = if image_bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "image/jpeg"
    } else if image_bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if image_bytes.starts_with(b"GIF87a") || image_bytes.starts_with(b"GIF89a") {
        "image/gif"
    } else if image_bytes.len() >= 12
        && &image_bytes[0..4] == b"RIFF"
        && &image_bytes[8..12] == b"WEBP"
    {
        "image/webp"
    } else {
        return Err("上传数据与支持的图片格式不符".to_string());
    };
    if detected != mime {
        return Err("Content-Type 与图片数据格式不匹配".to_string());
    }

    let url = format!(
        "{}/Items/{}/Images/{}",
        account.server_url.trim_end_matches('/'),
        item_id,
        image_type
    );

    let resp = client
        .post(&url)
        .header(
            media_auth_header_name(&account.server_type),
            emby_auth_header(device_id, Some(&account.access_token)),
        )
        .header("X-Emby-Token", &account.access_token)
        .header("Content-Type", mime)
        .body(image_bytes)
        .send()
        .await
        .map_err(|e| format!("上传图片失败: {}", e))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let text = read_limited_response(resp, 64 * 1024)
            .await
            .map(|bytes| redact_error_text(&String::from_utf8_lossy(&bytes), &account.access_token))
            .unwrap_or_else(|_| "错误响应正文超出 64 KiB 限制".to_string());
        return Err(format!("上传图片被拒绝 ({}): {}", status, text));
    }

    Ok(())
}

#[cfg(test)]
mod endpoint_tests {
    use super::normalize_api_endpoint;

    #[test]
    fn media_auth_headers_match_server_protocol() {
        use super::{emby_auth_header, media_auth_header_name};
        assert_eq!(media_auth_header_name("jellyfin"), "Authorization");
        assert_eq!(media_auth_header_name("Emby"), "X-Emby-Authorization");
        let login = emby_auth_header("desktop", None);
        assert!(login.starts_with("MediaBrowser Client=\"Tsukimi for Windows\""));
        assert!(login.contains(env!("CARGO_PKG_VERSION")));
        assert_eq!(emby_auth_header("desktop", Some("")), login);
        assert_eq!(
            emby_auth_header("desktop", Some("fixture")),
            format!("{login}, Token=\"fixture\"")
        );
    }

    #[test]
    fn error_body_redaction_hides_tokens_and_sensitive_fields() {
        use super::redact_error_text;

        let json = redact_error_text(
            r#"{"message":"bad","AccessToken":"secret-a","nested":{"api_key":"secret-b","password":"secret-c"}}"#,
            "known-token",
        );
        for secret in ["secret-a", "secret-b", "secret-c"] {
            assert!(!json.contains(secret));
        }
        assert!(json.contains("[REDACTED]"));

        let text = redact_error_text(
            "token=known-token api_key: 'hidden' password=plain",
            "known-token",
        );
        for secret in ["known-token", "hidden", "plain"] {
            assert!(!text.contains(secret));
        }
    }

    #[test]
    fn net_err_log_hides_quick_connect_secret_and_api_key() {
        use super::redact_sensitive_text_fields;

        // reqwest::Error 的 Display 形如 `error sending request for url (…?secret=…)`。
        // net_err 把整段 Display 写进 stderr，所以 query 里的凭据必须先脱敏再落盘。
        let raw = "error sending request for url (http://127.0.0.1:8096/QuickConnect/Connect?secret=qc-secret-value&api_key=api-token-value)";
        let text = redact_sensitive_text_fields(raw);
        for secret in ["qc-secret-value", "api-token-value"] {
            assert!(!text.contains(secret), "leaked {secret}: {text}");
        }
        assert!(text.contains("[REDACTED]"));
        // 失败动作本身仍要能认出来，脱敏不能把整行吃掉
        assert!(text.contains("error sending request for url"));
    }

    #[test]
    fn endpoint_validation_rejects_encoded_separators_controls_and_deep_encoding() {
        for value in [
            "Items%2fid",
            "Items%252fid",
            "Items%5cid",
            "Items/%00id",
            "Items/%250aid",
            "Items/%3Fname",
            "Items/%23fragment",
            "Items/%252525252e%252525252e/Users",
            "https%3A%2F%2Fevil.example/path",
            "Items/%GG",
        ] {
            assert!(normalize_api_endpoint(value).is_err(), "accepted {value}");
        }
        assert_eq!(
            normalize_api_endpoint("Items/%E4%BD%A0%E5%A5%BD").unwrap(),
            "Items/你好"
        );
    }

    #[test]
    fn endpoint_validation_rejects_url_components_and_traversal() {
        for value in [
            "https://evil.example/path",
            "Items/../Users",
            "Items/%2e%2e/Users",
            "Items/%252e%252e/Users",
            "Items/id?x=1",
            "Items/id#fragment",
            "Items\\\\id",
        ] {
            assert!(normalize_api_endpoint(value).is_err(), "accepted {value}");
        }
        assert_eq!(
            normalize_api_endpoint("/Items/id/PlaybackInfo").unwrap(),
            "Items/id/PlaybackInfo"
        );
    }

    #[test]
    fn subtitle_text_decoder_handles_utf8_and_utf16_boms() {
        use super::decode_api_text_bytes;

        let sample = "[Script Info]\nTitle: 繁體中文 ASS";
        let mut utf8_bom = vec![0xEF, 0xBB, 0xBF];
        utf8_bom.extend_from_slice(sample.as_bytes());
        assert_eq!(decode_api_text_bytes(&utf8_bom), sample);

        let mut utf16_le = vec![0xFF, 0xFE];
        for unit in sample.encode_utf16() {
            utf16_le.extend_from_slice(&unit.to_le_bytes());
        }
        assert_eq!(decode_api_text_bytes(&utf16_le), sample);

        let mut utf16_be = vec![0xFE, 0xFF];
        for unit in sample.encode_utf16() {
            utf16_be.extend_from_slice(&unit.to_be_bytes());
        }
        assert_eq!(decode_api_text_bytes(&utf16_be), sample);
    }
}
