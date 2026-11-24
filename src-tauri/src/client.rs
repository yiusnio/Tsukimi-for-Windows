use crate::models::{AppConfig, QuickConnectInitResult, ServerAccount, ServerProbeResult};
use reqwest::{Client, Method, Proxy};
use serde_json::{json, Value};
use std::collections::HashMap;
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

pub fn emby_auth_header(device_id: &str, token: Option<&str>) -> String {
    match token {
        Some(t) if !t.is_empty() => format!(
            "MediaBrowser Client=\"Tsukimi for Windows\", Device=\"Windows Desktop\", DeviceId=\"{}\", Version=\"0.1.0\", Token=\"{}\"",
            device_id, t
        ),
        _ => format!(
            "MediaBrowser Client=\"Tsukimi for Windows\", Device=\"Windows Desktop\", DeviceId=\"{}\", Version=\"0.1.0\"",
            device_id
        ),
    }
}

pub fn build_http_client(
    account_proxy: Option<&str>,
    global_proxy: Option<&str>,
    accept_invalid_certs: bool,
    timeout_secs: u64,
) -> Result<Client, String> {
    let mut builder = Client::builder()
        .user_agent("Tsukimi-Windows/0.1.0")
        .danger_accept_invalid_certs(accept_invalid_certs)
        .connect_timeout(Duration::from_secs(12));

    if timeout_secs > 0 {
        builder = builder.timeout(Duration::from_secs(timeout_secs));
    }

    let chosen_proxy = account_proxy
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| global_proxy.map(str::trim).filter(|s| !s.is_empty()));

    if let Some(proxy_str) = chosen_proxy {
        if proxy_str.eq_ignore_ascii_case("none") || proxy_str.eq_ignore_ascii_case("direct") {
            builder = builder.no_proxy();
        } else {
            let proxy = Proxy::all(proxy_str)
                .map_err(|e| format!("代理地址格式无效 ({}): {}", proxy_str, e))?;
            builder = builder.proxy(proxy);
        }
    }

    builder
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {}", e))
}

pub async fn probe_server_impl(
    raw_url: &str,
    proxy_url: Option<&str>,
    global_proxy: Option<&str>,
    accept_invalid_certs: bool,
    device_id: &str,
) -> Result<ServerProbeResult, String> {
    let base = normalize_url(raw_url);
    let client = build_http_client(proxy_url, global_proxy, accept_invalid_certs, 15)?;

    let candidates = vec![
        base.clone(),
        format!("{}/emby", base),
        format!("{}/jellyfin", base),
    ];

    let mut last_err = String::from("无法连接至媒体服务器");
    for candidate in candidates {
        let info_url = format!("{}/System/Info/Public", candidate);
        let resp = client
            .get(&info_url)
            .header("X-Emby-Authorization", emby_auth_header(device_id, None))
            .send()
            .await;

        match resp {
            Ok(r) if r.status().is_success() => {
                if let Ok(val) = r.json::<Value>().await {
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
                        || candidate.ends_with("/emby")
                        || val.get("WanAddress").is_some()
                    {
                        "emby".to_string()
                    } else {
                        "jellyfin".to_string()
                    };

                    return Ok(ServerProbeResult {
                        resolved_url: candidate,
                        server_name,
                        version,
                        server_type,
                        server_id,
                        quick_connect_enabled,
                    });
                }
            }
            Ok(r) => {
                last_err = format!("服务器返回状态码 {}", r.status());
            }
            Err(e) => {
                last_err = format!("连接失败: {}", e);
            }
        }
    }

    Err(last_err)
}

