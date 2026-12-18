use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, EventTarget, Manager, State, WebviewWindow};

#[derive(Default)]
pub struct ExitGuard {
    ready: AtomicBool,
    waiting: AtomicBool,
    confirmed: AtomicBool,
}

impl ExitGuard {
    pub fn reset(&self) {
        self.ready.store(false, Ordering::Relaxed);
        self.waiting.store(false, Ordering::Relaxed);
    }

    fn alive(&self) {
        self.ready.store(true, Ordering::Relaxed);
        self.waiting.store(false, Ordering::Relaxed);
    }

    /// 这一次要不要先问页面。上一次问了没有回音，说明页面卡住或崩了：直接放行，窗口不能关不掉。
    fn ask(&self) -> bool {
        self.ready.load(Ordering::Relaxed) && !self.waiting.swap(true, Ordering::Relaxed)
    }
}

/// 页面装好监听后调一次；之后每收到一次询问也调一次，表示它还在。asking：要弹确认了，把窗口叫到前面。
#[tauri::command]
pub fn main_exit_guard_ready(app: AppHandle, state: State<ExitGuard>, asking: bool) {
    state.alive();
    if asking {
        crate::show_main(&app);
    }
}

fn should_consult_page(kind: &str, visible: bool, minimized: bool) -> bool {
    kind == "quit" || visible || minimized
}

fn request(window: &WebviewWindow, kind: &'static str) -> bool {
    let app = window.app_handle();
    // 退出时由页面判断后台是否有本机任务；需要确认才通过 asking 唤回主窗口。
    should_consult_page(
        kind,
        window.is_visible().unwrap_or(false),
        window.is_minimized().unwrap_or(false),
    ) && app.state::<ExitGuard>().ask()
        && app
            .emit_to(
                EventTarget::webview_window("main"),
                "urd-exit-requested",
                kind,
            )
            .is_ok()
}

pub fn request_close(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .is_some_and(|window| request(&window, "close"))
}

pub fn request_quit(app: &AppHandle) -> bool {
    if app
        .state::<ExitGuard>()
        .confirmed
        .swap(false, Ordering::Relaxed)
    {
        return false;
    }
    app.get_webview_window("main")
        .is_some_and(|window| request(&window, "quit"))
}

pub fn quit(app: &AppHandle) {
    app.state::<ExitGuard>()
        .confirmed
        .store(true, Ordering::Relaxed);
    app.exit(0);
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExitAction {
    Close,
    Hide,
    Quit,
}

#[tauri::command]
pub fn finish_main_exit(app: AppHandle, action: ExitAction) -> tauri::Result<()> {
    match action {
        ExitAction::Quit => quit(&app),
        ExitAction::Close | ExitAction::Hide => {
            if let Some(window) = app.get_webview_window("main") {
                if matches!(action, ExitAction::Hide) {
                    window.hide()?;
                    crate::c2::set_artifact_only(&app, false);
                } else if !crate::c2::hide_instead_of_close(&app)? {
                    crate::c2::close_popouts(&app);
                    window.destroy()?;
                }
            }
        }
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub const QUIT_MENU: &str = "urd-quit";

#[cfg(target_os = "macos")]
pub fn menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem};
    let menu = Menu::default(app)?;
    // 默认菜单最后的 quit 直接调用 macOS terminate:，不会经过 ExitRequested。
    let items = menu.items()?;
    if let Some(submenu) = items.first().and_then(|item| item.as_submenu()) {
        if let Some(quit) = submenu
            .items()?
            .last()
            .and_then(|item| item.as_predefined_menuitem())
        {
            let item = MenuItem::with_id(app, QUIT_MENU, quit.text()?, true, Some("Cmd+Q"))?;
            submenu.remove(quit)?;
            submenu.append(&item)?;
        }
    }
    Ok(menu)
}

#[cfg(test)]
mod tests {
    use super::ExitGuard;

    #[test]
    fn tray_quit_checks_for_local_work_even_when_hidden() {
        assert!(super::should_consult_page("quit", false, false));
        assert!(!super::should_consult_page("close", false, false));
        assert!(super::should_consult_page("close", false, true));
    }

    #[test]
    fn unanswered_request_lets_the_next_one_through() {
        let guard = ExitGuard::default();
        assert!(!guard.ask(), "页面还没装好监听，不问");
        guard.alive();
        assert!(guard.ask());
        assert!(!guard.ask(), "上一次没回音，这次放行");
        guard.alive();
        assert!(guard.ask(), "页面回过话，照常问");
        guard.reset();
        assert!(!guard.ask(), "页面重新加载，监听还没装好");
    }
}
