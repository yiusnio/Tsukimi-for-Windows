use crate::client::{build_http_client, emby_auth_header};
use crate::mkv_subtitles::{
    parse_content_range_start, parse_request_range_start, MkvStreamKey, MkvStreamParser,
    MkvSubtitleCache,
};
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
    pub capability: String,
    pub port: u16,
    pub mkv_subtitles: Arc<MkvSubtitleCache>,
}

pub fn start_local_proxy_server(
    config: Arc<RwLock<AppConfig>>,
    capability: String,
    mkv_subtitles: Arc<MkvSubtitleCache>,
) -> Result<u16, String> {
    let std_listener = std::net::TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("绑定本地流媒体代理端口失败: {}", e))?;
    std_listener
        .set_nonblocking(true)
        .map_err(|e| format!("设置本地代理非阻塞模式失败: {}", e))?;

    let port = std_listener
        .local_addr()
        .map_err(|e| format!("读取本地代理端口失败: {}", e))?
        .port();

    let state = ProxySharedState {
        config,
        capability,
        port,
        mkv_subtitles,
    };

    let app = Router::new()
        .route(
            "/proxy/:capability/:account_id/*rest",
            any(handle_proxy_request),
        )
        .with_state(state);

    tauri::async_runtime::spawn(async move {
        if let Ok(listener) = TcpListener::from_std(std_listener) {
            let _ = axum::serve(listener, app).await;
        }
    });

    Ok(port)
}

/// Returns true when `raw_url` targets this process's local loopback media proxy.
pub fn is_local_proxy_url(raw_url: &str, proxy_port: u16, capability: &str) -> bool {
    if proxy_port == 0 || capability.is_empty() {
        return false;
    }
    let Ok(parsed) = reqwest::Url::parse(raw_url) else {
        return false;
    };
    if parsed.scheme() != "http"
        || !matches!(parsed.host_str(), Some("127.0.0.1" | "localhost"))
        || parsed.port() != Some(proxy_port)
    {
        return false;
    }
    let expected_prefix = format!("/proxy/{}/", capability);
    parsed.path().starts_with(&expected_prefix)
}

