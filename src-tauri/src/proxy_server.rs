use crate::client::{build_http_client, emby_auth_header};
use crate::models::AppConfig;
use axum::{
    body::Body,
    extract::{Path, Request, State},
    http::{header, HeaderValue, Method, Response, StatusCode},
    routing::any,
    Router,
};
use std::sync::{Arc, RwLock};
use tokio::net::TcpListener;

#[derive(Clone)]
pub struct ProxySharedState {
    pub config: Arc<RwLock<AppConfig>>,
}

pub async fn start_local_proxy_server(config: Arc<RwLock<AppConfig>>) -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("绑定本地流媒体代理端口失败: {}", e))?;

    let port = listener
        .local_addr()
        .map_err(|e| format!("读取本地代理端口失败: {}", e))?
        .port();

    let state = ProxySharedState { config };

    let app = Router::new()
        .route("/proxy/:account_id/*rest", any(handle_proxy_request))
        .with_state(state);

    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    Ok(port)
}

async fn handle_proxy_request(
    State(state): State<ProxySharedState>,
    Path((account_id, rest)): Path<(String, String)>,
    req: Request,
) -> Response<Body> {
    if req.method() == Method::OPTIONS {
        return cors_empty_response(StatusCode::NO_CONTENT);
    }

    let (account, device_id, global_proxy) = {
        let guard = match state.config.read() {
            Ok(g) => g,
            Err(_) => return text_response(StatusCode::INTERNAL_SERVER_ERROR, "Config lock error"),
        };
        let acc = guard.accounts.iter().find(|a| a.id == account_id).cloned();
        (
            acc,
            guard.device_id.clone(),
            guard.ui.global_proxy_url.clone(),
        )
    };

    let account = match account {
        Some(a) => a,
        None => return text_response(StatusCode::NOT_FOUND, "Account not found"),
    };

    let client = match build_http_client(
        account.proxy_url.as_deref(),
        global_proxy.as_deref(),
        account.accept_invalid_certs,
        0, // No total timeout for long video/audio streams!
    ) {
        Ok(c) => c,
        Err(e) => return text_response(StatusCode::BAD_GATEWAY, &e),
    };

    let clean_rest = rest.trim_start_matches('/');
    let mut target_url = format!(
        "{}/{}",
        account.server_url.trim_end_matches('/'),
        clean_rest
    );
    if let Some(q) = req.uri().query() {
        if !q.is_empty() {
            target_url.push('?');
            target_url.push_str(q);
        }
    }

    let method = match reqwest::Method::from_bytes(req.method().as_str().as_bytes()) {
        Ok(m) => m,
        Err(_) => reqwest::Method::GET,
    };

    let mut upstream_req = client
        .request(method, &target_url)
        .header(
            "X-Emby-Authorization",
            emby_auth_header(&device_id, Some(&account.access_token)),
        )
        .header("X-Emby-Token", &account.access_token);

    if let Some(range) = req.headers().get(header::RANGE) {
        if let Ok(r_str) = range.to_str() {
            upstream_req = upstream_req.header("Range", r_str);
        }
    }
    if let Some(accept) = req.headers().get(header::ACCEPT) {
        if let Ok(a_str) = accept.to_str() {
            upstream_req = upstream_req.header("Accept", a_str);
        }
    }

    let upstream_resp = match upstream_req.send().await {
        Ok(r) => r,
        Err(e) => return text_response(StatusCode::BAD_GATEWAY, &format!("Upstream error: {}", e)),
    };

    let status_code =
        StatusCode::from_u16(upstream_resp.status().as_u16()).unwrap_or(StatusCode::OK);
    let content_type = upstream_resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();

    let is_m3u8 = clean_rest.to_lowercase().ends_with(".m3u8")
        || content_type.to_lowercase().contains("mpegurl");

    let mut resp_builder = Response::builder()
        .status(status_code)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
        .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "*")
        .header(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            "Content-Length, Content-Range, Accept-Ranges, Content-Type",
        )
        .header(header::CONTENT_TYPE, &content_type);

    for hdr_name in [
        reqwest::header::CONTENT_RANGE,
        reqwest::header::ACCEPT_RANGES,
        reqwest::header::CACHE_CONTROL,
        reqwest::header::ETAG,
    ] {
        if let Some(val) = upstream_resp.headers().get(&hdr_name) {
            if let Ok(v_str) = val.to_str() {
                if let Ok(hv) = HeaderValue::from_str(v_str) {
                    resp_builder = resp_builder.header(hdr_name.as_str(), hv);
                }
            }
        }
    }

    if is_m3u8 {
        if let Ok(playlist_text) = upstream_resp.text().await {
            let rewritten = rewrite_m3u8_root_paths(&playlist_text, &account_id);
            return resp_builder
                .body(Body::from(rewritten))
                .unwrap_or_else(|_| text_response(StatusCode::INTERNAL_SERVER_ERROR, "Body error"));
        }
        return text_response(StatusCode::BAD_GATEWAY, "Failed to read m3u8");
    }

    if let Some(cl) = upstream_resp
        .headers()
        .get(reqwest::header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
    {
        if let Ok(hv) = HeaderValue::from_str(cl) {
            resp_builder = resp_builder.header(header::CONTENT_LENGTH, hv);
        }
    }

    let stream = upstream_resp.bytes_stream();
    resp_builder
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| text_response(StatusCode::INTERNAL_SERVER_ERROR, "Stream error"))
}

fn rewrite_m3u8_root_paths(playlist: &str, account_id: &str) -> String {
    let prefix = format!("/proxy/{}", account_id);
    playlist
        .lines()
        .map(|line| {
            let trimmed = line.trim();
            if trimmed.starts_with('/') && !trimmed.starts_with("/proxy/") {
                let cleaned = trimmed
                    .strip_prefix("/emby/")
                    .map(|s| format!("/{}", s))
                    .or_else(|| {
                        trimmed
                            .strip_prefix("/jellyfin/")
                            .map(|s| format!("/{}", s))
                    })
                    .unwrap_or_else(|| trimmed.to_string());
                format!("{}{}", prefix, cleaned)
            } else {
                line.to_string()
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn cors_empty_response(status: StatusCode) -> Response<Body> {
    Response::builder()
        .status(status)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
        .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "*")
        .body(Body::empty())
        .unwrap()
}

fn text_response(status: StatusCode, msg: &str) -> Response<Body> {
    Response::builder()
        .status(status)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(Body::from(msg.to_string()))
        .unwrap()
}
