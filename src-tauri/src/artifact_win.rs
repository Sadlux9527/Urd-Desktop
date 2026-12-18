use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Mutex,
};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

static OPENING: AtomicUsize = AtomicUsize::new(0);

pub fn opening() -> bool {
    OPENING.load(Ordering::Acquire) != 0
}

struct Opening;

impl Drop for Opening {
    fn drop(&mut self) {
        OPENING.fetch_sub(1, Ordering::AcqRel);
    }
}

pub fn open(app: &AppHandle, id: String) {
    let app = app.clone();
    OPENING.fetch_add(1, Ordering::AcqRel);
    let opening = Opening;
    // Windows 单实例回调在窗口消息里执行，同步创建 WebView2 会死锁。
    tauri::async_runtime::spawn_blocking(move || {
        static OPEN: Mutex<()> = Mutex::new(());
        let _guard = OPEN.lock().unwrap_or_else(|e| e.into_inner());
        let result = open_or_focus(&app, &id);
        drop(opening);
        if let Err(e) = result {
            log::warn!("成品窗口没建起来：{e}");
        }
        // 建窗失败，或窗口在聚焦完成前就已关闭，Destroyed 当时还看得见 OPENING。
        let label = format!("artifact-{id}");
        if app.get_webview_window(&label).is_none() {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                if handle.get_webview_window(&label).is_none() {
                    crate::c2::artifact_closed(&handle, &label);
                }
            });
        }
    });
}

fn open_or_focus(app: &AppHandle, id: &str) -> tauri::Result<()> {
    let label = format!("artifact-{id}");
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.unminimize();
        w.show()?;
        let _ = w.set_focus();
        return Ok(());
    }
    let path = crate::native::data_dir()
        .join("artifacts")
        .join(id)
        .join("meta.json");
    let meta = std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok());
    let title = meta
        .as_ref()
        .and_then(|m| m["title"].as_str())
        .filter(|t| !t.is_empty())
        .unwrap_or(id);
    let url = WebviewUrl::App(format!("index.html?artifact={id}").into());
    let w = WebviewWindowBuilder::new(app, label, url)
        .title(title)
        .inner_size(960.0, 700.0)
        .disable_drag_drop_handler()
        .build()?;
    let _ = w.set_focus();
    Ok(())
}
