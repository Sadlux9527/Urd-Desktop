use crate::quick_entry::SUPPRESS_BLUR;
use ring::rand::{SecureRandom, SystemRandom};
use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::atomic::Ordering,
    thread,
    time::Duration,
};
use tauri::{
    ipc::{InvokeBody, Request, Response},
    AppHandle, Manager,
};

fn directory(app: &AppHandle) -> PathBuf {
    std::env::temp_dir().join(format!("{}-quick-shots", app.config().identifier))
}

pub fn clear(app: &AppHandle) {
    let dir = directory(app);
    if dir.symlink_metadata().is_ok_and(|m| m.is_dir()) {
        let _ = fs::remove_dir_all(dir);
    }
}

fn new_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = directory(app);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    if !dir.symlink_metadata().is_ok_and(|m| m.is_dir()) {
        return Err("无法创建截图目录".into());
    }
    let mut id = [0; 16];
    SystemRandom::new()
        .fill(&mut id)
        .map_err(|e| e.to_string())?;
    Ok(dir.join(format!("{:032x}.png", u128::from_le_bytes(id))))
}

fn checked(dir: &Path, path: &Path) -> io::Result<()> {
    if path.parent() != Some(dir)
        || path.file_name().is_none()
        || !dir.symlink_metadata().is_ok_and(|m| m.is_dir())
        || !path.symlink_metadata()?.is_file()
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "无效的临时截图",
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn quick_entry_read(app: AppHandle, path: PathBuf) -> Result<Response, String> {
    checked(&directory(&app), &path).map_err(|e| e.to_string())?;
    fs::read(path).map(Response::new).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn quick_entry_delete(app: AppHandle, path: PathBuf) -> Result<(), String> {
    delete(&directory(&app), &path)
}

fn delete(dir: &Path, path: &Path) -> Result<(), String> {
    match checked(dir, path).and_then(|_| fs::remove_file(path)) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result.map_err(|e| e.to_string()),
    }
}

#[tauri::command]
pub async fn quick_entry_save(app: AppHandle, request: Request<'_>) -> Result<PathBuf, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("没有图片".into());
    };
    let path = new_path(&app)?;
    fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(path)
}

#[tauri::command]
pub fn quick_entry_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    tauri_plugin_opener::open_url(
        "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(any(target_os = "macos", test))]
fn capture_result(
    code: Option<i32>,
    nonempty: bool,
    stderr: &str,
    allowed: bool,
) -> Result<bool, String> {
    if !allowed {
        return Err("screen-permission".into());
    }
    if code == Some(0) {
        return Ok(nonempty);
    }
    let stderr = stderr.trim();
    let message = stderr.to_ascii_lowercase();
    if code == Some(1)
        && !nonempty
        && (message.is_empty() || message.contains("cancel") || message.contains("取消"))
    {
        return Ok(false);
    }
    if [
        "could not create image",
        "not allowed",
        "permission denied",
        "not permitted",
    ]
    .iter()
    .any(|s| message.contains(s))
    {
        Err("screen-permission".into())
    } else if stderr.is_empty() {
        Err("系统截图失败，请重试".into())
    } else {
        Err(stderr.into())
    }
}

#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
}

#[cfg(target_os = "macos")]
fn capture(path: &Path) -> Result<bool, String> {
    let output = std::process::Command::new("/usr/sbin/screencapture")
        .args(["-i", "-x", "-t", "png"])
        .arg(path)
        .output()
        .map_err(|e| e.to_string())?;
    let nonempty = path.metadata().is_ok_and(|m| m.is_file() && m.len() > 0);
    capture_result(
        output.status.code(),
        nonempty,
        &String::from_utf8_lossy(&output.stderr),
        unsafe { CGPreflightScreenCaptureAccess() },
    )
}

#[cfg(any(windows, test))]
fn clipboard_poll<T>(
    sequence: u32,
    current: u32,
    read: impl FnOnce() -> Result<T, arboard::Error>,
) -> Result<(u32, Option<T>), String> {
    if current == sequence {
        return Ok((sequence, None));
    }
    match read() {
        Ok(img) => Ok((current, Some(img))),
        Err(arboard::Error::ClipboardOccupied) => Ok((sequence, None)),
        Err(arboard::Error::ContentNotAvailable) => Ok((current, None)),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(any(windows, test))]
fn keep_waiting(cancelled: bool, elapsed: Duration) -> Result<bool, String> {
    const TIMEOUT: Duration = Duration::from_secs(60);
    if cancelled {
        Ok(false)
    } else if elapsed >= TIMEOUT {
        Err("capture-timeout".into())
    } else {
        Ok(true)
    }
}

#[cfg(windows)]
static CANCEL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg(windows)]
pub fn cancel() {
    CANCEL.store(true, Ordering::Release);
}

