use crate::client::build_http_client;
use crate::models::{MpvInstallProgressEvent, MpvInstallResult};
use crate::mpv::detect_players_impl;
use crate::AppState;
use futures_util::StreamExt;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use uuid::Uuid;

static INSTALL_IN_PROGRESS: AtomicBool = AtomicBool::new(false);

const MAX_ARCHIVE_BYTES: u64 = 200 * 1024 * 1024;

#[derive(Debug, Deserialize)]
struct GithubAsset {
    name: String,
    size: u64,
    browser_download_url: String,
    #[serde(default)]
    digest: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GithubRelease {
    tag_name: String,
    #[serde(default)]
    assets: Vec<GithubAsset>,
}

struct ResolvedMpvRelease {
    tag_name: String,
    asset_name: String,
    download_url: String,
    expected_size: u64,
    expected_sha256: Option<String>,
}

struct InstallLockGuard;
impl Drop for InstallLockGuard {
    fn drop(&mut self) {
        INSTALL_IN_PROGRESS.store(false, Ordering::SeqCst);
    }
}

fn emit_progress(
    app: &AppHandle,
    phase: &str,
    downloaded_bytes: u64,
    total_bytes: u64,
    progress: u8,
    message: impl Into<String>,
) {
    let _ = app.emit(
        "mpv-install-progress",
        MpvInstallProgressEvent {
            phase: phase.to_string(),
            downloaded_bytes,
            total_bytes,
            progress,
            message: message.into(),
        },
    );
}

fn is_universal_x64_mpv_archive(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.starts_with("mpv-x86_64-")
        && lower.ends_with(".7z")
        && !lower.contains("-v3-")
        && !lower.contains("-debug-")
        && !lower.contains("-dev-")
        && !lower.contains("-lgpl-")
}

fn pick_asset_from_release(release: GithubRelease) -> Option<ResolvedMpvRelease> {
    let asset = release
        .assets
        .into_iter()
        .find(|a| is_universal_x64_mpv_archive(&a.name))?;
    let expected_sha256 = asset.digest.as_deref().and_then(|d| {
        d.strip_prefix("sha256:")
            .or_else(|| d.strip_prefix("SHA256:"))
            .map(|h| h.trim().to_ascii_lowercase())
            .filter(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit()))
    });
    Some(ResolvedMpvRelease {
        tag_name: release.tag_name,
        asset_name: asset.name,
        download_url: asset.browser_download_url,
        expected_size: asset.size,
        expected_sha256,
    })
}

async fn query_latest_mpv_release(proxy_url: Option<&str>) -> Result<ResolvedMpvRelease, String> {
    let mut clients = Vec::new();
    if let Some(p) = proxy_url.map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(c) = build_http_client(Some(p), None, false, 30) {
            clients.push(c);
        }
    }
    clients.push(build_http_client(None, None, false, 30)?);

    let sources = [
        (
            "https://api.github.com/repos/zhongfly/mpv-winbuild/releases/latest",
            false,
        ),
        (
            "https://api.github.com/repos/shinchiro/mpv-winbuild-cmake/releases?per_page=1",
            true,
        ),
    ];

    let mut last_err = String::new();
    for client in &clients {
        for (api_url, is_array) in sources {
            let resp = match client
                .get(api_url)
                .header("Accept", "application/vnd.github+json")
                .send()
                .await
            {
                Ok(r) => r,
                Err(e) => {
                    last_err = format!("请求 GitHub 版本接口失败: {}", e);
                    continue;
                }
            };
            if !resp.status().is_success() {
                last_err = format!("GitHub 接口返回 HTTP {}", resp.status());
                continue;
            }
            if is_array {
                if let Ok(mut list) = resp.json::<Vec<GithubRelease>>().await {
                    if let Some(first) = list.drain(..).next() {
                        if let Some(picked) = pick_asset_from_release(first) {
                            return Ok(picked);
                        }
                    }
                }
            } else if let Ok(single) = resp.json::<GithubRelease>().await {
                if let Some(picked) = pick_asset_from_release(single) {
                    return Ok(picked);
                }
            }
        }
    }

    Err(if last_err.is_empty() {
        "未在官方构建源找到适用的 Windows x64 便携版 MPV 安装包".to_string()
    } else {
        format!("解析便携版 MPV 下载地址失败（{}），可在设置中配置全局代理后重试", last_err)
    })
}

