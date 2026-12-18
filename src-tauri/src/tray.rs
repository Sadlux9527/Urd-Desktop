#[cfg(windows)]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    tray::{TrayIcon, TrayIconBuilder},
    AppHandle, Emitter, EventTarget, Manager, Wry,
};

pub struct Tray {
    icon: TrayIcon<Wry>,
    status: MenuItem<Wry>,
    name: String,
    #[cfg(windows)]
    normal: Image<'static>,
    #[cfg(windows)]
    pending: Image<'static>,
    #[cfg(windows)]
    overlay: Image<'static>,
}

/// 开发版、coretest 和正式版可能同时开着，托盘上要分得清是哪一个
fn app_name(identifier: &str, debug: bool) -> String {
    let tag = if identifier.ends_with(".coretest") {
        "（测试）"
    } else if identifier != "io.urd.desktop" {
        "（其他）"
    } else if debug {
        "（开发）"
    } else {
        ""
    };
    format!("Urd Desktop{tag}")
}

fn badge_text(n: u32) -> Option<String> {
    match n {
        0 => None,
        1..=99 => Some(n.to_string()),
        _ => Some("99+".into()),
    }
}

fn status_text(n: u32) -> String {
    match badge_text(n) {
        Some(label) => format!("{label} 项需要你处理"),
        None => "没有待处理".into(),
    }
}

fn tooltip_text(name: &str, n: u32) -> String {
    format!("{name} · {}", status_text(n))
}

#[cfg(any(windows, test))]
fn draw_dot(pixels: &mut [u8], size: usize, center: usize, radius: usize) {
    for (i, pixel) in pixels.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let dx = (2 * (i % size) + 1).abs_diff(2 * center);
        let dy = (2 * (i / size) + 1).abs_diff(2 * center);
        if dx * dx + dy * dy <= 4 * radius * radius {
            pixel.copy_from_slice(&[235, 48, 55, 255]);
        }
    }
}

pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    let identifier = app.config().identifier.clone();
    let name = app_name(&identifier, cfg!(debug_assertions));
    let status = MenuItem::new(app, status_text(0), false, None::<&str>)?;
    let open = MenuItem::with_id(app, "tray-open", "打开 Urd", true, None::<&str>)?;
    let inbox = MenuItem::with_id(app, "tray-inbox", "查看待处理", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "tray-quit", "退出 Urd", true, None::<&str>)?;
    let quick = MenuItem::with_id(app, "tray-quick", "快速输入", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&status, &open, &quick, &inbox, &quit])?;
    let normal = Image::from_bytes(include_bytes!("../icons/32x32.png"))?;
    let builder = TrayIconBuilder::with_id("urd-tray")
        .menu(&menu)
        .tooltip(tooltip_text(&name, 0))
        .show_menu_on_left_click(!cfg!(windows))
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray-open" => crate::show_main(app),
            "tray-quick" => crate::quick_entry::quick_entry_toggle(app.clone()),
            "tray-inbox" => {
                crate::show_main(app);
                let _ = app.emit_to(
                    EventTarget::webview_window("main"),
                    "urd-tray-open-inbox",
                    (),
                );
            }
            "tray-quit" => app.exit(0),
            _ => {}
        });
    #[cfg(target_os = "macos")]
    let builder = {
        // 模板只用 alpha；去掉深色底板，保留金色 U 和人像。
        let mut mask = normal.rgba().to_vec();
        for pixel in mask.as_chunks_mut::<4>().0 {
            pixel[3] = pixel[3].min(pixel[0].saturating_sub(55).saturating_mul(2));
            pixel[..3].fill(0);
        }
        builder
            .icon_templated(Image::new_owned(mask, 32, 32))
            .autosave_name(format!("{identifier}.tray"))
    };
    #[cfg(not(target_os = "macos"))]
    let builder = builder.icon(normal.clone());
    #[cfg(windows)]
    let builder = builder.on_tray_icon_event(|tray, event| {
        if matches!(
            event,
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            }
        ) {
            crate::show_main(tray.app_handle());
        }
    });
    app.manage(Tray {
        icon: builder.build(app)?,
        status,
        name,
        #[cfg(windows)]
        pending: {
            let mut pixels = normal.rgba().to_vec();
            draw_dot(&mut pixels, 32, 25, 6);
            Image::new_owned(pixels, 32, 32)
        },
        #[cfg(windows)]
        overlay: {
            let mut pixels = vec![0; 16 * 16 * 4];
            draw_dot(&mut pixels, 16, 8, 8);
            Image::new_owned(pixels, 16, 16)
        },
        #[cfg(windows)]
        normal,
    });
    Ok(())
}

#[tauri::command]
pub fn set_attention_badge(app: AppHandle, blocking: u32) -> tauri::Result<()> {
    // 托盘没建起来时 Dock / 任务栏角标照样更新
    let tray = app.try_state::<Tray>();
    if let Some(tray) = &tray {
        tray.status.set_text(status_text(blocking))?;
        tray.icon
            .set_tooltip(Some(tooltip_text(&tray.name, blocking)))?;
    }
    let window = app.get_webview_window("main");
    #[cfg(target_os = "macos")]
    {
        let label = badge_text(blocking);
        if let Some(tray) = &tray {
            tray.icon.set_title(label.as_deref())?;
        }
        if let Some(window) = &window {
            window.set_badge_label(label)?;
        }
    }
    #[cfg(windows)]
    if let Some(tray) = &tray {
        let icon = if blocking == 0 {
            &tray.normal
        } else {
            &tray.pending
        };
        tray.icon.set_icon(Some(icon.clone()))?;
        if let Some(window) = &window {
            window.set_overlay_icon((blocking > 0).then(|| tray.overlay.clone()))?;
        }
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    let _ = window;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn badge_boundaries() {
        assert_eq!(badge_text(0), None);
        for (n, text) in [(1, "1"), (99, "99"), (100, "99+")] {
            assert_eq!(badge_text(n).as_deref(), Some(text));
        }
    }

    #[test]
    fn tooltip_shows_pending_work() {
        assert_eq!(tooltip_text("Urd Desktop", 0), "Urd Desktop · 没有待处理");
        assert_eq!(
            tooltip_text("Urd Desktop", 2),
            "Urd Desktop · 2 项需要你处理"
        );
        assert_eq!(
            tooltip_text("Urd Desktop", 100),
            "Urd Desktop · 99+ 项需要你处理"
        );
    }

    #[test]
    fn dev_and_test_builds_are_told_apart() {
        assert_eq!(app_name("io.urd.desktop", false), "Urd Desktop");
        assert_eq!(app_name("io.urd.desktop", true), "Urd Desktop（开发）");
        assert_eq!(
            app_name("io.urd.desktop.coretest", false),
            "Urd Desktop（测试）"
        );
        assert_eq!(
            app_name("io.urd.desktop.smoke", true),
            "Urd Desktop（其他）"
        );
    }

    #[test]
    fn red_dot_preserves_background_outside_circle() {
        for (size, center, radius) in [(32, 25, 6), (16, 8, 8)] {
            let mut pixels = vec![0; size * size * 4];
            draw_dot(&mut pixels, size, center, radius);
            let offset = (center * size + center) * 4;
            let rgba = &pixels[offset..offset + 4];
            assert!(rgba[0] > rgba[1] && rgba[0] > rgba[2] && rgba[3] == 255);
            assert_eq!(&pixels[..4], &[0; 4]);
        }
    }
}