#[cfg(windows)]
fn capture(path: &Path) -> Result<bool, String> {
    use std::time::Instant;
    use windows::Win32::{
        System::DataExchange::GetClipboardSequenceNumber,
        UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_ESCAPE},
    };

    const POLL: Duration = Duration::from_millis(250);
    const KEY_POLL: Duration = Duration::from_millis(50);
    const ESC_GRACE: Duration = Duration::from_millis(200);
    let mut sequence = unsafe { GetClipboardSequenceNumber() };
    if CANCEL.load(Ordering::Acquire) {
        return Ok(false);
    }
    tauri_plugin_opener::open_url("ms-screenclip:", None::<&str>).map_err(|e| {
        log::warn!("打不开系统截图工具: {e}");
        "screenclip-unavailable"
    })?;
    let start = Instant::now();
    let mut next = POLL;
    loop {
        thread::sleep(KEY_POLL);
        let elapsed = start.elapsed();
        let esc = elapsed >= ESC_GRACE && unsafe { GetAsyncKeyState(VK_ESCAPE.0.into()) } < 0;
        if !keep_waiting(CANCEL.load(Ordering::Acquire) || esc, elapsed)? {
            return Ok(false);
        }
        if elapsed < next {
            continue;
        }
        next = elapsed + POLL;
        let current = unsafe { GetClipboardSequenceNumber() };
        let (updated, img) = clipboard_poll(sequence, current, || {
            arboard::Clipboard::new().and_then(|mut c| c.get_image())
        })?;
        sequence = updated;
        let Some(img) = img else { continue };
        image::save_buffer(
            path,
            &img.bytes,
            img.width as u32,
            img.height as u32,
            image::ExtendedColorType::Rgba8,
        )
        .map_err(|e| e.to_string())?;
        return Ok(true);
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
fn capture(_: &Path) -> Result<bool, String> {
    Err("请粘贴图片".into())
}

#[tauri::command]
pub async fn quick_entry_capture(app: AppHandle) -> Result<Option<PathBuf>, String> {
    let w = app
        .get_webview_window("quick-entry")
        .ok_or("找不到快速输入窗口")?;
    let path = new_path(&app)?;
    if SUPPRESS_BLUR.swap(true, Ordering::AcqRel) {
        return Err("正在截图".into());
    }
    #[cfg(windows)]
    CANCEL.store(false, Ordering::Release);
    let result = tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        if !unsafe { CGPreflightScreenCaptureAccess() } {
            unsafe { CGRequestScreenCaptureAccess() };
            return Err("screen-permission".into());
        }
        w.hide().map_err(|e| e.to_string())?;
        // 避开窗口隐藏动画，防止截到输入条。
        thread::sleep(Duration::from_millis(150));
        match capture(&path) {
            Ok(true) => Ok(Some(path)),
            other => {
                let _ = fs::remove_file(path);
                other.map(|_| None)
            }
        }
    })
    .await;
    if let Some(w) = app.get_webview_window("quick-entry") {
        let _ = w.show();
        let _ = w.set_focus();
    }
    SUPPRESS_BLUR.store(false, Ordering::Release);
    result.map_err(|e| e.to_string())?
}

#[test]
fn quick_capture_outcomes() {
    assert_eq!(capture_result(Some(0), true, "", true), Ok(true));
    assert_eq!(capture_result(Some(0), false, "", true), Ok(false));
    for stderr in ["", "  \n", "User cancelled"] {
        assert_eq!(capture_result(Some(1), false, stderr, true), Ok(false));
    }
    assert_eq!(
        capture_result(Some(1), false, "busy", true).unwrap_err(),
        "busy"
    );
    assert_ne!(
        capture_result(None, false, "", true).unwrap_err(),
        "screen-permission"
    );
    assert!(capture_result(Some(1), true, "", true).is_err());
}

#[test]
fn quick_capture_permission() {
    assert_eq!(
        capture_result(Some(0), true, "", false).unwrap_err(),
        "screen-permission"
    );
    for stderr in ["could not create image", "Not allowed"] {
        assert_eq!(
            capture_result(Some(1), false, stderr, true).unwrap_err(),
            "screen-permission"
        );
    }
}

#[test]
fn quick_capture_clipboard() {
    use arboard::Error::{ClipboardOccupied, ContentNotAvailable};
    let (seq, img) = clipboard_poll::<&str>(1, 2, || Err(ContentNotAvailable)).unwrap();
    assert_eq!((seq, img), (2, None));
    assert_eq!(
        clipboard_poll::<&str>(seq, 2, || panic!()).unwrap(),
        (2, None)
    );
    let (seq, img) = clipboard_poll::<&str>(seq, 3, || Err(ClipboardOccupied)).unwrap();
    assert_eq!((seq, img), (2, None));
    assert_eq!(
        clipboard_poll(seq, 3, || Ok("png")).unwrap(),
        (3, Some("png"))
    );
}

#[test]
fn quick_capture_timeout() {
    assert_eq!(keep_waiting(false, Duration::ZERO), Ok(true));
    assert_eq!(keep_waiting(true, Duration::ZERO), Ok(false));
    assert_eq!(
        keep_waiting(false, Duration::MAX).unwrap_err(),
        "capture-timeout"
    );
}

#[test]
fn quick_capture_only_direct_files() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("shots");
    std::fs::create_dir(&dir).unwrap();
    let outside = tmp.path().join("other.png");
    let inside = dir.join("shot.png");
    std::fs::write(&outside, b"outside").unwrap();
    std::fs::write(&inside, b"inside").unwrap();
    assert!(checked(&dir, &inside).is_ok());
    assert!(checked(&dir, &outside).is_err());
    assert!(checked(&dir, &dir.join("../shots/shot.png")).is_err());
    #[cfg(unix)]
    {
        let link = dir.join("link.png");
        std::os::unix::fs::symlink(&outside, &link).unwrap();
        assert!(checked(&dir, &link).is_err());
        assert!(delete(&dir, &link).is_err());
        let alias = tmp.path().join("alias");
        std::os::unix::fs::symlink(&dir, &alias).unwrap();
        assert!(checked(&alias, &alias.join("shot.png")).is_err());
    }
    let sub = dir.join("sub");
    fs::create_dir(&sub).unwrap();
    for bad in [
        &outside,
        &dir.join(".."),
        &dir.join("../missing"),
        &sub,
        &sub.join("missing"),
    ] {
        assert!(delete(&dir, bad).is_err());
    }
    delete(&dir, &inside).unwrap();
    assert!(!inside.exists());
    delete(&dir, &inside).unwrap();
    assert_eq!(fs::read(outside).unwrap(), b"outside");
}