async fn download_archive_with_fallback(
    app: &AppHandle,
    release: &ResolvedMpvRelease,
    proxy_url: Option<&str>,
    dest_archive: &Path,
) -> Result<String, String> {
    let mut clients = Vec::new();
    if let Some(p) = proxy_url.map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(c) = build_http_client(Some(p), None, false, 0) {
            clients.push(c);
        }
    }
    clients.push(build_http_client(None, None, false, 0)?);

    let mut last_err = String::new();
    for client in &clients {
        let resp = match client.get(&release.download_url).send().await {
            Ok(r) if r.status().is_success() => r,
            Ok(r) => {
                last_err = format!("下载服务器返回 HTTP {}", r.status());
                continue;
            }
            Err(e) => {
                last_err = format!("网络连接失败: {}", e);
                continue;
            }
        };

        let total = resp
            .content_length()
            .filter(|&n| n > 0)
            .unwrap_or(release.expected_size);
        if total > MAX_ARCHIVE_BYTES {
            return Err("远端压缩包体积异常超过安全阈值".to_string());
        }

        let mut file = fs::File::create(dest_archive)
            .map_err(|e| format!("创建临时下载文件失败: {}", e))?;
        let mut hasher = Sha256::new();
        let mut downloaded: u64 = 0;
        let mut last_emit = Instant::now() - Duration::from_secs(1);
        let mut stream = resp.bytes_stream();
        let mut stream_failed = None;

        while let Some(chunk_res) = stream.next().await {
            match chunk_res {
                Ok(chunk) => {
                    downloaded = downloaded.saturating_add(chunk.len() as u64);
                    if downloaded > MAX_ARCHIVE_BYTES {
                        let _ = fs::remove_file(dest_archive);
                        return Err("下载数据超过安全上限".to_string());
                    }
                    if let Err(e) = file.write_all(&chunk) {
                        let _ = fs::remove_file(dest_archive);
                        return Err(format!("写入下载缓存失败: {}", e));
                    }
                    hasher.update(&chunk);

                    if last_emit.elapsed() >= Duration::from_millis(120) {
                        last_emit = Instant::now();
                        let pct = if total > 0 {
                            ((downloaded as f64 / total as f64) * 86.0)
                                .round()
                                .clamp(3.0, 88.0) as u8
                        } else {
                            45
                        };
                        emit_progress(
                            app,
                            "downloading",
                            downloaded,
                            total,
                            pct,
                            format!("正在下载 {}…", release.asset_name),
                        );
                    }
                }
                Err(e) => {
                    stream_failed = Some(format!("下载中断: {}", e));
                    break;
                }
            }
        }

        if let Some(err) = stream_failed {
            drop(file);
            let _ = fs::remove_file(dest_archive);
            last_err = err;
            continue;
        }

        file.sync_all()
            .map_err(|e| format!("刷新下载缓存失败: {}", e))?;
        let digest_hex = hasher
            .finalize()
            .iter()
            .map(|b| format!("{:02x}", b))
            .collect::<String>();
        return Ok(digest_hex);
    }

    let _ = fs::remove_file(dest_archive);
    Err(format!(
        "下载便携版 MPV 失败（{}），若 GitHub 直连受限可先在上方填入全局代理",
        last_err
    ))
}

fn find_extracted_mpv_root(dir: &Path, depth: usize) -> Option<PathBuf> {
    if depth > 4 {
        return None;
    }
    if dir.join("mpv.exe").is_file() {
        return Some(dir.to_path_buf());
    }
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if let Some(found) = find_extracted_mpv_root(&path, depth + 1) {
                return Some(found);
            }
        }
    }
    None
}

