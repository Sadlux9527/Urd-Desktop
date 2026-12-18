use crate::{
    c2::core_prefs,
    open_intent::{OpenIntent, OpenIntents},
};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};
use tauri::{AppHandle, LogicalSize, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_global_shortcut::{
    Code, Error as ShortcutError, GlobalShortcutExt, Modifiers, Shortcut,
};

const LABEL: &str = "quick-entry";
const WIDTH: f64 = 620.0;
pub static SUPPRESS_BLUR: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Default, serde::Serialize)]
pub struct ShortcutStatus {
    shortcut: Option<String>,
    active: bool,
    error: Option<String>,
}

fn registration_error(error: ShortcutError) -> String {
    // 插件把 global-hotkey 的错误转换成了 Display 字符串。
    match error {
        ShortcutError::GlobalHotkey(s)
            if s.contains("Unknown scancode") || s.contains("Unknown VKCode") =>
        {
            "暂不支持这个按键，请换一个组合"
        }
        ShortcutError::GlobalHotkey(s) if s == "Failed to watch media key event" => {
            "无法监听媒体键，请换一个组合"
        }
        ShortcutError::GlobalHotkey(s) if s.starts_with("HotKey already registered:") => {
            "快捷键已被占用，请换一个组合"
        }
        ShortcutError::GlobalHotkey(_) => "快捷键无法注册，可能已被占用",
        _ => "快捷键注册失败，请重试",
    }
    .into()
}

fn validate(raw: &str) -> Result<Shortcut, String> {
    let key: Shortcut = raw.parse().map_err(|_| "请同时按下修饰键和一个普通键")?;
    let mods = key.mods;
    if !mods.intersects(Modifiers::CONTROL | Modifiers::ALT | Modifiers::SUPER) {
        return Err("快捷键需要 Ctrl、Alt 或 Cmd/Win".into());
    }
    let reserved = match key.key {
        Code::Space => [Modifiers::SUPER, Modifiers::CONTROL, Modifiers::ALT].contains(&mods),
        Code::KeyQ => {
            mods == Modifiers::SUPER
                || (cfg!(target_os = "macos") && mods == Modifiers::CONTROL | Modifiers::SUPER)
        }
        Code::KeyW | Code::KeyH | Code::KeyM => mods == Modifiers::SUPER,
        Code::Tab => mods == Modifiers::SUPER || mods == Modifiers::ALT,
        Code::F4 => mods == Modifiers::ALT,
        Code::Delete => mods == Modifiers::CONTROL | Modifiers::ALT,
        Code::KeyC | Code::KeyV | Code::KeyX | Code::KeyZ | Code::KeyA => {
            mods == Modifiers::CONTROL || (cfg!(target_os = "macos") && mods == Modifiers::SUPER)
        }
        #[cfg(windows)]
        Code::KeyL | Code::KeyD => mods == Modifiers::SUPER,
        #[cfg(target_os = "macos")]
        Code::Digit3 | Code::Digit4 | Code::Digit5 => mods == Modifiers::SUPER | Modifiers::SHIFT,
        _ => false,
    };
    if reserved {
        return Err("这是系统快捷键，请换一个组合".into());
    }
    Ok(key)
}

fn saved(app: &AppHandle) -> Result<Option<String>, String> {
    Ok(
        core_prefs(app.clone(), app.state(), None)?["quickEntryShortcut"]
            .as_str()
            .map(str::to_owned),
    )
}

pub fn restore(app: &AppHandle) -> Result<(), String> {
    let mut status = ShortcutStatus::default();
    let result = saved(app).and_then(|shortcut| {
        status.shortcut = shortcut;
        if let Some(raw) = &status.shortcut {
            app.global_shortcut()
                .register(validate(raw)?)
                .map_err(registration_error)?;
            status.active = true;
        }
        Ok(())
    });
    status.error = result.as_ref().err().cloned();
    app.manage(Mutex::new(status));
    result
}

#[tauri::command]
pub fn quick_entry_get_shortcut(state: tauri::State<Mutex<ShortcutStatus>>) -> ShortcutStatus {
    state.lock().unwrap().clone()
}

