//! fs.* / dlg.open / ws.*：文件读写、系统对话框、用系统默认程序打开或在 Finder / 资源管理器里显示。

use super::{b64, data_dir, expand, home, payload, s, shown, R, READ_MAX};
use base64::Engine;
use serde_json::{json, Value};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::UNIX_EPOCH;
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

fn mtime_ms(m: &std::fs::Metadata) -> f64 {
    m.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0)
}

fn kind(ft: &std::fs::FileType) -> &'static str {
    if ft.is_symlink() {
        "link"
    } else if ft.is_dir() {
        "dir"
    } else if ft.is_file() {
        "file"
    } else {
        "other"
    }
}

#[cfg(unix)]
fn mode(m: &std::fs::Metadata) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    m.permissions().mode() & 0o7777
}
#[cfg(not(unix))]
fn mode(m: &std::fs::Metadata) -> u32 {
    if m.permissions().readonly() {
        0o444
    } else {
        0o644
    }
}

const PACKAGE_EXT: [&str; 11] = [
    "app",
    "bundle",
    "framework",
    "plugin",
    "kext",
    "pkg",
    "xcodeproj",
    "xcworkspace",
    "photoslibrary",
    "rtfd",
    "playground",
];

fn is_package(p: &Path) -> bool {
    cfg!(target_os = "macos")
        && p.is_dir()
        && p.extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| PACKAGE_EXT.contains(&e.to_ascii_lowercase().as_str()))
}

fn path_arg(a: &Value, base: &Path) -> Result<PathBuf, String> {
    let p = s(a, "path").filter(|p| !p.is_empty()).ok_or("缺少 path")?;
    Ok(expand(p, base))
}

fn stat(a: &Value) -> R {
    let p = path_arg(a, &home())?;
    let Ok(lm) = std::fs::symlink_metadata(&p) else {
        return Ok(json!({ "exists": false, "path": shown(&p) }));
    };
    let is_link = lm.file_type().is_symlink();
    let (m, broken) = match std::fs::metadata(&p) {
        Ok(m) => (m, false),
        Err(_) => (lm.clone(), is_link),
    };
    let ty = if m.is_dir() {
        "dir"
    } else if m.is_file() {
        "file"
    } else {
        "other"
    };
    Ok(json!({
        "exists": true, "path": shown(&p), "type": ty, "isLink": is_link, "broken": broken,
        "size": m.len(), "mtimeMs": mtime_ms(&m), "mode": mode(&m),
        "realpath": shown(&std::fs::canonicalize(&p).unwrap_or(p.clone())), "isPackage": is_package(&p),
    }))
}

fn read(a: &Value) -> R {
    let p = path_arg(a, &home())?;
    let off = a["offset"].as_u64().unwrap_or(0);
    let want = a["length"].as_i64().unwrap_or(-1);
    if want > READ_MAX as i64 {
        return Err(format!("单次最多读 {READ_MAX} 字节"));
    }
    let mut f = std::fs::File::open(&p).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            "文件不存在".to_string()
        } else {
            e.to_string()
        }
    })?;
    let m = f.metadata().map_err(|e| e.to_string())?;
    if m.is_dir() {
        return Err("是文件夹，不是文件".into());
    }
    let size = m.len();
    let len = if want < 0 {
        READ_MAX.min(size.saturating_sub(off))
    } else {
        want as u64
    };
    f.seek(SeekFrom::Start(off)).map_err(|e| e.to_string())?;
    let mut buf = Vec::with_capacity(len as usize);
    f.take(len)
        .read_to_end(&mut buf)
        .map_err(|e| e.to_string())?;
    let n = buf.len() as u64;
    Ok(
        json!({ "b64": b64().encode(&buf), "offset": off, "length": n, "size": size, "eof": off + n >= size, "mtimeMs": mtime_ms(&m) }),
    )
}

static WRITE_TEMP_ID: AtomicU64 = AtomicU64::new(0);