async fn handle_proxy_request(
    State(state): State<ProxySharedState>,
    Path((capability, account_id, rest)): Path<(String, String, String)>,
    req: Request,
) -> Response<Body> {
    if !constant_time_eq(capability.as_bytes(), state.capability.as_bytes()) {
        return text_response(StatusCode::NOT_FOUND, "Not found");
    }
    let expected_host = format!("127.0.0.1:{}", state.port);
    let localhost_host = format!("localhost:{}", state.port);
    let host = req
        .headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok());
    if host != Some(expected_host.as_str()) && host != Some(localhost_host.as_str()) {
        return text_response(StatusCode::FORBIDDEN, "Host not allowed");
    }
    let origin = req
        .headers()
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if !origin.is_empty() && !is_allowed_origin(origin) {
        return text_response(StatusCode::FORBIDDEN, "Origin not allowed");
    }
    if req.method() == Method::OPTIONS {
        if origin.is_empty() {
            return text_response(StatusCode::FORBIDDEN, "Origin required for preflight");
        }
        return cors_empty_response(StatusCode::NO_CONTENT, origin);
    }
    if req.method() != Method::GET && req.method() != Method::HEAD {
        return cors_text_response(StatusCode::METHOD_NOT_ALLOWED, "Method not allowed", origin);
    }

    let raw_rest = rest.trim_start_matches('/');
    let clean_rest = match normalize_proxy_path(raw_rest) {
        Some(path) if is_allowed_proxy_endpoint(&path) => path,
        _ => return cors_text_response(StatusCode::BAD_REQUEST, "Invalid proxy path", origin),
    };

    let (account, device_id, global_proxy) = {
        let guard = match state.config.read() {
            Ok(g) => g,
            Err(_) => {
                return cors_text_response(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Config lock error",
                    origin,
                )
            }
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
        None => return cors_text_response(StatusCode::NOT_FOUND, "Account not found", origin),
    };

    let client = match build_http_client(
        account.proxy_url.as_deref(),
        global_proxy.as_deref(),
        account.accept_invalid_certs,
        0, // No total timeout for long video/audio streams!
    ) {
        Ok(c) => c,
        Err(e) => return cors_text_response(StatusCode::BAD_GATEWAY, &e, origin),
    };

    let request_query = req.uri().query().map(str::to_string);
    let request_range_header = req
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    let mut target_url = format!(
        "{}/{}",
        account.server_url.trim_end_matches('/'),
        clean_rest
    );
    if let Some(q) = request_query.as_deref() {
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
            crate::client::media_auth_header_name(&account.server_type),
            emby_auth_header(&device_id, Some(&account.access_token)),
        )
        .header("X-Emby-Token", &account.access_token);

    for passthrough_hdr in [
        header::RANGE,
        header::ACCEPT,
        header::IF_NONE_MATCH,
        header::IF_MODIFIED_SINCE,
        header::IF_RANGE,
    ] {
        if let Some(val) = req.headers().get(&passthrough_hdr) {
            if let Ok(v_str) = val.to_str() {
                upstream_req = upstream_req.header(passthrough_hdr.as_str(), v_str);
            }
        }
    }

    let upstream_resp = match upstream_req.send().await {
        Ok(r) => r,
        Err(e) => {
            return cors_text_response(
                StatusCode::BAD_GATEWAY,
                &format!("Upstream error: {}", e),
                origin,
            )
        }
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

    let mut resp_builder = Response::builder().status(status_code);
    if !origin.is_empty() {
        resp_builder = resp_builder
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin)
            .header(header::VARY, "Origin");
    }
    resp_builder = resp_builder
        .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
        .header(
            header::ACCESS_CONTROL_ALLOW_HEADERS,
            "Range, Accept, Content-Type, If-None-Match, If-Modified-Since, If-Range",
        )
        .header(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            "Content-Length, Content-Range, Accept-Ranges, Content-Type, ETag, Last-Modified",
        )
        .header(header::CONTENT_TYPE, &content_type);

    for hdr_name in [
        reqwest::header::CONTENT_RANGE,
        reqwest::header::ACCEPT_RANGES,
        reqwest::header::CACHE_CONTROL,
        reqwest::header::ETAG,
        reqwest::header::LAST_MODIFIED,
    ] {
        if let Some(val) = upstream_resp.headers().get(&hdr_name) {
            if let Ok(v_str) = val.to_str() {
                if let Ok(hv) = HeaderValue::from_str(v_str) {
                    resp_builder = resp_builder.header(hdr_name.as_str(), hv);
                }
            }
        }
    }

    if status_code == StatusCode::NOT_MODIFIED || req.method() == Method::HEAD {
        return resp_builder
            .body(Body::empty())
            .unwrap_or_else(|_| {
                cors_text_response(StatusCode::INTERNAL_SERVER_ERROR, "Body error", origin)
            });
    }

    if is_m3u8 {
        const MAX_PLAYLIST_BYTES: usize = 4 * 1024 * 1024;
        if upstream_resp
            .content_length()
            .map(|n| n > MAX_PLAYLIST_BYTES as u64)
            .unwrap_or(false)
        {
            return cors_text_response(StatusCode::BAD_GATEWAY, "Playlist too large", origin);
        }
        let mut stream = upstream_resp.bytes_stream();
        let mut bytes = Vec::new();
        use futures_util::StreamExt;
        while let Some(chunk) = stream.next().await {
            let chunk = match chunk {
                Ok(value) => value,
                Err(_) => {
                    return cors_text_response(
                        StatusCode::BAD_GATEWAY,
                        "Failed to read m3u8",
                        origin,
                    )
                }
            };
            if bytes.len().saturating_add(chunk.len()) > MAX_PLAYLIST_BYTES {
                return cors_text_response(StatusCode::BAD_GATEWAY, "Playlist too large", origin);
            }
            bytes.extend_from_slice(&chunk);
        }
        if let Ok(playlist_text) = String::from_utf8(bytes) {
            let rewritten = rewrite_m3u8_uris(
                &playlist_text,
                &state.capability,
                &account_id,
                &clean_rest,
                &account.server_url,
            );
            return resp_builder
                .body(Body::from(rewritten))
                .unwrap_or_else(|_| {
                    cors_text_response(StatusCode::INTERNAL_SERVER_ERROR, "Body error", origin)
                });
        }
        return cors_text_response(StatusCode::BAD_GATEWAY, "Invalid m3u8 encoding", origin);
    }

    let upstream_content_range = upstream_resp
        .headers()
        .get(reqwest::header::CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    if let Some(cl) = upstream_resp
        .headers()
        .get(reqwest::header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
    {
        if let Ok(hv) = HeaderValue::from_str(cl) {
            resp_builder = resp_builder.header(header::CONTENT_LENGTH, hv);
        }
    }

    if matches!(status_code, StatusCode::OK | StatusCode::PARTIAL_CONTENT) {
        if let Some((mkv_key, range_start)) = resolve_mkv_tap_target(
            &account_id,
            &clean_rest,
            request_query.as_deref(),
            &content_type,
            status_code,
            upstream_content_range.as_deref(),
            request_range_header.as_deref(),
        ) {
            if range_start > 0 && state.mkv_subtitles.should_start_header_prefetch(&mkv_key) {
                let prefetch_client = client.clone();
                let prefetch_url = target_url.clone();
                let auth_hdr_name = crate::client::media_auth_header_name(&account.server_type);
                let auth_hdr_val = emby_auth_header(&device_id, Some(&account.access_token));
                let token_val = account.access_token.clone();
                let prefetch_cache = state.mkv_subtitles.clone();
                let prefetch_key = mkv_key.clone();
                tokio::spawn(async move {
                    const HEADER_PREFETCH_BYTES: usize = 512 * 1024;
                    let req = prefetch_client
                        .get(&prefetch_url)
                        .header(auth_hdr_name, auth_hdr_val)
                        .header("X-Emby-Token", token_val)
                        .header(reqwest::header::RANGE, "bytes=0-524287");
                    let Ok(resp) = req.send().await else {
                        return;
                    };
                    let code = resp.status();
                    if code != reqwest::StatusCode::OK
                        && code != reqwest::StatusCode::PARTIAL_CONTENT
                    {
                        return;
                    }
                    if code == reqwest::StatusCode::PARTIAL_CONTENT {
                        let starts_at_zero = resp
                            .headers()
                            .get(reqwest::header::CONTENT_RANGE)
                            .and_then(|v| v.to_str().ok())
                            .and_then(parse_content_range_start)
                            == Some(0);
                        if !starts_at_zero {
                            return;
                        }
                    }
                    let mut parser = MkvStreamParser::new(prefetch_cache, prefetch_key, 0);
                    let mut byte_stream = resp.bytes_stream();
                    let mut total = 0usize;
                    use futures_util::StreamExt;
                    while let Some(Ok(chunk)) = byte_stream.next().await {
                        let rem = HEADER_PREFETCH_BYTES.saturating_sub(total);
                        if rem == 0 {
                            break;
                        }
                        let slice = &chunk[..chunk.len().min(rem)];
                        parser.push_chunk(slice);
                        total += slice.len();
                        if total >= HEADER_PREFETCH_BYTES {
                            break;
                        }
                    }
                });
            }

            let mut parser =
                MkvStreamParser::new(state.mkv_subtitles.clone(), mkv_key, range_start);
            use futures_util::StreamExt;
            let tapped_stream = upstream_resp.bytes_stream().inspect(move |res| {
                if let Ok(bytes) = res {
                    parser.push_chunk(bytes);
                }
            });
            return resp_builder
                .body(Body::from_stream(tapped_stream))
                .unwrap_or_else(|_| {
                    cors_text_response(StatusCode::INTERNAL_SERVER_ERROR, "Stream error", origin)
                });
        }
    }

    let stream = upstream_resp.bytes_stream();
    resp_builder
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| {
            cors_text_response(StatusCode::INTERNAL_SERVER_ERROR, "Stream error", origin)
        })
}

fn resolve_mkv_tap_target(
    account_id: &str,
    clean_rest: &str,
    query: Option<&str>,
    content_type: &str,
    status_code: StatusCode,
    upstream_content_range: Option<&str>,
    request_range: Option<&str>,
) -> Option<(MkvStreamKey, u64)> {
    let segments: Vec<&str> = clean_rest.split('/').collect();
    if segments.is_empty() || !segments[0].eq_ignore_ascii_case("videos") {
        return None;
    }
    let (item_id, path_source_id, endpoint) = match segments.as_slice() {
        [_, item_id, endpoint] => (*item_id, None, *endpoint),
        [_, item_id, source_id, endpoint] => (*item_id, Some(*source_id), *endpoint),
        _ => return None,
    };

    let ep_lower = endpoint.to_ascii_lowercase();
    let ct_lower = content_type.to_ascii_lowercase();
    let is_mkv_ext = ep_lower == "stream.mkv" || ep_lower == "stream.webm";
    let is_mkv_mime = ct_lower.contains("matroska") || ct_lower.contains("webm");
    let is_bare_stream = ep_lower == "stream";

    if !is_mkv_ext && !is_mkv_mime && !is_bare_stream {
        return None;
    }

    let range_start = if status_code == StatusCode::OK {
        0
    } else if let Some(cr) = upstream_content_range {
        parse_content_range_start(cr)?
    } else if let Some(rr) = request_range {
        parse_request_range_start(rr)?
    } else {
        return None;
    };

    // Bare `/Videos/{id}/stream` without extension or matroska mime is only inspected from offset 0
    // where EBML magic bytes `1A 45 DF A3` can be verified before scanning.
    if is_bare_stream && !is_mkv_mime && range_start > 0 {
        return None;
    }

    let mut media_source_id: Option<String> = None;
    if let Some(q) = query {
        let mut url = reqwest::Url::parse("http://localhost/").ok()?;
        url.set_query(Some(q));
        for (k, v) in url.query_pairs() {
            if k.eq_ignore_ascii_case("mediasourceid") && !v.is_empty() {
                media_source_id = Some(v.into_owned());
                break;
            }
        }
    }
    let ms_id = media_source_id
        .or_else(|| path_source_id.map(str::to_string))
        .unwrap_or_else(|| item_id.to_string());

    Some((MkvStreamKey::new(account_id, item_id, ms_id), range_start))
}

fn is_allowed_origin(origin: &str) -> bool {
    matches!(
        origin,
        "tauri://localhost"
            | "http://tauri.localhost"
            | "https://tauri.localhost"
            | "http://localhost:1420"
    )
}

fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    left.iter()
        .zip(right)
        .fold(0_u8, |diff, (a, b)| diff | (a ^ b))
        == 0
}

