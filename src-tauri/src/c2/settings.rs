//! 内置模式的设置文件：Urd 数据目录下的 core-prefs.json，仅本人可读，这份说了算。
//! 激活码从不进这里；代理密码单独存系统钥匙串，文件里只留不带密码的地址。
use serde_json::{json, Map, Value};
use std::{
    io::Write,
    path::{Path, PathBuf},
};
use zeroize::Zeroizing;

/// 官方早先的版本会把用过的激活码留在连接里，导入和保存都剔掉。
const CODES: [&str; 4] = ["invite", "inviteText", "pending", "invites"];

/// 测试副本（io.urd.desktop.coretest）和正式版共用数据目录，文件名分开。
pub fn path(identifier: &str) -> PathBuf {
    let name = match identifier {
        "io.urd.desktop" => "core-prefs.json".into(),
        other => format!("core-prefs.{other}.json"),
    };
    crate::native::data_dir().join(name)
}

/// `http://名字:密码@主机:端口` → 不带密码的地址 + 密码。写法和核心的 through_proxy 一致：最后一个 @ 前是账号，第一个 : 后是密码。
pub fn split_proxy(proxy: &str) -> (String, Option<Zeroizing<String>>) {
    let proxy = proxy.trim();
    let (scheme, rest) = proxy
        .split_once("://")
        .filter(|(prefix, _)| {
            prefix
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphabetic)
                && prefix
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"+.-".contains(&c))
        })
        .map_or(("", proxy), |(prefix, rest)| {
            (&proxy[..prefix.len() + 3], rest)
        });
    match rest.rsplit_once('@') {
        Some((auth, host)) => match auth.split_once(':') {
            Some((user, pass)) => (
                format!("{scheme}{user}@{host}"),
                Some(Zeroizing::new(pass.to_string())),
            ),
            None => (proxy.to_string(), None),
        },
        None => (proxy.to_string(), None),
    }
}

fn with_password(proxy: &str, pass: &str) -> String {
    let at = proxy.rfind('@').unwrap_or(0);
    format!("{}:{}{}", &proxy[..at], pass, &proxy[at..])
}

/// 钥匙串里自己的一格（不碰官方的 com.c2ly.cloud）。核心运行时进程内的默认凭据库是只读的设备身份，所以直接用系统的。
fn vault(service: &str, proxy: &str) -> keyring::Result<Box<keyring::credential::Credential>> {
    super::identity::entry(service, proxy)
}

pub fn proxy_service(identifier: &str) -> String {
    // 沿用正式版钥匙串服务名，让已有的代理密码在改名后仍可用。
    if identifier == "io.urd.desktop" {
        "com.c2desktop.app.proxy".into()
    } else {
        format!("{identifier}.proxy")
    }
}

/// 存代理：密码进钥匙串，返回可以写进设置文件的地址。
pub fn save_proxy(service: &str, proxy: &str) -> Result<String, String> {
    let (plain, pass) = split_proxy(proxy);
    if let Some(pass) = pass {
        vault(service, &plain)
            .and_then(|c| c.set_password(&pass))
            .map_err(|_| "代理密码没能存进系统钥匙串，请重试")?;
    }
    Ok(plain)
}

/// 连接时用的代理：地址里有账号没密码的，从钥匙串补上。
pub fn full_proxy(service: &str, proxy: &str) -> Result<String, String> {
    let (plain, pass) = split_proxy(proxy);
    if pass.is_some() || !plain.contains('@') {
        return Ok(proxy.trim().to_string());
    }
    match vault(service, &plain).and_then(|c| c.get_password()) {
        Ok(pass) => Ok(with_password(&plain, &Zeroizing::new(pass))),
        Err(keyring::Error::NoEntry) => Ok(plain),
        Err(_) => Err("读不到代理密码：系统钥匙串没有放行，请重试".into()),
    }
}