/// 同一个文件的写入一个接一个来：Windows 上几个线程同时把临时文件改名盖到同一个文件，或者一边查它是不是链接
/// 一边被别人改名盖掉，都会拿到「拒绝访问」。按路径的哈希分到固定的 64 把锁里，不随文件数涨。
fn path_lock(p: &Path) -> std::sync::MutexGuard<'static, ()> {
    use std::hash::{Hash, Hasher};
    static LOCKS: [std::sync::Mutex<()>; 64] = [const { std::sync::Mutex::new(()) }; 64];
    let mut h = std::collections::hash_map::DefaultHasher::new();
    p.hash(&mut h);
    LOCKS[(h.finish() % 64) as usize]
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// 指向的文件还不存在时 canonicalize 会失败：顺着链接一层层找到最后要写的位置（相对路径按链接所在目录算）。
/// 不是链接就是它本身；绕成环的链接最后会写失败，不会把链接换掉。
fn link_target(p: &Path) -> PathBuf {
    let mut cur = p.to_path_buf();
    for _ in 0..40 {
        let Ok(to) = std::fs::read_link(&cur) else {
            break;
        };
        cur = match cur.parent() {
            Some(dir) => dir.join(to),
            None => to,
        };
    }
    cur
}

fn atomic_write(p: &Path, data: &[u8], _private: bool) -> std::io::Result<()> {
    let _queue = path_lock(p);
    // 符号链接写到它指的那个文件里，链接本身留着（改名盖上去会把链接换成普通文件）
    // 普通文件不去 canonicalize：它要打开目标文件，Windows 上正好碰上别的线程改名盖掉这个文件时，
    // 拿到的是被替换的旧文件的路径 C:\$Extend\$Deleted\…，临时文件就建到那里去了（拒绝访问）。
    let link = std::fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_symlink());
    let target = if link {
        std::fs::canonicalize(p).unwrap_or_else(|_| link_target(p))
    } else {
        p.to_path_buf()
    };
    let p = target.as_path();
    let (tmp, mut file) = loop {
        let id = WRITE_TEMP_ID.fetch_add(1, Ordering::Relaxed);
        let tmp = p.with_file_name(format!(".c2tmp-{}-{id}", std::process::id()));
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        if _private {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        match options.open(&tmp) {
            Ok(file) => break (tmp, file),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    };
    let result = (|| {
        #[cfg(unix)]
        if let (false, Ok(m)) = (_private, std::fs::metadata(p)) {
            file.set_permissions(m.permissions())?;
        }
        file.write_all(data)?;
        drop(file);
        std::fs::rename(&tmp, p)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(tmp);
    }
    result
}

/// 相对路径写进数据目录；绝对路径哪里都行，自动建父目录，非追加时先写临时文件再改名。
/// 数据目录里的只给本人读写（MCP 列表、扩展的密钥）；别处改已有的文件时沿用它原来的权限（脚本的可执行位）。
fn write(a: &Value) -> R {
    let base = data_dir();
    let p = path_arg(a, &base)?;
    let data = payload(a)?;
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let mut opt = std::fs::OpenOptions::new();
    opt.create(true);
    let private = cfg!(unix) && p.starts_with(&base);
    #[cfg(unix)]
    if private {
        use std::os::unix::fs::OpenOptionsExt;
        opt.mode(0o600);
    }
    if a["append"].as_bool() == Some(true) {
        let mut f = opt.append(true).open(&p).map_err(|e| e.to_string())?;
        f.write_all(&data).map_err(|e| e.to_string())?;
    } else {
        atomic_write(&p, &data, private).map_err(|e| e.to_string())?;
    }
    Ok(json!({ "path": shown(&p), "length": data.len() }))
}

fn list(a: &Value) -> R {
    let p = path_arg(a, &data_dir())?;
    let rd = std::fs::read_dir(&p).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            "文件夹不存在".to_string()
        } else {
            e.to_string()
        }
    })?;
    let mut entries = vec![];
    for e in rd.flatten() {
        let Ok(ft) = e.file_type() else { continue };
        let m = e.metadata().ok();
        entries.push(json!({
            "name": e.file_name().to_string_lossy(), "type": kind(&ft),
            "size": m.as_ref().map(|m| m.len()).unwrap_or(0), "mtimeMs": m.as_ref().map(mtime_ms).unwrap_or(0.0),
        }));
    }
    Ok(json!({ "path": shown(&p), "entries": entries }))
}

