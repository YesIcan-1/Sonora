use crate::models::AppResult;
use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const SERVICE: &str = "com.sonora.desktop";

fn service_name() -> String {
    // Tests use a separate keychain namespace so they never touch real user keys.
    std::env::var("SONORA_KEYCHAIN_SERVICE")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| SERVICE.to_string())
}

/// Stores API keys in the macOS Keychain when available and falls back to a 0600 JSON file.
/// Plaintext secrets are never sent to the frontend or logged.
pub struct SecretStore {
    fallback_path: PathBuf,
    lock: Mutex<()>,
}

impl SecretStore {
    pub fn new(data_dir: &Path) -> Self {
        Self {
            fallback_path: data_dir.join("secrets.json"),
            lock: Mutex::new(()),
        }
    }

    pub fn set(&self, key: &str, value: &str) -> AppResult<()> {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            return self.delete(key);
        }
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        #[cfg(target_os = "macos")]
        {
            if let Ok(entry) = keyring::Entry::new(&service_name(), key) {
                if entry.set_password(trimmed).is_ok() {
                    let _ = self.fallback_remove(key);
                    return Ok(());
                }
            }
        }
        self.fallback_write(key, trimmed)
    }

    pub fn get(&self, key: &str) -> Option<String> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        #[cfg(target_os = "macos")]
        {
            if let Ok(entry) = keyring::Entry::new(&service_name(), key) {
                if let Ok(value) = entry.get_password() {
                    if !value.is_empty() {
                        return Some(value);
                    }
                }
            }
        }
        self.fallback_read(key)
    }

    pub fn delete(&self, key: &str) -> AppResult<()> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        #[cfg(target_os = "macos")]
        {
            if let Ok(entry) = keyring::Entry::new(&service_name(), key) {
                let _ = entry.delete_credential();
            }
        }
        self.fallback_remove(key)
    }

    fn fallback_read_map(&self) -> BTreeMap<String, String> {
        fs::read(&self.fallback_path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    fn fallback_read(&self, key: &str) -> Option<String> {
        self.fallback_read_map()
            .get(key)
            .cloned()
            .filter(|v| !v.is_empty())
    }

    fn fallback_write(&self, key: &str, value: &str) -> AppResult<()> {
        let mut map = self.fallback_read_map();
        map.insert(key.to_string(), value.to_string());
        self.fallback_persist(&map)
    }

    fn fallback_remove(&self, key: &str) -> AppResult<()> {
        let mut map = self.fallback_read_map();
        if map.remove(key).is_some() {
            self.fallback_persist(&map)?;
        }
        Ok(())
    }

    fn fallback_persist(&self, map: &BTreeMap<String, String>) -> AppResult<()> {
        if let Some(parent) = self.fallback_path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("无法创建密钥目录：{e}"))?;
        }
        let bytes = serde_json::to_vec_pretty(map).map_err(|e| format!("保存密钥失败：{e}"))?;
        let tmp = self.fallback_path.with_extension("json.tmp");
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            let mut file = fs::OpenOptions::new()
                .create(true)
                .truncate(true)
                .write(true)
                .mode(0o600)
                .open(&tmp)
                .map_err(|e| format!("保存密钥失败：{e}"))?;
            file.write_all(&bytes)
                .map_err(|e| format!("保存密钥失败：{e}"))?;
            file.flush().ok();
            fs::set_permissions(&tmp, std::os::unix::fs::PermissionsExt::from_mode(0o600))
                .map_err(|e| format!("设置密钥文件权限失败：{e}"))?;
        }
        #[cfg(not(unix))]
        {
            fs::write(&tmp, &bytes).map_err(|e| format!("保存密钥失败：{e}"))?;
        }
        fs::rename(&tmp, &self.fallback_path).map_err(|e| format!("保存密钥失败：{e}"))?;
        Ok(())
    }
}

pub fn agent_secret_key(provider_id: &str) -> String {
    format!("agent:{}", sanitize(provider_id))
}

pub fn stt_secret_key(provider_id: &str) -> String {
    format!("stt:{}", sanitize(provider_id))
}

fn sanitize(input: &str) -> String {
    input
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fallback_store_roundtrip_and_permissions() {
        let dir = std::env::temp_dir().join(format!("sonora-secrets-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let store = SecretStore::new(&dir);
        store.fallback_write("agent:demo", "sk-demo-123").unwrap();
        assert_eq!(
            store.fallback_read("agent:demo").as_deref(),
            Some("sk-demo-123")
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&store.fallback_path)
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }
        store.fallback_remove("agent:demo").unwrap();
        assert!(store.fallback_read("agent:demo").is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn secret_keys_are_sanitized() {
        assert_eq!(agent_secret_key("open/ai:x"), "agent:open_ai_x");
        assert_eq!(stt_secret_key("openai_whisper"), "stt:openai_whisper");
    }
}