#[tauri::command]
pub fn quick_entry_set_shortcut(app: AppHandle, shortcut: Option<String>) -> Result<(), String> {
    let manager = app.global_shortcut();
    let state = app.state::<Mutex<ShortcutStatus>>();
    let mut status = state.lock().unwrap();
    let old = status
        .shortcut
        .as_deref()
        .filter(|_| status.active)
        .map(validate)
        .transpose()?;
    let new = shortcut.as_deref().map(validate).transpose()?;
    // 先试新键，冲突时旧键仍可用。
    if new != old {
        if let Some(key) = new {
            manager.register(key).map_err(registration_error)?;
        }
    }
    let patch = [("quickEntryShortcut".into(), serde_json::json!(shortcut))]
        .into_iter()
        .collect();
    if let Err(e) = core_prefs(app.clone(), app.state(), Some(patch)) {
        if let Some(key) = new.filter(|_| new != old) {
            let _ = manager.unregister(key);
        }
        return Err(e);
    }
    *status = ShortcutStatus {
        shortcut,
        active: new.is_some(),
        error: None,
    };
    if let Some(key) = old.filter(|_| new != old) {
        if let Err(e) = manager.unregister(key) {
            log::warn!("快速输入旧快捷键没能注销：{e}");
        }
    }
    Ok(())
}

#[tauri::command]
pub fn quick_entry_toggle(app: AppHandle) {
    // Windows 窗口消息回调里不能同步建 WebView2。
    tauri::async_runtime::spawn_blocking(move || {
        static TOGGLE: Mutex<()> = Mutex::new(());
        let _guard = TOGGLE.lock().unwrap_or_else(|e| e.into_inner());
        if let Err(e) = toggle(&app) {
            log::warn!("快速输入窗口切换失败：{e}");
        }
    });
}

fn toggle(app: &AppHandle) -> tauri::Result<()> {
    if SUPPRESS_BLUR.load(Ordering::Acquire) {
        #[cfg(windows)]
        crate::quick_capture::cancel();
        return Ok(());
    }
    let w = match app.get_webview_window(LABEL) {
        Some(w) if w.is_visible()? => return w.hide(),
        Some(w) => w,
        None => WebviewWindowBuilder::new(
            app,
            LABEL,
            WebviewUrl::App("index.html?quick-entry=1".into()),
        )
        .title("Urd 快速输入")
        .inner_size(WIDTH, 84.0)
        .visible(false)
        .decorations(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .shadow(true)
        .resizable(false)
        .disable_drag_drop_handler()
        .build()?,
    };
    if app.get_webview_window("main").is_none() {
        return w.destroy();
    }
    let p = app.cursor_position()?;
    let primary = app.primary_monitor()?;
    // tao 在 macOS 用主屏倍率报告鼠标物理坐标，按逻辑坐标查屏和移动窗口。
    #[cfg(target_os = "macos")]
    let p = p.to_logical::<f64>(primary.as_ref().map_or(1.0, |m| m.scale_factor()));
    if let Some(m) = app.monitor_from_point(p.x, p.y)?.or(primary) {
        let scale = m.scale_factor();
        let origin = m.position().to_logical::<f64>(scale);
        let size = m.size().to_logical::<f64>(scale);
        let pos = tauri::LogicalPosition::new(
            origin.x + (size.width - WIDTH) / 2.0,
            origin.y + size.height / 5.0,
        );
        #[cfg(not(target_os = "macos"))]
        let pos = pos.to_physical::<i32>(scale);
        w.set_position(pos)?;
    }
    w.show()?;
    w.set_focus()
}

pub fn window_event(w: &tauri::Window, event: &WindowEvent) {
    match (w.label(), event) {
        (LABEL, WindowEvent::CloseRequested { api, .. }) => {
            api.prevent_close();
            let _ = w.hide();
        }
        (LABEL, WindowEvent::Focused(false)) if !SUPPRESS_BLUR.load(Ordering::Acquire) => {
            let _ = w.hide();
        }
        ("main", WindowEvent::CloseRequested { .. }) => quick_entry_hide(w.app_handle().clone()),
        ("main", WindowEvent::Destroyed) => {
            // 常驻的隐藏窗口不能阻止最后一个主窗口关闭后进程退出。
            if let Some(bar) = w.app_handle().get_webview_window(LABEL) {
                let _ = bar.destroy();
            }
        }
        _ => {}
    }
}

#[tauri::command]
pub fn quick_entry_resize(app: AppHandle, height: f64) -> tauri::Result<()> {
    if let Some(w) = app.get_webview_window(LABEL) {
        w.set_size(LogicalSize::new(WIDTH, height))?;
    }
    Ok(())
}

#[tauri::command]
pub fn quick_entry_hide(app: AppHandle) {
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.hide();
    }
}

