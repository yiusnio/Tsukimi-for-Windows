use crate::client::{build_http_client, net_err, read_limited_response};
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

const MAX_DANMAKU_RESPONSE_BYTES: usize = 16 * 1024 * 1024;

fn validate_danmaku_base_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|e| format!("弹幕 API 地址格式无效: {}", e))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("弹幕 API 地址仅支持 HTTP 或 HTTPS 协议".to_string());
    }
    Ok(trimmed.to_string())
}

pub async fn search_dandan_episodes(
    config: &DanmakuConfig,
    global_proxy: Option<&str>,
    anime: &str,
    episode: Option<&str>,
) -> Result<Vec<DanmakuEpisodeMatch>, String> {
    let base = validate_danmaku_base_url(&config.api_base_url)?;
    let client = build_http_client(None, global_proxy, false, 15)?;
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
        .map_err(|e| net_err("弹幕搜索请求", &url, &e))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = read_limited_response(resp, 32 * 1024)
            .await
            .map(|b| String::from_utf8_lossy(&b).chars().take(512).collect::<String>())
            .unwrap_or_default();
        return Err(format!(
            "弹弹Play 接口返回 {} (如官方接口要求签名，可在设置中填入 AppId/Secret 或自建代理地址): {}",
            status, body
        ));
    }

    let bytes = read_limited_response(resp, MAX_DANMAKU_RESPONSE_BYTES).await?;
    let val: Value = serde_json::from_slice(&bytes)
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
    let base = validate_danmaku_base_url(&config.api_base_url)?;
    let client = build_http_client(None, global_proxy, false, 20)?;
    let api_path = format!("/api/v2/comment/{}", episode_id);
    let url = format!("{}{}?withRelated=true&chConvert=1", base, api_path);

    let mut req = client.get(&url).header("Accept", "application/json");
    for (k, v) in build_dandan_headers(config, &api_path) {
        req = req.header(k, v);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| net_err("拉取弹幕", &url, &e))?;

    if !resp.status().is_success() {
        return Err(format!("拉取弹幕失败，状态码: {}", resp.status()));
    }

    let bytes = read_limited_response(resp, MAX_DANMAKU_RESPONSE_BYTES).await?;
    let val: Value = serde_json::from_slice(&bytes)
        .map_err(|e| format!("解析弹幕数据失败: {}", e))?;

    let mut comments = parse_dandan_json_comments(&val);
    comments.sort_by(|a, b| {
        a.time
            .partial_cmp(&b.time)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    Ok(comments)
}

const MAX_DANMAKU_COMMENTS: usize = 100_000;

fn parse_dandan_json_comments(val: &Value) -> Vec<DanmakuComment> {
    let mut out = Vec::new();
    let arr = val
        .get("comments")
        .and_then(|v| v.as_array())
        .or_else(|| val.as_array());

    if let Some(list) = arr {
        for item in list.iter().take(MAX_DANMAKU_COMMENTS) {
            // Supports DandanPlay format { p: "12.34,1,16777215,...", m: "text" }
            if let (Some(p), Some(m)) = (
                item.get("p").and_then(|v| v.as_str()),
                item.get("m").and_then(|v| v.as_str()),
            ) {
                let parts: Vec<&str> = p.split(',').collect();
                let time = parts
                    .first()
                    .and_then(|s| s.parse::<f64>().ok())
                    .unwrap_or(0.0);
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
    const MAX_DANMAKU_FILE_BYTES: usize = 32 * 1024 * 1024;
    let file = std::fs::File::open(path).map_err(|e| format!("读取本地弹幕文件失败: {}", e))?;
    let mut content = String::new();
    use std::io::Read;
    file.take((MAX_DANMAKU_FILE_BYTES + 1) as u64)
        .read_to_string(&mut content)
        .map_err(|e| format!("读取本地弹幕文件失败: {}", e))?;
    if content.len() > MAX_DANMAKU_FILE_BYTES {
        return Err(format!(
            "本地弹幕文件超过 {} MiB",
            MAX_DANMAKU_FILE_BYTES / 1024 / 1024
        ));
    }

    let trimmed = content.trim_start();
    let mut comments = if trimmed.starts_with('{') || trimmed.starts_with('[') {
        let val: Value =
            serde_json::from_str(&content).map_err(|e| format!("解析 JSON 弹幕失败: {}", e))?;
        parse_dandan_json_comments(&val)
    } else {
        parse_bilibili_xml_danmaku(&content)
    };

    comments.sort_by(|a, b| {
        a.time
            .partial_cmp(&b.time)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    Ok(comments)
}

fn parse_bilibili_xml_danmaku(xml: &str) -> Vec<DanmakuComment> {
    let mut out = Vec::new();
    let mut cursor = 0;

    while out.len() < MAX_DANMAKU_COMMENTS {
        let Some(relative_start) = xml[cursor..].find("<d") else {
            break;
        };
        let tag_start = cursor + relative_start;
        let Some(next_byte) = xml.as_bytes().get(tag_start + 2).copied() else {
            break;
        };
        if !matches!(next_byte, b' ' | 0x09 | 0x0d | 0x0a | b'>') {
            cursor = tag_start + 2;
            continue;
        }
        let Some(tag_end_relative) = xml[tag_start..].find('>') else {
            break;
        };
        let tag_end = tag_start + tag_end_relative;
        let tag = &xml[tag_start..=tag_end];
        let body_start = tag_end + 1;
        let Some(body_end_relative) = xml[body_start..].find("</d>") else {
            break;
        };
        let body_end = body_start + body_end_relative;

        // Advance before parsing optional/malformed attributes, so every branch makes progress.
        cursor = body_end + "</d>".len();
        let Some(p_attr_start) = tag.find("p=") else {
            continue;
        };
        let p_value = tag[p_attr_start + 2..].trim_start();
        let Some(quote) = p_value.chars().next().filter(|c| *c == '\'' || *c == '"') else {
            continue;
        };
        let value_start = quote.len_utf8();
        let Some(value_end) = p_value[value_start..].find(quote) else {
            continue;
        };
        let p_str = &p_value[value_start..value_start + value_end];

        // Bilibili XML p="time,mode,fontSize,color,timestamp,pool,uidHash,dmid"
        let parts: Vec<&str> = p_str.split(',').collect();
        let time = parts
            .first()
            .and_then(|s| s.parse::<f64>().ok())
            .unwrap_or(0.0);
        let mode = parts.get(1).and_then(|s| s.parse::<u8>().ok()).unwrap_or(1);
        let font_size = parts
            .get(2)
            .and_then(|s| s.parse::<u8>().ok())
            .unwrap_or(25);
        let color = parts
            .get(3)
            .and_then(|s| s.parse::<u32>().ok())
            .unwrap_or(0xFFFFFF);

        let text = unescape_xml(&xml[body_start..body_end]).trim().to_string();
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

#[cfg(test)]
mod tests {
    use super::{parse_bilibili_xml_danmaku, MAX_DANMAKU_COMMENTS};

    #[test]
    fn xml_parser_skips_malformed_tags_and_continues() {
        let xml = concat!(
            "<i>",
            "<d bad=\"x\">missing p</d>",
            "<d p=broken>missing quote</d>",
            "<d p='1.5,1,25,16777215'>valid &amp; escaped</d>",
            "</i>"
        );
        let comments = parse_bilibili_xml_danmaku(xml);
        assert_eq!(comments.len(), 1);
        assert_eq!(comments[0].text, "valid & escaped");
        assert_eq!(comments[0].time, 1.5);
    }

    #[test]
    fn xml_parser_caps_comment_count() {
        let row = "<d p=\"1,1,25,16777215\">x</d>";
        let xml = row.repeat(MAX_DANMAKU_COMMENTS + 1);
        assert_eq!(parse_bilibili_xml_danmaku(&xml).len(), MAX_DANMAKU_COMMENTS);
    }
}
