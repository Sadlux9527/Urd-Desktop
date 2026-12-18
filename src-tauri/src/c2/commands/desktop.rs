//! Adapted from c2lycloud/c2-cloud-client 162274b, apps/desktop/src-tauri/src/main.rs.
//! Apache-2.0, Copyright 2026 The C2 Cloud authors.
use tauri::AppHandle;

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

/// The system's folder picker; the chosen folder, or none if cancelled.
#[tauri::command]
pub(crate) async fn pick_folder(app: AppHandle) -> Option<String> {
    use tauri_plugin_dialog::DialogExt;
    tauri::async_runtime::spawn_blocking(move || app.dialog().file().blocking_pick_folder())
        .await
        .ok()
        .flatten()
        .and_then(|p| p.into_path().ok())
        .map(|p| p.display().to_string())
}

/// Open a link (the sign-in page) in the system browser. Only https links.
#[tauri::command]
pub(crate) fn open_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err("only https links open".into());
    }
    open_any(&url)
}

/// Hand a URL or a file to whatever the OS opens it with.
fn open_any(target: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let r = spawn_and_reap(std::process::Command::new("open").arg(target));
    #[cfg(target_os = "windows")]
    let r = spawn_and_reap(
        std::process::Command::new("rundll32").args(["url.dll,FileProtocolHandler", target]),
    );
    #[cfg(target_os = "linux")]
    let r = spawn_and_reap(std::process::Command::new("xdg-open").arg(target));
    r.map(|_| ()).map_err(|e| e.to_string())
}

/// Open a file of a project folder in the owner's editor, at a line: VS Code, Cursor
/// and Windsurf through their URL schemes (they work without the command-line tools),
/// a JetBrains IDE through its launcher (whichever is installed), "system" with
/// whatever the OS opens the file with.
#[tauri::command]
pub(crate) fn open_in_editor(
    editor: String,
    root: String,
    rel: String,
    line: Option<u32>,
) -> Result<(), String> {
    // A bare name or a partial path the answer used: the one file it names in the tree.
    let rel = match c2ly_core::folders::find(&root, &rel)
        .map_err(|e| e.to_string())?
        .as_slice()
    {
        [one] => one.clone(),
        [] => {
            return Err(format!(
                "no file {rel} in {root} (not in any subfolder either)"
            ))
        }
        many => return Err(format!("{rel} is in several places: {}", many.join(", "))),
    };
    let path = std::path::Path::new(&root).join(&rel);
    let abs = path.to_string_lossy().replace('\\', "/");
    match editor.as_str() {
        "vscode" | "cursor" | "windsurf" => {
            let p: String = abs
                .trim_start_matches('/')
                .chars()
                .map(|c| match c {
                    ' ' => "%20".to_string(),
                    '#' => "%23".to_string(),
                    '?' => "%3F".to_string(),
                    '%' => "%25".to_string(),
                    c => c.to_string(),
                })
                .collect();
            let at = line.map(|l| format!(":{l}")).unwrap_or_default();
            open_any(&format!("{editor}://file/{p}{at}"))
        }
        "jetbrains" => {
            let l = line.unwrap_or(1).to_string();
            for cli in [
                "rider",
                "idea",
                "webstorm",
                "pycharm",
                "clion",
                "goland",
                "phpstorm",
                "rustrover",
            ] {
                if spawn_and_reap(
                    std::process::Command::new(cli)
                        .args(["--line", &l])
                        .arg(&path),
                )
                .is_ok()
                {
                    return Ok(());
                }
            }
            #[cfg(target_os = "macos")]
            for app in [
                "Rider",
                "IntelliJ IDEA",
                "WebStorm",
                "PyCharm",
                "CLion",
                "GoLand",
                "PhpStorm",
                "RustRover",
            ] {
                if std::process::Command::new("open")
                    .args(["-a", app])
                    .arg(&path)
                    .status()
                    .is_ok_and(|s| s.success())
                {
                    return Ok(());
                }
            }
            Err("no JetBrains IDE found; install its command-line launcher (Tools > Create Command-line Launcher)".into())
        }
        _ => open_any(&abs),
    }
}

#[cfg(test)]
mod child_tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn spawned_desktop_helper_is_reaped_without_blocking_caller() {
        let (tx, rx) = std::sync::mpsc::channel();
        spawn_and_reap_with(
            std::process::Command::new("/bin/sh")
                .arg("-c")
                .arg("exit 9"),
            move |status| {
                let _ = tx.send(status.code());
            },
        )
        .unwrap();
        assert_eq!(rx.recv().unwrap(), Some(9));
    }
}
