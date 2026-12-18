//! Adapted from c2lycloud/c2-cloud-client 162274b, apps/desktop/src-tauri/src/main.rs.
//! Apache-2.0, Copyright 2026 The C2 Cloud authors.
use std::{path::PathBuf, sync::Mutex};
use tauri::{AppHandle, Manager};

/// Files the user themself offered for their cloud container: dropped on the window or
/// chosen in the system's picker. The page may read only these, and only to send them,
/// so nothing shown in the window can make the app read another file of this computer.
fn offered() -> &'static Mutex<std::collections::HashSet<PathBuf>> {
    static O: std::sync::OnceLock<Mutex<std::collections::HashSet<PathBuf>>> =
        std::sync::OnceLock::new();
    O.get_or_init(Default::default)
}

pub(in crate::c2) fn offer(paths: &[PathBuf]) {
    let mut o = offered().lock().unwrap_or_else(|e| e.into_inner());
    if o.len() + paths.len() > 2000 {
        o.clear();
    }
    o.extend(paths.iter().cloned());
}

fn offered_file(path: &str) -> Result<std::fs::File, String> {
    if !offered()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains(std::path::Path::new(path))
    {
        return Err("this file was not dropped or chosen here".into());
    }
    let f = std::fs::File::open(path).map_err(|e| e.to_string())?;
    if !f.metadata().map_err(|e| e.to_string())?.is_file() {
        return Err("a folder cannot be sent; compress it first".into());
    }
    Ok(f)
}

/// The system's file picker, for files to send to the cloud container: their paths.
#[tauri::command]
pub(crate) async fn pick_files(app: AppHandle) -> Vec<String> {
    use tauri_plugin_dialog::DialogExt;
    let paths: Vec<PathBuf> =
        tauri::async_runtime::spawn_blocking(move || app.dialog().file().blocking_pick_files())
            .await
            .ok()
            .flatten()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|p| p.into_path().ok())
            .collect();
    offer(&paths);
    paths.iter().map(|p| p.display().to_string()).collect()
}

/// The name and size of an offered file.
#[tauri::command]
pub(crate) fn file_stat(path: String) -> Result<serde_json::Value, String> {
    let size = offered_file(&path)?
        .metadata()
        .map_err(|e| e.to_string())?
        .len();
    let name = std::path::Path::new(&path)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    Ok(serde_json::json!({ "name": name, "size": size }))
}

/// A part of an offered file (base64), at most 1 MB, from `offset`.
#[tauri::command]
pub(crate) fn file_read(path: String, offset: u64, len: u64) -> Result<String, String> {
    use base64::Engine as _;
    use std::io::{Read, Seek, SeekFrom};
    let mut f = offered_file(&path)?;
    f.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
    let mut buf = Vec::new();
    f.take(len.min(1 << 20))
        .read_to_end(&mut buf)
        .map_err(|e| e.to_string())?;
    Ok(base64::engine::general_purpose::STANDARD.encode(&buf))
}

/// A file coming from the cloud container: written part by part to a name of its own
/// in the Downloads folder, under a temporary name until it is whole.
struct Download {
    file: std::fs::File,
    part: PathBuf,
    dir: PathBuf,
    name: String,
}

fn downloads() -> &'static Mutex<std::collections::HashMap<String, Download>> {
    static D: std::sync::OnceLock<Mutex<std::collections::HashMap<String, Download>>> =
        std::sync::OnceLock::new();
    D.get_or_init(Default::default)
}

/// The files this app finished downloading: the only ones it shows in their folder.
fn downloaded() -> &'static Mutex<std::collections::HashSet<PathBuf>> {
    static D: std::sync::OnceLock<Mutex<std::collections::HashSet<PathBuf>>> =
        std::sync::OnceLock::new();
    D.get_or_init(Default::default)
}

/// The name a file from the container gets on this computer: its last component, with
/// nothing a file system or a shell reads as more than a name, never hidden, never
/// empty, never one of Windows' device names.
fn download_name(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or("");
    let mut clean: String = last
        .chars()
        .map(|c| {
            if c.is_control() || "<>:\"|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    clean = clean
        .trim()
        .trim_start_matches('.')
        .trim_end_matches(['.', ' '])
        .to_string();
    let stem = clean.split('.').next().unwrap_or("").to_ascii_uppercase();
    let device = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.ends_with(|c: char| c.is_ascii_digit()));
    if clean.is_empty() || device {
        clean = format!("file{}{}", if clean.is_empty() { "" } else { "-" }, clean);
    }
    if clean.chars().count() > 150 {
        let ext: String = clean
            .rsplit_once('.')
            .map(|(_, e)| format!(".{e}"))
            .filter(|e| e.chars().count() <= 12)
            .unwrap_or_default();
        clean = clean
            .chars()
            .take(150 - ext.chars().count())
            .collect::<String>()
            + &ext;
    }
    clean
}

/// `report.xlsx`, then `report (1).xlsx`, `report (2).xlsx`…
fn numbered_name(name: &str, n: u32) -> String {
    if n == 0 {
        return name.to_string();
    }
    match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() && ext.chars().count() <= 12 => {
            format!("{stem} ({n}).{ext}")
        }
        _ => format!("{name} ({n})"),
    }
}