fn remove(a: &Value) -> R {
    let p = path_arg(a, &data_dir())?;
    let Ok(m) = std::fs::symlink_metadata(&p) else {
        return Ok(json!({ "removed": false }));
    };
    let r = if m.is_dir() {
        if a["recursive"].as_bool() == Some(true) {
            std::fs::remove_dir_all(&p)
        } else {
            std::fs::remove_dir(&p)
        }
    } else {
        std::fs::remove_file(&p)
    };
    r.map_err(|e| e.to_string())?;
    Ok(json!({ "removed": true }))
}

fn save_as(app: &AppHandle, a: &Value) -> R {
    let data = payload(a)?;
    let mut d = app.dialog().file();
    if let Some(n) = s(a, "name") {
        d = d.set_file_name(n);
    }
    if let Some(dir) = dirs::download_dir() {
        d = d.set_directory(dir);
    }
    let Some(fp) = d.blocking_save_file() else {
        return Ok(json!({ "cancelled": true }));
    };
    let p = fp.into_path().map_err(|e| e.to_string())?;
    std::fs::write(&p, &data).map_err(|e| e.to_string())?;
    Ok(json!({ "path": shown(&p) }))
}

/// dirsOnly 只选文件夹；dirs（文件和文件夹都能选）各平台对话框不统一，退成选文件。
fn dlg_open(app: &AppHandle, a: &Value) -> R {
    let multiple = a["multiple"].as_bool() == Some(true);
    let mut d = app.dialog().file();
    if let Some(t) = s(a, "title") {
        d = d.set_title(t);
    }
    let picked: Option<Vec<tauri_plugin_dialog::FilePath>> =
        if a["dirsOnly"].as_bool() == Some(true) {
            if multiple {
                d.blocking_pick_folders()
            } else {
                d.blocking_pick_folder().map(|p| vec![p])
            }
        } else if multiple {
            d.blocking_pick_files()
        } else {
            d.blocking_pick_file().map(|p| vec![p])
        };
    let Some(list) = picked else {
        return Ok(json!({ "cancelled": true }));
    };
    let paths: Vec<String> = list
        .into_iter()
        .filter_map(|p| p.into_path().ok())
        .map(|p| shown(&p))
        .collect();
    Ok(json!({ "paths": paths }))
}

/// 访达 / 资源管理器里复制的文件。网页的粘贴事件只给文件名和内容，路径要从系统剪贴板拿。没有文件就是空的。
pub fn clip_files() -> R {
    let list = arboard::Clipboard::new()
        .and_then(|mut c| c.get().file_list())
        .unwrap_or_default();
    let files: Vec<Value> = list
        .iter()
        .filter_map(|p| {
            let m = std::fs::metadata(p).ok()?;
            Some(json!({ "path": shown(p), "dir": m.is_dir(), "size": m.len() }))
        })
        .collect();
    Ok(json!({ "files": files }))
}

pub fn handle(app: &AppHandle, op: &str, a: &Value) -> R {
    match op {
        "fs.stat" => stat(a),
        "fs.read" => read(a),
        "fs.write" => write(a),
        "fs.list" => list(a),
        "fs.remove" => remove(a),
        "fs.saveAs" => save_as(app, a),
        "dlg.open" => dlg_open(app, a),
        _ => Err(format!("unknown op {op}")),
    }
}

const RUNNABLE_EXT: [&str; 14] = [
    "app", "command", "sh", "tool", "pkg", "mpkg", "workflow", "scpt", "exe", "msi", "bat", "cmd",
    "ps1", "vbs",
];