fn normalize_proxy_path(path: &str) -> Option<String> {
    if path.is_empty() || path.starts_with('/') || path.starts_with('\\') || path.len() > 4096 {
        return None;
    }
    let mut decoded = path.to_string();
    for _ in 0..4 {
        if decoded.contains('\\')
            || decoded.contains("://")
            || decoded.bytes().any(|byte| byte.is_ascii_control())
            || decoded.split('/').any(|part| part == "." || part == "..")
        {
            return None;
        }
        let next = urlencoding::decode(&decoded).ok()?.into_owned();
        if next == decoded {
            return Some(decoded);
        }
        decoded = next;
    }
    // Reject excessive encoding depth rather than passing it upstream for another decode.
    if decoded.contains('%')
        || decoded.contains('\\')
        || decoded.contains("://")
        || decoded.bytes().any(|byte| byte.is_ascii_control())
        || decoded.split('/').any(|part| part == "." || part == "..")
    {
        None
    } else {
        Some(decoded)
    }
}

#[cfg(test)]
fn is_safe_proxy_path(path: &str) -> bool {
    normalize_proxy_path(path).is_some()
}

fn is_safe_identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

fn is_safe_resource_segment(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 255
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
        && value != "."
        && value != ".."
}

fn is_decimal_index(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit())
}