#[tauri::command]
pub fn quick_entry_submit(app: AppHandle, text: String, images: Vec<String>) {
    let Some(intent) = OpenIntent::draft(text, images) else {
        return;
    };
    quick_entry_hide(app.clone());
    crate::show_main(&app);
    app.state::<OpenIntents>().push(&app, intent);
}

#[test]
fn quick_entry_keys() {
    for key in [
        "Alt+Shift+Space",
        "Ctrl+Shift+K",
        "Cmd+J",
        "Alt+J",
        "Ctrl+Backquote",
        "Super+Shift+Space",
    ] {
        assert!(validate(key).is_ok(), "{key}");
    }
    for key in [
        "K",
        "Alt",
        "Shift+Ctrl",
        "Cmd+Space",
        "Ctrl+Space",
        "Alt+Space",
        "Cmd+Q",
        "Cmd+W",
        "Cmd+H",
        "Cmd+M",
        "Cmd+Tab",
    ] {
        assert!(validate(key).is_err(), "{key}");
    }
}

#[test]
fn shift_alone_is_not_enough() {
    for key in ["Shift+K", "Shift+1", "Shift+Space"] {
        assert_eq!(
            validate(key).unwrap_err(),
            "快捷键需要 Ctrl、Alt 或 Cmd/Win"
        );
    }
}

#[test]
fn reserved_shortcuts() {
    for key in [
        "Alt+F4",
        "Alt+Tab",
        "Ctrl+Alt+Delete",
        "Ctrl+C",
        "Ctrl+V",
        "Ctrl+X",
        "Ctrl+Z",
        "Ctrl+A",
        #[cfg(windows)]
        "Super+L",
        #[cfg(windows)]
        "Super+D",
        #[cfg(target_os = "macos")]
        "Ctrl+Cmd+Q",
        #[cfg(target_os = "macos")]
        "Cmd+Shift+3",
        #[cfg(target_os = "macos")]
        "Cmd+Shift+4",
        #[cfg(target_os = "macos")]
        "Cmd+Shift+5",
    ] {
        assert_eq!(
            validate(key).unwrap_err(),
            "这是系统快捷键，请换一个组合",
            "{key}"
        );
    }
    #[cfg(target_os = "macos")]
    for key in ["Cmd+C", "Cmd+V", "Cmd+X", "Cmd+Z", "Cmd+A"] {
        assert!(validate(key).is_err(), "{key}");
    }
}

#[test]
fn shortcut_registration_errors() {
    use tauri_plugin_global_shortcut::Error::GlobalHotkey;
    for code in ["Unknown scancode for Pause", "Unknown VKCode for Pause"] {
        assert!(
            registration_error(GlobalHotkey(format!("Unable to register hotkey: {code}")))
                .contains("不支持这个按键")
        );
    }
    assert!(
        registration_error(GlobalHotkey("Failed to watch media key event".into()))
            .contains("媒体键")
    );
    assert!(
        registration_error(GlobalHotkey("HotKey already registered: Ctrl+K".into()))
            .contains("被占用")
    );
    assert!(
        registration_error(GlobalHotkey("Unable to register hotkey: OS error".into()))
            .contains("可能已被占用")
    );
}
