//! 和官方 C2 Cloud 配对拿到的 key（官方 0.1.48 起）。只放系统凭据库，每个官方副本一格。

const VAULT_ERROR: &str = "无法访问 C2 Cloud 配对的系统凭据，请检查系统钥匙串或凭据管理器";

/// next 不给是读，空串是删，其余是存。返回现在的 key。
#[tauri::command]
pub async fn bridge_key(next: Option<String>) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cred = super::identity::entry("com.c2desktop.app.bridge", &crate::kernel::kernel_id())
            .map_err(|_| VAULT_ERROR)?;
        let done = match next.as_deref() {
            None => {
                return match cred.get_password() {
                    Ok(key) => Ok(Some(key)),
                    Err(keyring::Error::NoEntry) => Ok(None),
                    Err(_) => Err(VAULT_ERROR.into()),
                }
            }
            Some("") => cred.delete_credential(),
            Some(key) => cred.set_password(key),
        };
        match done {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(next.filter(|k| !k.is_empty())),
            Err(_) => Err(VAULT_ERROR.into()),
        }
    })
    .await
    .map_err(|_| VAULT_ERROR)?
}
