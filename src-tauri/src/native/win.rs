//! win.*：弹出窗口（面板单独开成窗口）、窗口间传话、拖动 / 缩放、标题栏。
//! 窗口编号：主窗口 0，弹出窗口 label 是 pop-<n>，编号就是 n。

use super::{emit_to, s, R};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// 弹出窗口编号 → 打开它的窗口 label
static OPENERS: Mutex<Option<HashMap<u32, String>>> = Mutex::new(None);
static NEXT: Mutex<u32> = Mutex::new(0);
static FULLSCREEN: Mutex<bool> = Mutex::new(false);

pub fn win_id(label: &str) -> Option<u32> {
    if label == "main" {
        return Some(0);
    }
    label.strip_prefix("pop-")?.parse().ok().filter(|&n| n != 0)
}

fn label_of(id: u32) -> String {
    if id == 0 {
        "main".into()
    } else {
        format!("pop-{id}")
    }
}

#[test]
fn window_ids() {
    assert_eq!(win_id("main"), Some(0));
    assert_eq!(win_id("pop-3"), Some(3));
    assert_eq!(win_id("artifact-a1"), None);
    assert_eq!(win_id("quick-entry"), None);
    assert_eq!(win_id("pop-0"), None);
}

fn openers<T>(f: impl FnOnce(&mut HashMap<u32, String>) -> T) -> T {
    let mut g = OPENERS.lock().unwrap_or_else(|e| e.into_inner());
    f(g.get_or_insert_with(HashMap::new))
}

/// 红绿灯的位置，和 tauri.macos.conf.json 的 trafficLightPosition 对应（三个按钮各 14pt、间隔 6pt）
fn lights(full: bool) -> Value {
    if full || !cfg!(target_os = "macos") {
        return Value::Null;
    }
    json!({ "left": 16, "right": 70, "top": 16, "bottom": 30 })
}

fn open(app: &AppHandle, w: &WebviewWindow, a: &Value) -> R {
    let path = s(a, "path").unwrap_or("index.html");
    // 老页面给的是 /claude/index.html?popout=…，壳里页面在根目录
    let rel = path.trim_start_matches("/claude/").trim_start_matches('/');
    let id = {
        let mut n = NEXT.lock().unwrap_or_else(|e| e.into_inner());
        *n += 1;
        *n
    };
    let wv = a["w"].as_f64().unwrap_or(560.0).clamp(240.0, 4000.0);
    let hv = a["h"].as_f64().unwrap_or(760.0).clamp(200.0, 4000.0);
    WebviewWindowBuilder::new(app, label_of(id), WebviewUrl::App(rel.into()))
        .title(s(a, "title").unwrap_or("C2"))
        .inner_size(wv, hv)
        // 弹出窗口不算 embedded，页面走 HTML5 拖放；原生拦截开着的话 Windows 上页面内拖动也会失灵
        .disable_drag_drop_handler()
        .build()
        .map_err(|e| e.to_string())?;
    openers(|m| m.insert(id, w.label().to_string()));
    Ok(json!({ "id": id }))
}

pub fn handle(app: &AppHandle, w: &WebviewWindow, op: &str, a: &Value) -> R {
    let me = win_id(w.label());
    match op {
        "win.open" => open(app, w, a),
        "win.hello" => Ok(json!({ "win": me })),
        "win.post" => {
            let me = me.ok_or("窗口没有编号")?;
            let to = a["to"].as_u64().unwrap_or(0) as u32;
            let target = if to == 0 {
                openers(|m| m.get(&me).cloned()).unwrap_or_else(|| "main".into())
            } else {
                label_of(to)
            };
            if app.get_webview_window(&target).is_none() {
                return Err("no target".into());
            }
            emit_to(
                app,
                &target,
                json!({ "type": "win.message", "from": me, "msg": a.get("msg").cloned().unwrap_or(Value::Null) }),
            );
            Ok(json!({ "ok": true }))
        }
        "win.close" if w.label().starts_with("artifact-") && a.get("id").is_none() => {
            w.close().map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true }))
        }
        "win.close" => {
            let id = a["id"].as_u64().unwrap_or(0) as u32;
            let t = (id != 0)
                .then(|| app.get_webview_window(&label_of(id)))
                .flatten();
            if let Some(t) = &t {
                let _ = t.close();
            }
            Ok(json!({ "ok": t.is_some() }))
        }
        "win.drag" => {
            w.start_dragging().map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true }))
        }
        "win.zoom" => {
            if w.is_maximized().unwrap_or(false) {
                w.unmaximize()
            } else {
                w.maximize()
            }
            .map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true }))
        }
        "win.chrome" => {
            if me != Some(0) {
                return Err("只用于主窗口".into());
            }
            if let Some(t) = s(a, "title").filter(|t| !t.is_empty()) {
                let _ = w.set_title(t);
            }
            let full = w.is_fullscreen().unwrap_or(false);
            *FULLSCREEN.lock().unwrap_or_else(|e| e.into_inner()) = full;
            Ok(
                json!({ "hidden": true, "fullscreen": full, "lights": lights(full), "titlebar": 28 }),
            )
        }
        _ => Err(format!("unknown op {op}")),
    }
}

pub fn on_window_event(w: &tauri::Window, ev: &tauri::WindowEvent) {
    let app = w.app_handle();
    match ev {
        tauri::WindowEvent::Destroyed => {
            if let Some(id) = win_id(w.label()).filter(|&id| id != 0) {
                if let Some(opener) = openers(|m| m.remove(&id)) {
                    emit_to(app, &opener, json!({ "type": "win.closed", "id": id }));
                }
            }
        }
        tauri::WindowEvent::Resized(_) if w.label() == "main" => {
            let full = w.is_fullscreen().unwrap_or(false);
            let mut last = FULLSCREEN.lock().unwrap_or_else(|e| e.into_inner());
            if *last != full {
                *last = full;
                emit_to(
                    app,
                    "main",
                    json!({ "type": "win.chrome", "fullscreen": full, "lights": lights(full) }),
                );
            }
        }
        _ => {}
    }
}