/// 打开前分一下类：程序、脚本、安装包只在文件管理器里选中，不直接运行；其余交给系统默认程序。
fn classify(a: &Value) -> R {
    let p = path_arg(a, &home())?;
    let m = std::fs::metadata(&p).map_err(|_| format!("文件不存在：{}", p.display()))?;
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let kind = if m.is_dir() && !is_package(&p) {
        "dir"
    } else {
        "file"
    };
    let runnable = RUNNABLE_EXT.contains(&ext.as_str())
        || (cfg!(unix) && m.is_file() && ext.is_empty() && mode(&m) & 0o111 != 0);
    if runnable {
        return Ok(
            json!({ "action": "reveal", "kind": kind, "path": shown(&p), "reason": "程序和脚本不直接运行" }),
        );
    }
    Ok(json!({ "action": "open", "kind": kind, "path": shown(&p) }))
}

pub fn ws(app: &AppHandle, op: &str, a: &Value) -> R {
    let c = classify(a)?;
    let p = path_arg(a, &home())?;
    match op {
        "ws.classify" => Ok(c),
        "ws.reveal" => {
            app.opener()
                .reveal_item_in_dir(&p)
                .map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true }))
        }
        _ => {
            if c["action"] != "open" {
                return Err(format!(
                    "打不开，只能在文件管理器里显示（{}）",
                    c["reason"].as_str().unwrap_or("")
                ));
            }
            app.opener()
                .open_path(p.to_string_lossy(), None::<&str>)
                .map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true }))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Barrier};

    #[test]
    fn lists_a_relative_directory_inside_app_data() {
        let dir = tempfile::tempdir_in(data_dir()).unwrap();
        std::fs::write(dir.path().join("preview.txt"), "hello").unwrap();
        let args = json!({ "path": dir.path().file_name().unwrap().to_str().unwrap() });
        let result = list(&args).unwrap();
        assert_eq!(result["path"], shown(dir.path()));
        assert_eq!(result["entries"][0]["name"], "preview.txt");
    }

    #[cfg(unix)]
    #[test]
    fn writing_through_a_symlink_keeps_the_link() {
        let dir = tempfile::tempdir().unwrap();
        let (file, link) = (dir.path().join("AGENTS.md"), dir.path().join("CLAUDE.md"));
        std::fs::write(&file, "old").unwrap();
        std::os::unix::fs::symlink("AGENTS.md", &link).unwrap();
        write(&json!({ "path": link.to_str().unwrap(), "text": "new" })).unwrap();
        assert!(std::fs::symlink_metadata(&link).unwrap().is_symlink());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "new");
    }

    #[cfg(unix)]
    #[test]
    fn writing_through_a_dangling_symlink_creates_the_target() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("shared")).unwrap();
        let (file, link) = (
            dir.path().join("shared/AGENTS.md"),
            dir.path().join("CLAUDE.md"),
        );
        std::os::unix::fs::symlink("shared/AGENTS.md", &link).unwrap();
        write(&json!({ "path": link.to_str().unwrap(), "text": "new" })).unwrap();
        assert!(std::fs::symlink_metadata(&link).unwrap().is_symlink());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "new");
    }

    #[test]
    fn concurrent_writes_to_same_path_succeed_and_leave_complete_contents() {
        // 一轮在 Windows 上只是有时撞上（几个线程同时改名盖同一个文件），多跑几轮才稳
        for _ in 0..100 {
            concurrent_round();
        }
    }

    fn concurrent_round() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("same.txt");
        let barrier = Arc::new(Barrier::new(12));
        let joins: Vec<_> = (0..12)
            .map(|i| {
                let path = path.clone();
                let barrier = barrier.clone();
                std::thread::spawn(move || {
                    let text = format!("{}:{}", i, "x".repeat(65536));
                    barrier.wait();
                    write(&json!({ "path": path, "text": text.clone() })).map(|_| text.into_bytes())
                })
            })
            .collect();
        let mut expected = Vec::new();
        for join in joins {
            expected.push(join.join().unwrap().unwrap());
        }
        let actual = std::fs::read(&path).unwrap();
        assert!(expected.contains(&actual));
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