pub async fn install_portable_mpv_impl(
    app: AppHandle,
    state: &AppState,
) -> Result<MpvInstallResult, String> {
    if INSTALL_IN_PROGRESS.swap(true, Ordering::SeqCst) {
        return Err("便携版 MPV 正在下载安装中，请稍候…".to_string());
    }
    let _guard = InstallLockGuard;

    let (proxy_url, ui_snapshot) = {
        let guard = state
            .config
            .read()
            .map_err(|_| "读取配置失败".to_string())?;
        let active_acc_proxy = guard
            .active_account_id
            .as_deref()
            .and_then(|id| guard.accounts.iter().find(|a| a.id == id))
            .or_else(|| guard.accounts.first())
            .and_then(|a| a.proxy_url.clone());
        let chosen_proxy = guard.ui.global_proxy_url.clone().or(active_acc_proxy);
        (chosen_proxy, guard.ui.clone())
    };

    let app_dir = state
        .config_path
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."));
    fs::create_dir_all(&app_dir).map_err(|e| format!("创建应用数据目录失败: {}", e))?;

    emit_progress(
        &app,
        "resolving",
        0,
        0,
        2,
        "正在获取官方便携版 MPV 最新构建信息…",
    );

    let release = match query_latest_mpv_release(proxy_url.as_deref()).await {
        Ok(r) => r,
        Err(e) => {
            emit_progress(&app, "error", 0, 0, 0, &e);
            return Err(e);
        }
    };

    let job_id = Uuid::new_v4();
    let temp_archive = app_dir.join(format!("mpv-pkg-{}.7z", job_id));
    let staging_dir = app_dir.join(format!("mpv-staging-{}", job_id));

    let sha256_hex = match download_archive_with_fallback(
        &app,
        &release,
        proxy_url.as_deref(),
        &temp_archive,
    )
    .await
    {
        Ok(h) => h,
        Err(e) => {
            emit_progress(&app, "error", 0, 0, 0, &e);
            return Err(e);
        }
    };

    if let Some(ref expected) = release.expected_sha256 {
        emit_progress(
            &app,
            "verifying",
            release.expected_size,
            release.expected_size,
            90,
            "正在校验安装包 SHA-256 完整性…",
        );
        if &sha256_hex != expected {
            let _ = fs::remove_file(&temp_archive);
            let msg = "安装包 SHA-256 校验未通过，已中止安装".to_string();
            emit_progress(&app, "error", 0, 0, 0, &msg);
            return Err(msg);
        }
    }

    emit_progress(
        &app,
        "extracting",
        release.expected_size,
        release.expected_size,
        94,
        "正在解压便携版 MPV 引擎组件…",
    );

    // Ensure no running embedded MPV holds a file lock on <app_dir>/mpv/mpv.exe during replacement.
    state
        .embedded_mpv
        .force_stop_all_blocking(&app, &ui_snapshot);

    let archive_for_worker = temp_archive.clone();
    let staging_for_worker = staging_dir.clone();
    let target_mpv_dir = app_dir.join("mpv");
    let target_for_worker = target_mpv_dir.clone();

    let extract_res = tokio::task::spawn_blocking(move || -> Result<PathBuf, String> {
        fs::create_dir_all(&staging_for_worker)
            .map_err(|e| format!("创建解压临时目录失败: {}", e))?;
        let res = sevenz_rust2::decompress_file(&archive_for_worker, &staging_for_worker)
            .map_err(|e| format!("解压 7z 安装包失败: {}", e));
        let _ = fs::remove_file(&archive_for_worker);
        res?;

        let mpv_root = find_extracted_mpv_root(&staging_for_worker, 0)
            .ok_or_else(|| "解压完成但未在压缩包中找到 mpv.exe".to_string())?;

        let backup_dir = target_for_worker.with_extension("old");
        let _ = fs::remove_dir_all(&backup_dir);
        if target_for_worker.exists() {
            fs::rename(&target_for_worker, &backup_dir).map_err(|e| {
                format!(
                    "替换旧版便携 MPV 目录失败（请先关闭正在运行的 MPV 窗口）: {}",
                    e
                )
            })?;
        }

        if let Err(e) = fs::rename(&mpv_root, &target_for_worker) {
            if backup_dir.exists() {
                let _ = fs::rename(&backup_dir, &target_for_worker);
            }
            let _ = fs::remove_dir_all(&staging_for_worker);
            return Err(format!("部署便携版 MPV 目录失败: {}", e));
        }

        let _ = fs::remove_dir_all(&backup_dir);
        let _ = fs::remove_dir_all(&staging_for_worker);
        Ok(target_for_worker.join("mpv.exe"))
    })
    .await
    .map_err(|e| format!("解压任务异常终止: {}", e))?;

    let installed_exe = match extract_res {
        Ok(p) => p,
        Err(e) => {
            let _ = fs::remove_file(&temp_archive);
            let _ = fs::remove_dir_all(&staging_dir);
            emit_progress(&app, "error", 0, 0, 0, &e);
            return Err(e);
        }
    };

    let installed_path_str = installed_exe.to_string_lossy().to_string();
    let updated_cfg = state.update_config(|cfg| {
        cfg.player.mpv_path = installed_path_str.clone();
        cfg.player.default_player = "mpv".to_string();
    })?;
    let availability = detect_players_impl(&updated_cfg.player, Some(&app_dir));

    emit_progress(
        &app,
        "done",
        release.expected_size,
        release.expected_size,
        100,
        format!("便携版 MPV ({}) 已安装并启用内嵌硬解！", release.tag_name),
    );

    Ok(MpvInstallResult {
        config: updated_cfg,
        availability,
        version_tag: release.tag_name,
        installed_path: installed_path_str,
    })
}

#[cfg(test)]
mod tests {
    use super::is_universal_x64_mpv_archive;

    #[test]
    fn matches_universal_x64_mpv_7z_and_excludes_v3_dev_debug() {
        assert!(is_universal_x64_mpv_archive(
            "mpv-x86_64-20270101-git-d24e7fb002.7z"
        ));
        assert!(!is_universal_x64_mpv_archive(
            "mpv-x86_64-v3-20270101-git-d24e7fb002.7z"
        ));
        assert!(!is_universal_x64_mpv_archive(
            "mpv-dev-x86_64-20270101-git-d24e7fb002.7z"
        ));
        assert!(!is_universal_x64_mpv_archive(
            "mpv-debug-x86_64-20270101-git-d24e7fb002.7z"
        ));
        assert!(!is_universal_x64_mpv_archive(
            "mpv-aarch64-20270101-git-d24e7fb002.7z"
        ));
    }
}