/// Start a download: a temporary file in the Downloads folder. The page names the file,
/// never the folder, so nothing shown in the window can write anywhere else.
#[tauri::command]
pub(crate) fn download_begin(app: AppHandle, id: String, name: String) -> Result<(), String> {
    let dir = app.path().download_dir().map_err(|e| e.to_string())?;
    begin_download(dir, id, name)
}

fn begin_download(dir: PathBuf, id: String, name: String) -> Result<(), String> {
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let name = download_name(&name);
    let mut all = downloads().lock().unwrap_or_else(|e| e.into_inner());
    if all.contains_key(&id) {
        return Err("this download is already in progress".into());
    }
    if all.len() >= 8 {
        return Err("too many downloads at once".into());
    }
    let mut made = None;
    for n in 0..1000u32 {
        let part = dir.join(format!(".{}.c2part", numbered_name(&name, n)));
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&part)
        {
            Ok(file) => {
                made = Some((file, part));
                break;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        }
    }
    let (file, part) = made.ok_or("no free name in the Downloads folder")?;
    all.insert(
        id,
        Download {
            file,
            part,
            dir,
            name,
        },
    );
    Ok(())
}

/// The next part of a download (base64, at most 1 MB): the bytes written so far.
#[tauri::command]
pub(crate) fn download_write(id: String, data: String) -> Result<u64, String> {
    use base64::Engine as _;
    use std::io::Write;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|e| e.to_string())?;
    if bytes.len() > 1 << 20 {
        return Err("a part is at most 1 MB".into());
    }
    let mut all = downloads().lock().unwrap_or_else(|e| e.into_inner());
    let d = all.get_mut(&id).ok_or("this download is not known here")?;
    d.file.write_all(&bytes).map_err(|e| e.to_string())?;
    d.file
        .metadata()
        .map(|m| m.len())
        .map_err(|e| e.to_string())
}

/// End a download. Whole (`ok`): it takes a free name in the Downloads folder, which is
/// returned; nothing there is overwritten. Otherwise what was written is removed.
#[tauri::command]
pub(crate) fn download_end(id: String, ok: bool) -> Result<String, String> {
    let Some(d) = downloads()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&id)
    else {
        return Err("this download is not known here".into());
    };
    let result = if ok { d.file.sync_all() } else { Ok(()) };
    // Windows may prevent deleting a file while its handle is open.
    drop(d.file);
    if !ok || result.is_err() {
        let _ = std::fs::remove_file(&d.part);
        return result.map(|_| String::new()).map_err(|e| e.to_string());
    }
    for n in 0..1000u32 {
        let to = d.dir.join(numbered_name(&d.name, n));
        // A hard link fails when the name is taken, where a rename would replace it.
        match std::fs::hard_link(&d.part, &to) {
            Ok(()) => {
                let _ = std::fs::remove_file(&d.part);
                downloaded()
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(to.clone());
                return Ok(to.display().to_string());
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => {
                let _ = std::fs::remove_file(&d.part);
                return Err(e.to_string());
            }
        }
    }
    let _ = std::fs::remove_file(&d.part);
    Err("no free name in the Downloads folder".into())
}

/// Show a file this app downloaded in its folder (Finder, Explorer, the file manager).
fn spawn_and_reap_with(
    command: &mut std::process::Command,
    reaped: impl FnOnce(std::process::ExitStatus) + Send + 'static,
) -> Result<(), String> {
    let mut child = command.spawn().map_err(|e| e.to_string())?;
    std::thread::spawn(move || {
        if let Ok(status) = child.wait() {
            reaped(status);
        }
    });
    Ok(())
}

fn spawn_and_reap(command: &mut std::process::Command) -> Result<(), String> {
    spawn_and_reap_with(command, |_| {})
}

#[tauri::command]
pub(crate) fn download_show(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if !downloaded()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains(&p)
    {
        return Err("this file was not downloaded here".into());
    }
    #[cfg(target_os = "macos")]
    let r = spawn_and_reap(std::process::Command::new("open").arg("-R").arg(&p));
    #[cfg(windows)]
    let r = spawn_and_reap(
        std::process::Command::new("explorer").arg(format!("/select,{}", p.display())),
    );
    #[cfg(all(unix, not(target_os = "macos")))]
    let r = spawn_and_reap(std::process::Command::new("xdg-open").arg(p.parent().unwrap_or(&p)));
    r
}

#[cfg(test)]
mod download_tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn spawned_file_manager_process_is_waited_in_background() {
        let (tx, rx) = std::sync::mpsc::channel();
        let result = spawn_and_reap_with(
            std::process::Command::new("/bin/sh")
                .arg("-c")
                .arg("exit 7"),
            move |status| {
                let _ = tx.send(status.code());
            },
        );
        result.unwrap();
        assert_eq!(rx.recv().unwrap(), Some(7));
    }

    #[test]
    fn repeated_download_id_leaves_only_its_original_part() {
        let scratch = tempfile::tempdir().unwrap();
        let dir = scratch.path().to_path_buf();
        let id = "duplicate-id-for-download-test";
        begin_download(dir.clone(), id.into(), "report.txt".into()).unwrap();
        download_write(id.into(), "aGVsbG8=".into()).unwrap();
        let repeated = begin_download(dir.clone(), id.into(), "another.txt".into());
        let output = download_end(id.into(), true).unwrap();
        assert!(repeated.is_err());
        assert_eq!(std::fs::read(output).unwrap(), b"hello");
        assert_eq!(std::fs::read_dir(dir).unwrap().count(), 1);
    }
}