pub async fn authenticate_by_name_impl(
    server_url: &str,
    server_type_hint: Option<&str>,
    username: &str,
    password: &str,
    proxy_url: Option<String>,
    accept_invalid_certs: bool,
    remark: Option<String>,
    config: &AppConfig,
) -> Result<ServerAccount, String> {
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
            "X-Emby-Authorization",
            emby_auth_header(&config.device_id, None),
        )
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("登录请求失败: {}", e))?;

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
    let base = normalize_url(server_url);
    let client = build_http_client(
        proxy_url,
        config.ui.global_proxy_url.as_deref(),
        accept_invalid_certs,
        15,
    )?;
    let url = format!("{}/QuickConnect/Initiate", base);
    let resp = client
        .post(&url)
        .header(
            "X-Emby-Authorization",
            emby_auth_header(&config.device_id, None),
        )
        .send()
        .await
        .map_err(|e| format!("发起 QuickConnect 失败: {}", e))?;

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

    Ok(QuickConnectInitResult { secret, code })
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
        .header(
            "X-Emby-Authorization",
            emby_auth_header(&config.device_id, None),
        )
        .send()
        .await
        .map_err(|e| format!("检查 QuickConnect 状态失败: {}", e))?;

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
            "X-Emby-Authorization",
            emby_auth_header(&config.device_id, None),
        )
        .json(&json!({ "Secret": secret }))
        .send()
        .await
        .map_err(|e| format!("QuickConnect 登录失败: {}", e))?;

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

pub async fn execute_api_request(
    account: &ServerAccount,
    device_id: &str,
    global_proxy: Option<&str>,
    method: &str,
    endpoint: &str,
    query: Option<HashMap<String, String>>,
    body: Option<Value>,
) -> Result<Value, String> {
    let client = build_http_client(
        account.proxy_url.as_deref(),
        global_proxy,
        account.accept_invalid_certs,
        30,
    )?;

    let clean_ep = endpoint.trim_start_matches('/');
    let url = format!("{}/{}", account.server_url.trim_end_matches('/'), clean_ep);

    let req_method = Method::from_bytes(method.to_uppercase().as_bytes())
        .map_err(|e| format!("无效 HTTP 方法 {}: {}", method, e))?;

    let mut req = client
        .request(req_method, &url)
        .header(
            "X-Emby-Authorization",
            emby_auth_header(device_id, Some(&account.access_token)),
        )
        .header("X-Emby-Token", &account.access_token);

    if let Some(q) = query {
        let pairs: Vec<(String, String)> = q.into_iter().collect();
        if !pairs.is_empty() {
            req = req.query(&pairs);
        }
    }

    if let Some(b) = body {
        req = req.json(&b);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("API 请求失败 ({}): {}", clean_ep, e))?;

    let status = resp.status();
    if !status.is_success() {
        let err_body = resp.text().await.unwrap_or_default();
        return Err(format!("服务器错误 ({}): {}", status, err_body));
    }

    if status.as_u16() == 204 {
        return Ok(Value::Null);
    }

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("读取响应失败: {}", e))?;

    if bytes.is_empty() {
        return Ok(Value::Null);
    }

    match serde_json::from_slice::<Value>(&bytes) {
        Ok(val) => Ok(val),
        Err(_) => Ok(Value::String(String::from_utf8_lossy(&bytes).to_string())),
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

    let url = format!(
        "{}/Items/{}/Images/{}",
        account.server_url.trim_end_matches('/'),
        item_id,
        image_type
    );

    // Jellyfin & Emby image upload endpoint expects Base64-encoded image bytes as body with image/* Content-Type
    let clean_b64 = if let Some(idx) = base64_data.find(',') {
        &base64_data[idx + 1..]
    } else {
        base64_data
    };

    let resp = client
        .post(&url)
        .header(
            "X-Emby-Authorization",
            emby_auth_header(device_id, Some(&account.access_token)),
        )
        .header("X-Emby-Token", &account.access_token)
        .header("Content-Type", content_type)
        .body(clean_b64.trim().to_string())
        .send()
        .await
        .map_err(|e| format!("上传图片失败: {}", e))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("上传图片被拒绝 ({}): {}", status, text));
    }

    Ok(())
}
