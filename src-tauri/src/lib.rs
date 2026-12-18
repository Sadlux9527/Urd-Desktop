//! Urd Desktop 使用内置核心连接服务器，可从官方客户端导入账号和设置。
//! 页面要的本机能力走 native 命令（src-tauri/src/native）。

mod artifact_shortcut;
mod artifact_win;
mod c2;
mod cli_install;
mod crash;
mod exit_guard;
mod keepawake;
mod kernel;
mod native;
mod notify;
mod open_intent;
mod quick_capture;
mod quick_entry;
#[cfg(unix)]
mod shell_path;
mod tray;

use open_intent::LaunchAction;
use serde_json::Value;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

/// 页面调原生操作：native.call(op, args)
#[tauri::command]
async fn native(
    app: AppHandle,
    window: WebviewWindow,
    op: String,
    args: Option<Value>,
) -> Result<Value, String> {
    native::dispatch(app, window, op, args.unwrap_or(Value::Null)).await
}

/// 读官方的 bridge.json，看进程在不在。
#[tauri::command]
fn kernel_info() -> Value {
    kernel::info(&kernel::kernel_id())
}

/// 打开 / 叫出窗口 / 重启官方内核：action = open | window | hide | restart | quit
#[tauri::command]
async fn kernel_ctl(action: String, exe: Option<String>) -> Result<Value, String> {
    let id = kernel::kernel_id();
    tauri::async_runtime::spawn_blocking(move || kernel::ctl(&id, &action, exe))
        .await
        .map_err(|e| e.to_string())?
}

