use crate::client::build_http_client;
use crate::models::{DanmakuComment, DanmakuConfig, DanmakuEpisodeMatch};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

fn build_dandan_headers(config: &DanmakuConfig, api_path: &str) -> Vec<(String, String)> {
    let mut headers = Vec::new();
    let app_id = config.app_id.trim();
    let app_secret = config.app_secret.trim();
    if !app_id.is_empty() && !app_secret.is_empty() {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0)
            .to_string();
        let raw = format!("{}{}{}{}", app_id, ts, api_path, app_secret);
        let digest = Sha256::digest(raw.as_bytes());
        let signature = BASE64.encode(digest);
        headers.push(("X-AppId".to_string(), app_id.to_string()));
        headers.push(("X-Timestamp".to_string(), ts));
        headers.push(("X-Signature".to_string(), signature));
    }
    headers
}

pub async fn search_dandan_episodes(
    config: &DanmakuConfig,
    global_proxy: Option<&str>,
    anime: &str,
    episode: Option<&str>,
) -> Result<Vec<DanmakuEpisodeMatch>, String> {
    let client = build_http_client(None, global_proxy, false, 15)?;
    let base = config.api_base_url.trim().trim_end_matches('/');
    let api_path = "/api/v2/search/episodes";
    let mut url = format!("{}{}?anime={}", base, api_path, urlencoding::encode(anime));
    if let Some(ep) = episode.filter(|s| !s.trim().is_empty()) {
        url.push_str(&format!("&episode={}", urlencoding::encode(ep)));
    }

    let mut req = client.get(&url).header("Accept", "application/json");
    for (k, v) in build_dandan_headers(config, api_path) {
        req = req.header(k, v);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("弹幕搜索请求失败: {}", e))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!(
            "弹弹Play 接口返回 {} (如官方接口要求签名，可在设置中填入 AppId/Secret 或自建代理地址): {}",
            status, body
        ));
    }

    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析弹幕搜索结果失败: {}", e))?;

    let mut matches = Vec::new();
    if let Some(animes) = val.get("animes").and_then(|v| v.as_array()) {
        for anime_item in animes {
            let anime_id = anime_item
                .get("animeId")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let anime_title = anime_item
                .get("animeTitle")
                .and_then(|v| v.as_str())
                .unwrap_or("未知作品")
                .to_string();
            if let Some(episodes) = anime_item.get("episodes").and_then(|v| v.as_array()) {
                for ep_item in episodes {
                    let episode_id = ep_item
                        .get("episodeId")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(0);
                    let episode_title = ep_item
                        .get("episodeTitle")
                        .and_then(|v| v.as_str())
                        .unwrap_or("正片")
                        .to_string();
                    if episode_id > 0 {
                        matches.push(DanmakuEpisodeMatch {
                            anime_id,
                            anime_title: anime_title.clone(),
                            episode_id,
                            episode_title,
                        });
                    }
                }
            }
        }
    }

    Ok(matches)
}

