use crate::models::AppConfig;
use base64::{engine::general_purpose::STANDARD, Engine as _};

const DPAPI_PREFIX: &str = "dpapi:v1:";

/// Returns true when every non-empty secret field in `config` already uses DPAPI storage.
pub fn is_config_protected(config: &AppConfig) -> bool {
    let accounts_ok = config
        .accounts
        .iter()
        .all(|a| a.access_token.is_empty() || a.access_token.starts_with(DPAPI_PREFIX));
    let danmaku_ok = config.danmaku.app_secret.is_empty()
        || config.danmaku.app_secret.starts_with(DPAPI_PREFIX);
    accounts_ok && danmaku_ok
}

/// Returns a persisted copy with credentials protected for the current Windows user.
pub fn protect_config(config: &AppConfig) -> Result<AppConfig, String> {
    let mut stored = config.clone();
    for account in &mut stored.accounts {
        account.access_token = protect_secret(&account.access_token)?;
    }
    stored.danmaku.app_secret = protect_secret(&stored.danmaku.app_secret)?;
    Ok(stored)
}

/// Decrypt persisted credentials in place. Returns true if any legacy plaintext was found.
pub fn unprotect_config(config: &mut AppConfig) -> Result<bool, String> {
    let mut legacy_plaintext = false;
    for account in &mut config.accounts {
        let (value, legacy) = unprotect_secret(&account.access_token)?;
        account.access_token = value;
        legacy_plaintext |= legacy;
    }
    let (value, legacy) = unprotect_secret(&config.danmaku.app_secret)?;
    config.danmaku.app_secret = value;
    legacy_plaintext |= legacy;
    Ok(legacy_plaintext)
}

fn protect_secret(secret: &str) -> Result<String, String> {
    if secret.is_empty() {
        return Ok(String::new());
    }
    #[cfg(windows)]
    {
        let encrypted = dpapi::protect(secret.as_bytes())?;
        Ok(format!("{}{}", DPAPI_PREFIX, STANDARD.encode(encrypted)))
    }
    #[cfg(not(windows))]
    {
        let _ = secret;
        Err("Windows DPAPI is required to persist non-empty credentials".to_string())
    }
}

fn unprotect_secret(value: &str) -> Result<(String, bool), String> {
    if value.is_empty() {
        return Ok((String::new(), false));
    }
    if let Some(encoded) = value.strip_prefix(DPAPI_PREFIX) {
        #[cfg(windows)]
        {
            let encrypted = STANDARD
                .decode(encoded)
                .map_err(|_| "配置凭证 DPAPI 编码损坏".to_string())?;
            let plaintext = dpapi::unprotect(&encrypted)?;
            let secret = String::from_utf8(plaintext)
                .map_err(|_| "配置凭证解密后不是有效 UTF-8".to_string())?;
            return Ok((secret, false));
        }
        #[cfg(not(windows))]
        {
            let _ = encoded;
            return Err("当前平台无法使用 Windows DPAPI 解密配置凭证".to_string());
        }
    }
    // Legacy plaintext is returned to the app and re-encrypted during config loading.
    Ok((value.to_string(), true))
}

#[cfg(windows)]
mod dpapi {
    use std::{ffi::c_void, io};

    const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x1;

    #[repr(C)]
    struct DataBlob {
        cb_data: u32,
        pb_data: *mut u8,
    }

    #[link(name = "Crypt32")]
    extern "system" {
        fn CryptProtectData(
            data_in: *const DataBlob,
            description: *const u16,
            optional_entropy: *const DataBlob,
            reserved: *mut c_void,
            prompt: *mut c_void,
            flags: u32,
            data_out: *mut DataBlob,
        ) -> i32;
        fn CryptUnprotectData(
            data_in: *const DataBlob,
            description: *mut *mut u16,
            optional_entropy: *const DataBlob,
            reserved: *mut c_void,
            prompt: *mut c_void,
            flags: u32,
            data_out: *mut DataBlob,
        ) -> i32;
    }

    #[link(name = "Kernel32")]
    extern "system" {
        fn LocalFree(memory: *mut c_void) -> *mut c_void;
    }

    fn copy_and_free(blob: DataBlob) -> Vec<u8> {
        let value = if blob.cb_data == 0 || blob.pb_data.is_null() {
            Vec::new()
        } else {
            // The Windows API owns this buffer until LocalFree; copy before releasing it.
            unsafe { std::slice::from_raw_parts(blob.pb_data, blob.cb_data as usize).to_vec() }
        };
        if !blob.pb_data.is_null() {
            unsafe {
                LocalFree(blob.pb_data.cast());
            }
        }
        value
    }

    pub fn protect(plaintext: &[u8]) -> Result<Vec<u8>, String> {
        let input = DataBlob {
            cb_data: u32::try_from(plaintext.len())
                .map_err(|_| "配置凭证长度超出 DPAPI 限制".to_string())?,
            pb_data: plaintext.as_ptr() as *mut u8,
        };
        let mut output = DataBlob {
            cb_data: 0,
            pb_data: std::ptr::null_mut(),
        };
        let ok = unsafe {
            CryptProtectData(
                &input,
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 {
            return Err(format!(
                "Windows DPAPI 加密失败: {}",
                io::Error::last_os_error()
            ));
        }
        Ok(copy_and_free(output))
    }

    pub fn unprotect(ciphertext: &[u8]) -> Result<Vec<u8>, String> {
        let input = DataBlob {
            cb_data: u32::try_from(ciphertext.len())
                .map_err(|_| "配置凭证长度超出 DPAPI 限制".to_string())?,
            pb_data: ciphertext.as_ptr() as *mut u8,
        };
        let mut output = DataBlob {
            cb_data: 0,
            pb_data: std::ptr::null_mut(),
        };
        let mut description = std::ptr::null_mut();
        let ok = unsafe {
            CryptUnprotectData(
                &input,
                &mut description,
                std::ptr::null(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if !description.is_null() {
            unsafe {
                LocalFree(description.cast());
            }
        }
        if ok == 0 {
            return Err(format!(
                "Windows DPAPI 解密失败: {}",
                io::Error::last_os_error()
            ));
        }
        Ok(copy_and_free(output))
    }
}

#[cfg(test)]
mod tests {
    use super::{protect_config, unprotect_config};
    use crate::models::AppConfig;

    #[cfg(windows)]
    #[test]
    fn dpapi_roundtrip_preserves_config_credentials() {
        let mut config = AppConfig::default();
        config.accounts.push(crate::models::ServerAccount {
            id: "id".into(),
            name: "name".into(),
            server_url: "http://localhost".into(),
            server_type: "jellyfin".into(),
            username: "user".into(),
            user_id: "uid".into(),
            access_token: "secret-token".into(),
            avatar_tag: None,
            is_admin: false,
            proxy_url: None,
            accept_invalid_certs: false,
            remark: None,
        });
        config.danmaku.app_secret = "danmaku-secret".into();
        let protected = protect_config(&config).expect("DPAPI protection succeeds");
        assert!(protected.accounts[0].access_token.starts_with("dpapi:v1:"));
        let mut restored = protected;
        assert!(!unprotect_config(&mut restored).expect("DPAPI restore succeeds"));
        assert_eq!(restored.accounts[0].access_token, "secret-token");
        assert_eq!(restored.danmaku.app_secret, "danmaku-secret");
    }

    #[cfg(not(windows))]
    #[test]
    fn unsupported_platform_fails_closed_for_non_empty_credentials() {
        let mut config = AppConfig::default();
        config.danmaku.app_secret = "secret".into();
        assert!(protect_config(&config).is_err());
    }
}
