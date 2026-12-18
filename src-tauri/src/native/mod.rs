//! 原生操作：沿用老前端 native.call(op, args) 的约定（老实现是 tools/c2ui/c2native.m），页面基本不用改。
//! 页面经 invoke("native", { op, args }) 进来；事件发给对应窗口的 "c2native" 事件，页面转给 window.__c2native.emit。
//! 自用客户端：路径不设保护目录、不查符号链接，绝对路径哪里都能读写（见 AGENTS.md）。

mod fs;
mod ocr;
mod proc;
pub(crate) use proc::kill_tree;
mod pty;
#[cfg(any(target_os = "macos", windows))]
mod snapshot;
mod tree;
mod win;

use base64::Engine;
use serde_json::{json, Value};
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, EventTarget, Manager, WebviewWindow};

pub const VERSION: &str = "desk-0.1.0";
pub const READ_MAX: u64 = 8 * 1024 * 1024;
pub const PTY_RING: usize = 65536;

pub type R = Result<Value, String>;

pub fn b64() -> base64::engine::general_purpose::GeneralPurpose {
    base64::engine::general_purpose::STANDARD
}

/// 给某个窗口发原生事件（pty.data / win.message …）。
pub fn emit_to(app: &AppHandle, label: &str, ev: Value) {
    let _ = app.emit_to(EventTarget::webview_window(label), "c2native", ev);
}

/// 数据目录：和老版 C2Refresh 共用（项目资料、成品等），换壳后数据还在。
pub fn data_dir() -> PathBuf {
    let d = dirs::data_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("C2Refresh");
    let _ = std::fs::create_dir_all(&d);
    d
}

pub fn home() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("/"))
}

/// 给页面的路径：Windows 上去掉 canonicalize 带出来的 \\?\ 前缀，\ 换成 /，页面里就只有一种写法。
pub fn shown(p: &std::path::Path) -> String {
    if cfg!(windows) {
        dunce::simplified(p).to_string_lossy().replace('\\', "/")
    } else {
        p.to_string_lossy().into_owned()
    }
}

/// ~ 展开；相对路径按 base（数据目录或家目录）补全。Windows 上换回 \，资源管理器和一些老程序不认 /。
pub fn expand(p: &str, base: &std::path::Path) -> PathBuf {
    #[cfg(windows)]
    let p = &p.replace('/', "\\")[..];
    if p == "~" {
        return home();
    }
    if let Some(rest) = p.strip_prefix("~/").or_else(|| p.strip_prefix("~\\")) {
        return home().join(rest);
    }
    let pb = PathBuf::from(p);
    if pb.is_absolute() {
        pb
    } else {
        base.join(pb)
    }
}

pub fn s<'a>(a: &'a Value, k: &str) -> Option<&'a str> {
    a.get(k).and_then(|v| v.as_str())
}

/// text 或 b64 里取出要写的字节。
pub fn payload(a: &Value) -> Result<Vec<u8>, String> {
    if let Some(b) = s(a, "b64") {
        return b64().decode(b).map_err(|e| format!("b64 不合法：{e}"));
    }
    if let Some(t) = s(a, "text") {
        return Ok(t.as_bytes().to_vec());
    }
    Err("缺少 text 或 b64".into())
}

fn ops() -> Vec<&'static str> {
    let mut v = vec![
        "hello",
        "fs.stat",
        "fs.read",
        "fs.write",
        "fs.list",
        "fs.remove",
        "fs.saveAs",
        "dlg.open",
        "fs.usage",
        "fs.large",
        "fs.pruneDirs",
        "fs.copyFiles",
        "ws.classify",
        "ws.open",
        "ws.reveal",
        "proc.run",
        "ocr.image",
        "clip.files",
        "pty.open",
        "pty.write",
        "pty.resize",
        "pty.kill",
        "pty.attach",
        "pty.list",
        "win.open",
        "win.hello",
        "win.post",
        "win.close",
        "win.drag",
        "win.zoom",
    ];
    if cfg!(any(target_os = "macos", windows)) {
        v.push("win.snapshot");
    }
    if cfg!(target_os = "macos") {
        v.push("win.chrome");
    }
    v
}

fn hello(app: &AppHandle, w: &WebviewWindow) -> Value {
    let pkg = app.package_info();
    json!({
        "version": VERSION,
        "ops": ops(),
        "win": win::win_id(w.label()),
        "test": cfg!(debug_assertions),
        "pid": std::process::id(),
        "os": std::env::consts::OS,
        "macos": if cfg!(target_os = "macos") { os_version() } else { String::new() },
        "dataDir": shown(&data_dir()),
        "bundleId": app.config().identifier,
        "appVersion": pkg.version.to_string(),
        "limits": { "readMax": READ_MAX, "writeMax": 64 * 1024 * 1024, "ptyMax": 32, "ptyReplay": PTY_RING, "renderMax": 2000 },
    })
}

fn os_version() -> String {
    std::process::Command::new("/usr/bin/sw_vers")
        .arg("-productVersion")
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_default()
}

/// 有的操作要在主线程跑（窗口、截图），有的会阻塞（对话框、进程），按类分开。
pub async fn dispatch(app: AppHandle, w: WebviewWindow, op: String, a: Value) -> R {
    let a = if a.is_object() { a } else { json!({}) };
    match op.as_str() {
        "hello" => Ok(hello(&app, &w)),
        "win.open" | "win.hello" | "win.post" | "win.close" | "win.drag" | "win.zoom"
        | "win.chrome" => win::handle(&app, &w, &op, &a),
        #[cfg(any(target_os = "macos", windows))]
        "win.snapshot" => snapshot::take(&app, &w, &a).await,
        _ if op.starts_with("pty.") => pty::handle(&app, &w, &op, &a),
        _ => {
            let app2 = app.clone();
            tauri::async_runtime::spawn_blocking(move || blocking(&app2, &op, &a))
                .await
                .map_err(|e| e.to_string())?
        }
    }
}

fn blocking(app: &AppHandle, op: &str, a: &Value) -> R {
    match op {
        "fs.stat" | "fs.read" | "fs.write" | "fs.list" | "fs.remove" | "fs.saveAs" | "dlg.open" => {
            fs::handle(app, op, a)
        }
        "fs.usage" | "fs.large" | "fs.pruneDirs" | "fs.copyFiles" => tree::handle(op, a),
        "ws.classify" | "ws.open" | "ws.reveal" => fs::ws(app, op, a),
        "proc.run" => proc::run(a),
        "ocr.image" => ocr::handle(a),
        "clip.files" => fs::clip_files(),
        _ => Err(format!("unknown op {op}")),
    }
}

/// 程序退出时收掉所有终端。
pub fn shutdown() {
    pty::kill_all();
}

pub fn on_window_event(w: &tauri::Window, ev: &tauri::WindowEvent) {
    win::on_window_event(w, ev);
}

#[allow(dead_code)]
pub fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("main")
}