pub async fn fetch_dandan_comments(
    config: &DanmakuConfig,
    global_proxy: Option<&str>,
    episode_id: i64,
) -> Result<Vec<DanmakuComment>, String> {
    let client = build_http_client(None, global_proxy, false, 20)?;
    let base = config.api_base_url.trim().trim_end_matches('/');
    let api_path = format!("/api/v2/comment/{}", episode_id);
    let url = format!("{}{}?withRelated=true&chConvert=1", base, api_path);

    let mut req = client.get(&url).header("Accept", "application/json");
    for (k, v) in build_dandan_headers(config, &api_path) {
        req = req.header(k, v);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("拉取弹幕失败: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("拉取弹幕失败，状态码: {}", resp.status()));
    }

    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析弹幕数据失败: {}", e))?;

    let mut comments = parse_dandan_json_comments(&val);
    comments.sort_by(|a, b| a.time.partial_cmp(&b.time).unwrap_or(std::cmp::Ordering::Equal));
    Ok(comments)
}

fn parse_dandan_json_comments(val: &Value) -> Vec<DanmakuComment> {
    let mut out = Vec::new();
    let arr = val
        .get("comments")
        .and_then(|v| v.as_array())
        .or_else(|| val.as_array());

    if let Some(list) = arr {
        for item in list {
            // Supports DandanPlay format { p: "12.34,1,16777215,...", m: "text" }
            if let (Some(p), Some(m)) = (
                item.get("p").and_then(|v| v.as_str()),
                item.get("m").and_then(|v| v.as_str()),
            ) {
                let parts: Vec<&str> = p.split(',').collect();
                let time = parts.first().and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
                let mode = parts.get(1).and_then(|s| s.parse::<u8>().ok()).unwrap_or(1);
                let color = parts
                    .get(2)
                    .and_then(|s| s.parse::<u32>().ok())
                    .unwrap_or(0xFFFFFF);
                let text = m.trim().to_string();
                if !text.is_empty() {
                    out.push(DanmakuComment {
                        time,
                        mode,
                        font_size: 25,
                        color,
                        text,
                    });
                }
            } else if let (Some(time), Some(text)) = (
                item.get("time").and_then(|v| v.as_f64()),
                item.get("text").and_then(|v| v.as_str()),
            ) {
                let mode = item.get("mode").and_then(|v| v.as_u64()).unwrap_or(1) as u8;
                let color = item
                    .get("color")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0xFFFFFF) as u32;
                out.push(DanmakuComment {
                    time,
                    mode,
                    font_size: 25,
                    color,
                    text: text.trim().to_string(),
                });
            }
        }
    }
    out
}

pub fn load_local_danmaku(file_path: &str) -> Result<Vec<DanmakuComment>, String> {
    let path = Path::new(file_path);
    let content = std::fs::read_to_string(path)
        .map_err(|e| format!("读取本地弹幕文件失败: {}", e))?;

    let trimmed = content.trim_start();
    let mut comments = if trimmed.starts_with('{') || trimmed.starts_with('[') {
        let val: Value = serde_json::from_str(&content)
            .map_err(|e| format!("解析 JSON 弹幕失败: {}", e))?;
        parse_dandan_json_comments(&val)
    } else {
        parse_bilibili_xml_danmaku(&content)
    };

    comments.sort_by(|a, b| a.time.partial_cmp(&b.time).unwrap_or(std::cmp::Ordering::Equal));
    Ok(comments)
}

fn parse_bilibili_xml_danmaku(xml: &str) -> Vec<DanmakuComment> {
    let mut out = Vec::new();
    let mut rest = xml;
    while let Some(d_start) = rest.find("<d ") {
        rest = &rest[d_start + 3..];
        let p_attr = match rest.find("p=\"") {
            Some(idx) => &rest[idx + 3..],
            None => continue,
        };
        let p_end = match p_attr.find('"') {
            Some(idx) => idx,
            None => continue,
        };
        let p_str = &p_attr[..p_end];
        let after_quote = &p_attr[p_end + 1..];
        let tag_close = match after_quote.find('>') {
            Some(idx) => idx,
            None => continue,
        };
        let body_start = &after_quote[tag_close + 1..];
        let end_tag = match body_start.find("</d>") {
            Some(idx) => idx,
            None => break,
        };
        let raw_text = &body_start[..end_tag];
        rest = &body_start[end_tag + 4..];

        // Bilibili XML p="time,mode,fontSize,color,timestamp,pool,uidHash,dmid"
        let parts: Vec<&str> = p_str.split(',').collect();
        let time = parts.first().and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
        let mode = parts.get(1).and_then(|s| s.parse::<u8>().ok()).unwrap_or(1);
        let font_size = parts.get(2).and_then(|s| s.parse::<u8>().ok()).unwrap_or(25);
        let color = parts
            .get(3)
            .and_then(|s| s.parse::<u32>().ok())
            .unwrap_or(0xFFFFFF);

        let text = unescape_xml(raw_text).trim().to_string();
        if !text.is_empty() {
            out.push(DanmakuComment {
                time,
                mode,
                font_size,
                color,
                text,
            });
        }
    }
    out
}

fn unescape_xml(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
}