fn has_media_extension(value: &str, extensions: &[&str]) -> bool {
    value
        .rsplit_once('.')
        .map(|(_, extension)| extensions.contains(&extension.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

fn is_subtitle_stream(value: &str) -> bool {
    value.strip_prefix("Stream.").is_some_and(|ext| {
        matches!(
            ext.to_ascii_lowercase().as_str(),
            "ass" | "srt" | "ssa" | "sub" | "ttml" | "vtt" | "xml"
        )
    })
}

fn is_allowed_proxy_endpoint(path: &str) -> bool {
    const MEDIA_EXTENSIONS: &[&str] = &[
        "3gp", "aac", "ac3", "alac", "ass", "avi", "bin", "flac", "flv", "key", "m2ts", "m4a",
        "m4s", "m4v", "mkv", "mov", "mp3", "mp4", "m3u8", "mpeg", "mpg", "mts", "oga", "ogg",
        "ogv", "opus", "srt", "ssa", "sub", "ts", "ttml", "vtt", "wav", "webm", "wma", "wmv",
        "xml",
    ];
    let mut segments: Vec<&str> = path.split('/').collect();
    // Jellyfin 返回 /videos/...，只对路由名做大小写兼容，保留资源标识符原样。
    if segments[0].eq_ignore_ascii_case("videos") {
        segments[0] = "Videos";
    }
    match segments.as_slice() {
        ["Videos", item_id, endpoint] if is_safe_identifier(item_id) => {
            matches!(*endpoint, "stream" | "master.m3u8" | "main.m3u8")
                || endpoint.ends_with(".m3u8")
                || endpoint.starts_with("stream.")
                    && has_media_extension(endpoint, MEDIA_EXTENSIONS)
        }
        ["Videos", item_id, source_id, endpoint]
            if is_safe_identifier(item_id)
                && is_safe_identifier(source_id)
                && (matches!(*endpoint, "stream" | "master.m3u8" | "main.m3u8")
                    || endpoint.ends_with(".m3u8")
                    || endpoint.starts_with("stream.")
                        && has_media_extension(endpoint, MEDIA_EXTENSIONS)) =>
        {
            true
        }
        ["Videos", item_id, "Subtitles", index, stream] if is_safe_identifier(item_id) => {
            is_decimal_index(index) && is_subtitle_stream(stream)
        }
        ["Videos", item_id, source_id, "Subtitles", index, tail @ ..]
            if is_safe_identifier(item_id)
                && is_safe_identifier(source_id)
                && is_decimal_index(index) =>
        {
            match tail {
                [stream] => is_subtitle_stream(stream),
                [ticks, stream] => is_decimal_index(ticks) && is_subtitle_stream(stream),
                _ => false,
            }
        }
        ["Videos", item_id, rest @ ..] if is_safe_identifier(item_id) && !rest.is_empty() => {
            rest.iter().all(|segment| is_safe_resource_segment(segment))
                && (rest[0] == "hls1"
                    || rest[0] == "hls"
                    || rest[0] == "dash"
                    || rest[0] == "segments"
                    || rest[0] == "Segments")
                && has_media_extension(rest[rest.len() - 1], MEDIA_EXTENSIONS)
        }
        ["Audio", item_id, "universal"] if is_safe_identifier(item_id) => true,
        ["Audio", item_id, stream] if is_safe_identifier(item_id) => {
            *stream == "stream"
                || stream.starts_with("stream.") && has_media_extension(stream, MEDIA_EXTENSIONS)
        }
        ["Audio", item_id, rest @ ..] if is_safe_identifier(item_id) && !rest.is_empty() => {
            rest.iter().all(|segment| is_safe_resource_segment(segment))
                && matches!(rest[0], "hls1" | "hls" | "dash" | "segments" | "Segments")
                && has_media_extension(rest[rest.len() - 1], MEDIA_EXTENSIONS)
        }
        ["Items", item_id, "Images", image_type]
            if is_safe_identifier(item_id)
                && matches!(
                    *image_type,
                    "Primary" | "Backdrop" | "Thumb" | "Logo" | "Art" | "Banner"
                ) =>
        {
            true
        }
        ["Items", item_id, "Images", image_type, image_index]
            if is_safe_identifier(item_id)
                && matches!(
                    *image_type,
                    "Primary" | "Backdrop" | "Thumb" | "Logo" | "Art" | "Banner"
                ) =>
        {
            is_decimal_index(image_index)
        }
        _ => false,
    }
}

fn rewrite_hls_uri(
    uri: &str,
    capability: &str,
    account_id: &str,
    playlist_path: &str,
    server_url: &str,
) -> String {
    if uri.is_empty() || uri.starts_with("data:") || uri.starts_with('#') {
        return uri.to_string();
    }
    let base_url_text = format!("{}/", server_url.trim_end_matches('/'));
    let Ok(base_url) = reqwest::Url::parse(&base_url_text) else {
        return String::new();
    };
    let Ok(playlist_url) = base_url.join(playlist_path) else {
        return String::new();
    };
    let resolved = match reqwest::Url::parse(uri) {
        Ok(absolute) => absolute,
        Err(_) => match playlist_url.join(uri) {
            Ok(relative) => relative,
            Err(_) => return String::new(),
        },
    };
    if resolved.scheme() != base_url.scheme()
        || resolved.host_str() != base_url.host_str()
        || resolved.port_or_known_default() != base_url.port_or_known_default()
        || !resolved.username().is_empty()
        || resolved.password().is_some()
    {
        return String::new();
    }

    let base_path = base_url.path().trim_end_matches('/');
    let resolved_path = if !base_path.is_empty() {
        match resolved.path().strip_prefix(base_path) {
            Some(rest) if rest.is_empty() || rest.starts_with('/') => rest,
            _ => resolved.path(),
        }
    } else {
        resolved.path()
    };
    let Some(route_path) = normalize_proxy_path(resolved_path.trim_start_matches('/')) else {
        return String::new();
    };
    if !is_allowed_proxy_endpoint(&route_path) {
        return String::new();
    }

    let mut rewritten = format!("/proxy/{}/{}/{}", capability, account_id, route_path);
    if let Some(query) = resolved.query() {
        let mut parsed_query = reqwest::Url::parse("http://localhost/").expect("static URL");
        parsed_query.set_query(Some(query));
        let filtered: Vec<(String, String)> = parsed_query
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
        if !filtered.is_empty() {
            parsed_query.set_query(None);
            parsed_query.query_pairs_mut().extend_pairs(filtered);
            if let Some(encoded) = parsed_query.query() {
                rewritten.push('?');
                rewritten.push_str(encoded);
            }
        }
    }
    if let Some(fragment) = resolved.fragment() {
        rewritten.push('#');
        rewritten.push_str(fragment);
    }
    rewritten
}

fn rewrite_m3u8_uris(
    playlist: &str,
    capability: &str,
    account_id: &str,
    playlist_path: &str,
    server_url: &str,
) -> String {
    let rewrite_uri =
        |uri: &str| rewrite_hls_uri(uri, capability, account_id, playlist_path, server_url);

    playlist
        .lines()
        .map(|line| {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                // URI-bearing HLS tags use quoted URI attributes.
                if trimmed.contains("URI=\"") {
                    let mut rewritten = line.to_string();
                    let mut cursor = 0;
                    while let Some(found) = rewritten[cursor..].find("URI=\"") {
                        let start = cursor + found + 5;
                        let Some(end_rel) = rewritten[start..].find('"') else {
                            break;
                        };
                        let end = start + end_rel;
                        let replacement = rewrite_uri(&rewritten[start..end]);
                        rewritten.replace_range(start..end, &replacement);
                        cursor = start + replacement.len() + 1;
                    }
                    rewritten
                } else {
                    line.to_string()
                }
            } else {
                rewrite_uri(trimmed)
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn cors_empty_response(status: StatusCode, origin: &str) -> Response<Body> {
    Response::builder()
        .status(status)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin)
        .header(header::VARY, "Origin")
        .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
        .header(
            header::ACCESS_CONTROL_ALLOW_HEADERS,
            "Range, Accept, Content-Type, If-None-Match, If-Modified-Since, If-Range",
        )
        .body(Body::empty())
        .unwrap()
}

fn cors_text_response(status: StatusCode, msg: &str, origin: &str) -> Response<Body> {
    Response::builder()
        .status(status)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin)
        .header(header::VARY, "Origin")
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(Body::from(msg.to_string()))
        .unwrap()
}

fn text_response(status: StatusCode, msg: &str) -> Response<Body> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(Body::from(msg.to_string()))
        .unwrap()
}

#[cfg(test)]
mod tests {
    use super::{
        is_allowed_origin, is_allowed_proxy_endpoint, is_local_proxy_url, is_safe_proxy_path,
        rewrite_m3u8_uris,
    };

    #[test]
    fn local_proxy_url_detection_checks_host_port_and_capability() {
        assert!(is_local_proxy_url(
            "http://127.0.0.1:18080/proxy/cap123/acc1/Videos/item/stream.mkv?Static=true",
            18080,
            "cap123"
        ));
        assert!(!is_local_proxy_url(
            "http://127.0.0.1:18080/proxy/wrong/acc1/Videos/item/stream.mkv",
            18080,
            "cap123"
        ));
        assert!(!is_local_proxy_url(
            "https://media.example/proxy/cap123/acc1/Videos/item/stream.mkv",
            18080,
            "cap123"
        ));
        assert!(!is_local_proxy_url(
            "http://127.0.0.1:18080/proxy/cap123/acc1/Videos/item/stream.mkv",
            0,
            "cap123"
        ));
    }

    #[test]
    fn origin_allowlist_is_exact() {
        assert!(is_allowed_origin("tauri://localhost"));
        assert!(is_allowed_origin("http://localhost:1420"));
        assert!(!is_allowed_origin("http://localhost:3000"));
        assert!(!is_allowed_origin("null"));
        assert!(!is_allowed_origin(""));
    }

    #[test]
    fn proxy_endpoint_allowlist_is_limited_to_media_resources() {
        assert!(is_allowed_proxy_endpoint("Videos/item-1/master.m3u8"));
        assert!(is_allowed_proxy_endpoint("Videos/item-1/stream.mp4"));
        assert!(is_allowed_proxy_endpoint("Videos/item-1/hls1/main/000.ts"));
        assert!(is_allowed_proxy_endpoint(
            "Videos/item-1/Subtitles/0/Stream.vtt"
        ));
        assert!(is_allowed_proxy_endpoint("Audio/item-1/universal"));
        assert!(is_allowed_proxy_endpoint("Audio/item-1/stream"));
        assert!(is_allowed_proxy_endpoint("Items/item-1/Images/Primary"));
        assert!(is_allowed_proxy_endpoint("Items/item-1/Images/Primary/0"));
        assert!(!is_allowed_proxy_endpoint("System/Info"));
        assert!(!is_allowed_proxy_endpoint("Users/user-1"));
        assert!(!is_allowed_proxy_endpoint("Items/item-1/Download"));
        assert!(!is_allowed_proxy_endpoint("Videos/item-1/PlaybackInfo"));
        assert!(!is_allowed_proxy_endpoint("Videos/item-1/Download"));
        assert!(!is_allowed_proxy_endpoint("Audio/item-1/metadata"));
        assert!(!is_allowed_proxy_endpoint(
            "Items/item-1/Images/Primary/abc"
        ));
    }

    #[test]
    fn jellyfin_lowercase_playlist_keeps_media_parameters_only() {
        assert!(is_allowed_proxy_endpoint("videos/item-1/master.m3u8"));
        let playlist = rewrite_m3u8_uris(
            "#EXTM3U\nhls1/main/1.ts?ApiKey=fixture&AudioStreamIndex=3\n",
            "cap",
            "account",
            "videos/item-1/main.m3u8",
            "https://media.example",
        );
        assert_eq!(
            playlist.trim(),
            "#EXTM3U\n/proxy/cap/account/videos/item-1/hls1/main/1.ts?AudioStreamIndex=3"
        );
    }

    #[test]
    fn subtitle_proxy_accepts_ticks_only_in_valid_stream_paths() {
        for stream in ["Stream.vtt", "Stream.ass"] {
            assert!(is_allowed_proxy_endpoint(&format!(
                "Videos/item/source/Subtitles/3/0/{stream}"
            )));
            assert!(is_allowed_proxy_endpoint(&format!(
                "Videos/item/source/Subtitles/3/{stream}"
            )));
        }
        for invalid in [
            "bad/0/Stream.vtt",
            "3/bad/Stream.vtt",
            "3/0/Stream.exe",
            "3/0/Stream.foo.vtt",
            "3/0/1/Stream.ass",
        ] {
            assert!(!is_allowed_proxy_endpoint(&format!(
                "Videos/item/source/Subtitles/{invalid}"
            )));
        }
    }

    #[test]
    fn proxy_path_rejects_plain_and_encoded_traversal() {
        assert!(!is_safe_proxy_path("../admin"));
        assert!(!is_safe_proxy_path("%2e%2e/admin"));
        assert!(!is_safe_proxy_path("%252e%252e/admin"));
        assert!(!is_safe_proxy_path("folder%2f..%2fadmin"));
        assert!(is_safe_proxy_path("Videos/segment%20one.ts"));
    }

    #[test]
    fn hls_uris_keep_capability_for_segments_and_key_tags() {
        let playlist = concat!(
            "#EXTM3U\n",
            "#EXT-X-KEY:METHOD=AES-128,URI=\"hls1/key.bin\"\n",
            "segments/001.ts?x=1\n",
            "../System/Info\n",
            "?token=refresh\n",
            "https://media.example/emby/Videos/item-1/next.m3u8\n",
        );
        let actual = rewrite_m3u8_uris(
            playlist,
            "cap123",
            "account456",
            "Videos/item-1/master.m3u8",
            "https://media.example/emby",
        );
        assert!(
            actual.contains("URI=\"/proxy/cap123/account456/Videos/item-1/hls1/key.bin\""),
            "{actual}"
        );
        assert!(actual.contains("/proxy/cap123/account456/Videos/item-1/segments/001.ts?x=1"));
        assert!(!actual.contains("../System/Info"));
        assert!(!actual.contains("token=refresh"));
        assert!(actual.contains("/proxy/cap123/account456/Videos/item-1/master.m3u8"));
        assert!(actual.contains("/proxy/cap123/account456/Videos/item-1/next.m3u8"));
    }
}