/// 更新装好后重启自己（走正常退出，终端会收掉）。
#[tauri::command]
fn relaunch(app: AppHandle) {
    app.request_restart();
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        c2::set_artifact_only(app, false);
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

// macOS 可能在 setup 创建 main 之前就送来 Opened。
struct Startup(Mutex<Option<Vec<LaunchAction>>>);

fn launch(app: &AppHandle, action: LaunchAction) {
    if let Some(pending) = app.state::<Startup>().0.lock().unwrap().as_mut() {
        pending.push(action);
        return;
    }
    match action {
        LaunchAction::ShowMain => show_main(app),
        LaunchAction::Artifact(id) => artifact_win::open(app, id),
        LaunchAction::Main(intent) => {
            show_main(app);
            app.state::<open_intent::OpenIntents>().push(app, intent);
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut ctx = tauri::generate_context!();
    #[cfg(target_os = "macos")]
    cli_install::mac::handle_launch(&ctx.config().identifier);
    // 先隐藏再按启动意图显示，避免成品冷启动闪一下主窗口（含平台配置覆盖）。
    if let Some(main) = ctx
        .config_mut()
        .app
        .windows
        .iter_mut()
        .find(|w| w.label == "main")
    {
        main.visible = false;
    }
    // 开发用：C2DESK_START=tests/smoke/index.html 让主窗口直接打开某个页面（冒烟测试）。
    // 要在建窗口前换：Windows 上窗口刚建好时 url() 还是 about:blank，拼不出地址
    if let (Ok(p), Some(w)) = (
        std::env::var("C2DESK_START"),
        ctx.config_mut().app.windows.first_mut(),
    ) {
        w.url = tauri::WebviewUrl::App(p.into());
    }
    // 建窗口之前就装上：启动过程里的 panic 也留记录
    if let Some(d) = crash::guess_dir(&ctx.config().identifier) {
        crash::set_dir(d);
    }
    crash::install_panic_hook();
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(exit_guard::menu).on_menu_event(|app, event| {
        if event.id() == exit_guard::QUIT_MENU {
            app.exit(0);
        }
    });
    let built = builder
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            launch(
                app,
                open_intent::parse_launch(&args, cwd.as_ref()).unwrap_or(LaunchAction::ShowMain),
            );
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _, event| {
                    if event.state == ShortcutState::Pressed {
                        quick_entry::quick_entry_toggle(app.clone());
                    }
                })
                .build(),
        )
        // 只记 Urd 自己写的（都经过 crash::scrub 打码），依赖库的日志不进文件，免得网址里带的凭据落盘
        .plugin(
            tauri_plugin_log::Builder::new()
                .clear_targets()
                .target(tauri_plugin_log::Target::new(
                    tauri_plugin_log::TargetKind::LogDir {
                        file_name: Some("urd".into()),
                    },
                ))
                .level(log::LevelFilter::Off)
                .level_for("urd_desktop_lib", log::LevelFilter::Warn)
                .max_file_size(1_000_000)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(3))
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(c2::Core::default())
        .manage(exit_guard::ExitGuard::default())
        .manage(keepawake::KeepAwake::new())
        .manage(open_intent::OpenIntents::default())
        .manage(Startup(Mutex::new(Some(Vec::new()))))
        .on_page_load(|webview, page| {
            if webview.label() == "main" && page.event() == tauri::webview::PageLoadEvent::Started {
                webview.state::<exit_guard::ExitGuard>().reset();
                webview.state::<open_intent::OpenIntents>().reset();
            }
        })
        .setup(|app| {
            quick_capture::clear(app.handle());
            if let Err(e) = quick_entry::restore(app.handle()) {
                log::warn!("快速输入快捷键未启用：{e}");
            }
            notify::register_click_handler(app.handle())?;
            // 托盘建不起来（个别系统没有托盘区）不影响主窗口
            if let Err(e) = tray::setup(app.handle()) {
                log::warn!("托盘没建起来：{e}");
            }
            let cwd = std::env::current_dir().unwrap_or_default();
            let startup = app.state::<Startup>();
            let mut pending = startup.0.lock().unwrap();
            let mut actions = pending.take().unwrap();
            if let Some(action) =
                open_intent::parse_launch(&std::env::args().collect::<Vec<_>>(), &cwd)
            {
                actions.push(action);
            }
            let only_artifacts = !actions.is_empty()
                && actions
                    .iter()
                    .all(|a| matches!(a, LaunchAction::Artifact(_)));
            c2::set_artifact_only(app.handle(), only_artifacts);
            drop(pending);
            if actions.is_empty() {
                show_main(app.handle());
            } else {
                // 小窗可能在主页面推送设置之前就被关掉。
                if actions
                    .iter()
                    .any(|a| matches!(a, LaunchAction::Artifact(_)))
                {
                    if let Ok(prefs) = c2::core_prefs(app.handle().clone(), app.state(), None) {
                        c2::set_keep_running(app.state(), prefs["keepRunning"] == true);
                    }
                }
                for action in actions {
                    launch(app.handle(), action);
                }
            }
            #[cfg(unix)]
            shell_path::start();
            if let Ok(d) = app.path().app_log_dir() {
                crash::set_dir(d);
            }
            // Claude 每用一步鼠标键盘，窗口都知道（顶上的「Claude 正在操控这台电脑」）
            let seen = app.handle().clone();
            c2ly_core::desktop::set_watcher(Box::new(move |tool, what| {
                c2::desktop_step(&seen, tool, what)
            }));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            artifact_shortcut::install_artifact_shortcut,
            artifact_shortcut::uninstall_artifact_shortcut,
            artifact_shortcut::open_artifact_window,
            tray::set_attention_badge,
            quick_entry::quick_entry_get_shortcut,
            quick_entry::quick_entry_set_shortcut,
            quick_entry::quick_entry_toggle,
            quick_entry::quick_entry_hide,
            quick_entry::quick_entry_resize,
            quick_entry::quick_entry_submit,
            quick_capture::quick_entry_capture,
            quick_capture::quick_entry_read,
            quick_capture::quick_entry_delete,
            quick_capture::quick_entry_save,
            quick_capture::quick_entry_settings,
            keepawake::keepawake_lease,
            keepawake::keepawake_release,
            cli_install::cli_status,
            cli_install::cli_install,
            cli_install::cli_uninstall,
            native,
            crash::log_error,
            crash::last_crash,
            kernel_info,
            kernel_ctl,
            relaunch,
            open_intent::take_open_intents,
            exit_guard::main_exit_guard_ready,
            exit_guard::finish_main_exit,
            c2::core_prepare,
            c2::start,
            c2::stop,
            c2::is_running,
            c2::network_back,
            c2::core_snapshot,
            c2::core_send_tracked,
            c2::core_forget_send,
            c2::core_update_send_skips,
            c2::consent_reply,
            c2::control,
            c2::set_consent,
            c2::set_consent_deny,
            c2::set_writes_in_folder,
            c2::set_network,
            c2::set_folders,
            c2::set_keep_running,
            c2::set_desktop,
            c2::core_prefs,
            c2::core_proxy,
            c2::mcp_prefs::mcp_prefs,
            c2::bridge_key::bridge_key,
            c2::quit_app,
            c2::probe_link,
            c2::pause,
            c2::resume,
            c2::commands::project::new_worktree,
            c2::commands::account::installer_code,
            c2::commands::project::set_hooks,
            c2::commands::mcp::set_mcp,
            c2::commands::mcp::test_mcp,
            c2::commands::mcp::call_mcp,
            c2::commands::mcp::mcp_status,
            c2::commands::mcp::mcp_reconnect,
            c2::commands::mcp::import_mcp,
            c2::commands::project::list_dir,
            c2::commands::project::find_file,
            c2::commands::project::read_text,
            c2::commands::project::run_shell,
            c2::commands::project::read_attachment,
            c2::commands::account::set_member_name,
            c2::commands::account::seats,
            c2::commands::project::undo_change,
            c2::commands::project::save_text,
            c2::commands::backup::backup_append,
            c2::commands::backup::backup_finish,
            c2::commands::backup::backup_list,
            c2::commands::backup::backup_remove,
            c2::commands::backup::backup_read,
            c2::commands::transfer::pick_files,
            c2::commands::transfer::file_stat,
            c2::commands::transfer::file_read,
            c2::commands::transfer::download_begin,
            c2::commands::transfer::download_write,
            c2::commands::transfer::download_end,
            c2::commands::transfer::download_show,
            c2::commands::conversations::conv_begin,
            c2::commands::conversations::conv_write,
            c2::commands::conversations::conv_end,
            c2::commands::conversations::conv_digest,
            c2::commands::conversations::conv_read,
            c2::commands::conversations::conv_remove,
            c2::commands::conversations::conv_adopt,
            c2::commands::conversations::conv_list,
            c2::commands::conversations::conv_events,
            c2::commands::conversations::conv_events_page,
            c2::commands::conversations::conv_search,
            c2::commands::desktop::pick_folder,
            notify::notify,
            c2::commands::account::clipboard_code,
            c2::commands::desktop::open_url,
            c2::commands::desktop::open_in_editor,
            c2::commands::chat::chat_send,
            c2::commands::chat::chat_stop,
            c2::commands::chat::chat_list,
            c2::commands::chat::chat_history,
            c2::commands::ports::port_forward,
            c2::commands::ports::port_stop,
            c2::commands::ports::port_list,
        ])
        .on_window_event(|w, e| {
            quick_entry::window_event(w, e);
            c2::window_event(w, e);
            native::on_window_event(w, e);
        })
        .build(ctx);
    let app = match built {
        Ok(app) => app,
        Err(e) => {
            crash::startup_failed(&e.to_string());
            std::process::exit(1);
        }
    };
    // macOS 冷启动时 Opened 可能早于 Ready（此时才执行 setup）。
    let handle = app.handle().clone();
    app.deep_link().on_open_url(move |event| {
        for url in event.urls() {
            if let Some(action) = open_intent::parse_deep_link(url.as_str()) {
                launch(&handle, action);
            }
        }
    });
    app.run(|app, event| match event {
        tauri::RunEvent::ExitRequested {
            code: Some(0), api, ..
        } => {
            if exit_guard::request_quit(app) {
                api.prevent_exit();
            }
        }
        tauri::RunEvent::Exit => {
            quick_capture::clear(app);
            let _ = app.global_shortcut().unregister_all();
            app.state::<keepawake::KeepAwake>().shutdown();
            c2ly_core::browser::shutdown();
            native::shutdown();
        }
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { .. } => show_main(app),
        _ => {
            let _ = app;
        }
    });
}