pub fn clean(prefs: &mut Map<String, Value>) {
    for k in CODES {
        prefs.remove(k);
    }
    for c in prefs
        .get_mut("connections")
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
        .filter_map(Value::as_object_mut)
    {
        for k in CODES {
            c.remove(k);
        }
    }
    if let Some(Value::String(proxy)) = prefs.get_mut("proxy") {
        *proxy = split_proxy(proxy).0;
    }
    // MCP 的 env 里可能有密钥，由加密的 mcp.json 单独保存
    prefs.remove("mcp");
}

/// 没有文件是空设置；文件坏了挪到一边留着，不悄悄盖掉。
pub fn load(path: &Path) -> Result<Value, String> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(json!({})),
        Err(e) => return Err(format!("设置没能读取：{e}")),
    };
    match serde_json::from_slice::<Value>(&bytes) {
        Ok(v) if v.is_object() => Ok(v),
        _ => {
            std::fs::rename(path, path.with_extension("broken.json"))
                .map_err(|e| format!("损坏的设置没能移走：{e}"))?;
            Ok(json!({}))
        }
    }
}

/// 写临时文件、落盘、再改名：写到一半断电，旧的那份还在。
pub fn store(path: &Path, prefs: &Value) -> Result<(), String> {
    let tmp = path.with_extension("tmp");
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600);
    }
    let write = || {
        let mut f = o.open(&tmp)?;
        f.write_all(&serde_json::to_vec_pretty(prefs)?)?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&tmp, path)
    };
    write().map_err(|e: std::io::Error| format!("设置没能存下来：{e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proxy_password_never_reaches_the_file() {
        for (full, plain, pass) in [
            ("HTTP://u:p@h:1", "HTTP://u@h:1", Some("p")),
            ("https://u:p@h:1", "https://u@h:1", Some("p")),
            ("socks5://u:p@h:1", "socks5://u@h:1", Some("p")),
            ("u:a://b@h:1", "u@h:1", Some("a://b")),
            ("http://u:p:w@h:1", "http://u@h:1", Some("p:w")),
            ("u:a@b@h:1", "u@h:1", Some("a@b")),
            ("http://u@h:1", "http://u@h:1", None),
            (" h:8080 ", "h:8080", None),
            ("", "", None),
        ] {
            let (p, w) = split_proxy(full);
            assert_eq!(p, plain);
            assert_eq!(w.as_ref().map(|w| w.as_str()), pass);
            if let Some(w) = w {
                assert_eq!(with_password(&p, &w), full);
            }
        }
    }

    #[test]
    fn unreadable_preferences_are_not_treated_as_an_empty_file() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("core-prefs.json");
        std::fs::create_dir(&file).unwrap();
        // 打不开的设置项须让上层停止保存，避免之后用空对象覆盖它。
        assert!(load(&file).is_err());
    }

    #[test]
    fn saved_file_has_no_codes_and_survives_a_reload() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("core-prefs.json");
        let mut prefs = json!({
            "invite": "SECRET-1", "proxy": "http://u:SECRET-2@h:1", "mcp": [{"env": {"K": "SECRET-3"}}],
            "connections": [{"id": "c1", "url": "wss://x", "invite": "SECRET-4", "inviteText": "SECRET-5", "pending": "SECRET-6", "invites": ["SECRET-7"]}],
            "schedules": [{"id": "s1"}]
        });
        clean(prefs.as_object_mut().unwrap());
        store(&file, &prefs).unwrap();
        let text = std::fs::read_to_string(&file).unwrap();
        assert!(!text.contains("SECRET"), "{text}");
        let back = load(&file).unwrap();
        assert_eq!(back, prefs);
        assert_eq!(back["connections"][0]["url"], "wss://x");
        assert_eq!(back["proxy"], "http://u@h:1");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(file.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        }
        std::fs::write(&file, "{").unwrap();
        assert_eq!(load(&file).unwrap(), json!({}));
        assert!(dir.path().join("core-prefs.broken.json").exists());
    }
}
