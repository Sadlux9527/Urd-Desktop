use std::{env, fs, io, path::Path};

#[cfg(target_os = "macos")]
use mac as platform;

#[derive(serde::Serialize, Default)]
pub struct CliStatus {
    supported: bool,
    installed: bool,
    stale: bool,
    path: String,
    note: String,
}

#[tauri::command]
pub async fn cli_status() -> CliStatus {
    platform::status().unwrap_or_else(|e| CliStatus {
        note: e.to_string(),
        ..Default::default()
    })
}

#[tauri::command]
pub async fn cli_install() -> Result<CliStatus, String> {
    change(true).await
}

#[tauri::command]
pub async fn cli_uninstall() -> Result<CliStatus, String> {
    change(false).await
}

async fn change(install: bool) -> Result<CliStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        platform::change(install)?;
        platform::status()
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

const HEADER: &str = "#!/bin/sh\n# urd-desktop-cli\n";

fn quote(exe: &str) -> String {
    format!("'{}'", exe.replace('\'', "'\\''"))
}

fn shell_target(script: &str) -> Option<String> {
    let line = script.strip_prefix(HEADER)?;
    let cmd = line.strip_prefix("exec ").unwrap_or(line);
    let (exe, _) = cmd.strip_prefix('\'')?.rsplit_once("' ")?;
    Some(exe.replace("'\\''", "'"))
}

// Never treat an unrelated command at the same path as our launcher.
fn read_script(path: &Path, header: &str) -> io::Result<Option<String>> {
    match fs::read(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Ok(bytes) if bytes.starts_with(header.as_bytes()) => {
            Ok(Some(String::from_utf8_lossy(&bytes).into_owned()))
        }
        Ok(_) => Err(io::Error::other(format!(
            "{} 已被其他程序占用",
            path.display()
        ))),
        Err(e) => Err(e),
    }
}

#[cfg(any(target_os = "macos", test))]
fn render_macos_script(exe: &str) -> String {
    format!("{HEADER}exec {} --urd-cli \"$@\"\n", quote(exe))
}

#[cfg(target_os = "macos")]
pub mod mac {
    use super::*;
    use objc2_app_kit::NSRunningApplication;
    use objc2_foundation::NSString;
    use std::{
        io::Write,
        os::unix::fs::PermissionsExt,
        process::{self, Command},
    };

    const DEST: &str = "/usr/local/bin/urd";

    pub fn handle_launch(id: &str) {
        let mut args = env::args_os().skip(1);
        if args.next().as_deref() != Some("--urd-cli".as_ref()) {
            return;
        }
        let (Ok(exe), Ok(cwd)) = (env::current_exe(), env::current_dir()) else {
            return;
        };
        let Some(app) = exe.ancestors().nth(3) else {
            return;
        };
        if app.extension().is_none_or(|ext| ext != "app")
            || !exe.starts_with(app.join("Contents/MacOS"))
        {
            return;
        }
        let running =
            NSRunningApplication::runningApplicationsWithBundleIdentifier(&NSString::from_str(id));
        if running
            .iter()
            .any(|a| a.processIdentifier() > 0 && a.processIdentifier() as u32 != process::id())
        {
            return;
        }
        if Command::new("/usr/bin/open")
            .arg("-a")
            .arg(app)
            .args(["--args", "--urd-cwd"])
            .arg(cwd)
            .args(args)
            .status()
            .is_ok_and(|s| s.success())
        {
            process::exit(0);
        }
    }

    pub fn status() -> io::Result<CliStatus> {
        let script = read_script(Path::new(DEST), HEADER)?;
        Ok(CliStatus {
            supported: true,
            installed: script.is_some(),
            stale: script
                .as_deref()
                .is_some_and(|s| shell_target(s).is_none_or(|p| !Path::new(&p).is_file())),
            path: DEST.into(),
            note: String::new(),
        })
    }

    fn admin(source: Option<&Path>) -> io::Result<()> {
        let mut cmd = Command::new("/usr/bin/osascript");
        if let Some(file) = source {
            cmd.args(["-e", "on run argv", "-e",
                r#"do shell script "/bin/mkdir -p /usr/local/bin && /usr/bin/install -m 755 " & quoted form of (item 1 of argv) & " /usr/local/bin/urd" with administrator privileges"#,
                "-e", "end run"]).arg(file);
        } else {
            cmd.args([
                "-e",
                r#"do shell script "/bin/rm -f /usr/local/bin/urd" with administrator privileges"#,
            ]);
        }
        let out = cmd.output()?;
        if out.status.success() {
            return Ok(());
        }
        let err = String::from_utf8_lossy(&out.stderr);
        Err(io::Error::other(if err.contains("(-128)") {
            "取消了授权".to_owned()
        } else {
            err.trim().to_owned()
        }))
    }

    pub fn change(install: bool) -> io::Result<()> {
        let dest = Path::new(DEST);
        let owned = read_script(dest, HEADER)?.is_some();
        if !install {
            if !owned {
                return Ok(());
            }
            return match fs::remove_file(dest) {
                Err(e) if e.kind() == io::ErrorKind::PermissionDenied => admin(None),
                result => result,
            };
        }
        let script = render_macos_script(&env::current_exe()?.to_string_lossy());
        let dir = dest.parent().unwrap();
        let direct = fs::create_dir_all(dir).and_then(|_| {
            let mut file = tempfile::NamedTempFile::new_in(dir)?;
            file.write_all(script.as_bytes())?;
            file.as_file()
                .set_permissions(fs::Permissions::from_mode(0o755))?;
            file.persist(dest)?;
            Ok(())
        });
        match direct {
            Err(e) if e.kind() == io::ErrorKind::PermissionDenied => {
                let mut file = tempfile::NamedTempFile::new()?;
                file.write_all(script.as_bytes())?;
                admin(Some(file.path()))
            }
            result => result,
        }
    }
}

#[cfg(any(windows, test))]
const CMD_HEADER: &str = "@echo off\r\nrem urd-desktop-cli\r\n";

#[cfg(any(windows, test))]
fn render_windows_cmd(exe: &str, roots: &[(&str, &str)]) -> Option<String> {
    let mut target = exe.replace('%', "%%");
    for (name, root) in roots {
        let root = root.trim_end_matches('\\');
        if !root.is_empty()
            && exe
                .get(..root.len())
                .is_some_and(|s| s.eq_ignore_ascii_case(root))
            && exe[root.len()..].starts_with('\\')
        {
            target = format!("%{name}%{}", exe[root.len()..].replace('%', "%%"));
            break;
        }
    }
    target
        .is_ascii()
        .then(|| format!("{CMD_HEADER}start \"\" \"{target}\" %*\r\n"))
}

#[cfg(any(windows, test))]
fn update_path_value(old: &str, bin: &str, install: bool) -> String {
    let mut found = false;
    let mut entries = Vec::new();
    if !old.is_empty() {
        for entry in old.split(';').filter(|e| !e.is_empty()) {
            if entry
                .trim_end_matches('\\')
                .eq_ignore_ascii_case(bin.trim_end_matches('\\'))
            {
                if !install || found {
                    continue;
                }
                found = true;
            }
            entries.push(entry);
        }
    }
    if install && !found {
        entries.push(bin);
    }
    entries.join(";")
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::path::PathBuf;
    use windows::{
        core::{w, HSTRING},
        Win32::{
            Foundation::{LPARAM, WPARAM},
            Storage::FileSystem::GetShortPathNameW,
            UI::WindowsAndMessaging::{
                SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE,
            },
        },
    };
    use windows_registry::CURRENT_USER;

    const BIN: &str = r"%LOCALAPPDATA%\Urd\bin";

    fn dir() -> io::Result<PathBuf> {
        Ok(PathBuf::from(
            env::var_os("LOCALAPPDATA").ok_or_else(|| io::Error::other("找不到 LOCALAPPDATA"))?,
        )
        .join(r"Urd\bin"))
    }

    fn command(exe: &str) -> io::Result<String> {
        let roots = ["LOCALAPPDATA", "USERPROFILE", "ProgramFiles"]
            .map(|key| (key, env::var(key).unwrap_or_default()));
        let roots = roots.each_ref().map(|(key, value)| (*key, value.as_str()));
        if let Some(cmd) = render_windows_cmd(exe, &roots) {
            return Ok(cmd);
        }
        let long = HSTRING::from(exe);
        let mut buf = vec![0; unsafe { GetShortPathNameW(&long, None) } as usize];
        let n = unsafe { GetShortPathNameW(&long, Some(&mut buf)) } as usize;
        if n > 0 && n < buf.len() {
            if let Some(cmd) = render_windows_cmd(&String::from_utf16_lossy(&buf[..n]), &roots) {
                return Ok(cmd);
            }
        }
        Err(io::Error::other(
            "应用路径含非 ASCII 字符，且没有可用的短路径。请把 Urd 移到英文路径再安装",
        ))
    }

    fn user_path(key: &windows_registry::Key) -> io::Result<String> {
        match key.get_string("Path") {
            Ok(value) => Ok(value),
            Err(e) if e.code().0 as u32 == 0x80070002 => Ok(String::new()),
            Err(e) => Err(io::Error::other(e)),
        }
    }

    pub fn status() -> io::Result<CliStatus> {
        let dir = dir()?;
        let cmd = dir.join("urd.cmd");
        let bash = read_script(&dir.join("urd"), HEADER)?;
        // 全新的账户可能还没有 HKCU\Environment，当作 PATH 为空
        let path = match CURRENT_USER.open("Environment") {
            Ok(key) => user_path(&key)?,
            Err(e) if e.code().0 as u32 == 0x80070002 => String::new(),
            Err(e) => return Err(io::Error::other(e)),
        };
        let installed = read_script(&cmd, CMD_HEADER)?.is_some()
            && bash.is_some()
            && update_path_value(&path, BIN, false) != path;
        Ok(CliStatus {
            supported: true,
            installed,
            stale: installed
                && bash
                    .as_deref()
                    .and_then(shell_target)
                    .is_none_or(|p| !Path::new(&p).is_file()),
            path: cmd.display().to_string(),
            note: if installed {
                "新开终端窗口后生效".into()
            } else {
                String::new()
            },
        })
    }

    pub fn change(install: bool) -> io::Result<()> {
        let dir = dir()?;
        let cmd = dir.join("urd.cmd");
        let bash = dir.join("urd");
        let has_cmd = read_script(&cmd, CMD_HEADER)?.is_some();
        let has_bash = read_script(&bash, HEADER)?.is_some();
        let key = CURRENT_USER
            .create("Environment")
            .map_err(io::Error::other)?;
        let old = user_path(&key)?;
        let new = update_path_value(&old, BIN, install);
        if install {
            let exe = env::current_exe()?;
            let exe = dunce::simplified(&exe).to_string_lossy();
            let launcher = command(&exe)?;
            fs::create_dir_all(&dir)?;
            fs::write(&cmd, launcher)?;
            fs::write(
                &bash,
                format!(
                    "{HEADER}{} \"$@\" >/dev/null 2>&1 &\n",
                    quote(&exe.replace('\\', "/"))
                ),
            )?;
        } else {
            if has_cmd {
                fs::remove_file(cmd)?;
            }
            if has_bash {
                fs::remove_file(bash)?;
            }
        }
        if old != new {
            key.set_expand_string("Path", new)
                .map_err(io::Error::other)?;
            unsafe {
                let _ = SendMessageTimeoutW(
                    HWND_BROADCAST,
                    WM_SETTINGCHANGE,
                    WPARAM(0),
                    LPARAM(w!("Environment").as_ptr() as isize),
                    SMTO_ABORTIFHUNG,
                    5000,
                    None,
                );
            }
        }
        Ok(())
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod platform {
    use super::*;
    pub fn status() -> io::Result<CliStatus> {
        Ok(CliStatus::default())
    }
    pub fn change(_: bool) -> io::Result<()> {
        Err(io::Error::other("当前系统不支持"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mac_script_quotes_path_and_forwards_arguments() {
        let exe = "/Applications/Pat's Urd Desktop.app/Contents/MacOS/urd-desktop";
        let script = render_macos_script(exe);
        assert!(script.starts_with("#!/bin/sh\n# urd-desktop-cli\n"));
        assert!(script.contains(r#"exec '/Applications/Pat'\''s Urd Desktop.app/Contents/MacOS/urd-desktop' --urd-cli "$@""#));
        assert_eq!(shell_target(&script), Some(exe.to_owned()));
    }

    #[test]
    fn windows_cmd_is_ascii_even_with_chinese_user_name() {
        let roots = [("LOCALAPPDATA", r"C:\Users\小明\AppData\Local")];
        let cmd = render_windows_cmd(
            r"C:\Users\小明\AppData\Local\Urd Desktop\urd-desktop.exe",
            &roots,
        )
        .unwrap();
        assert!(cmd.is_ascii());
        assert!(cmd.contains(r#"start "" "%LOCALAPPDATA%\Urd Desktop\urd-desktop.exe" %*"#));
        assert!(render_windows_cmd(r"D:\自定义\urd.exe", &roots).is_none());
    }

    #[test]
    fn path_changes_only_the_exact_bin_entry() {
        let bin = r"%LOCALAPPDATA%\Urd\bin";
        let old = r"C:\Tools;%localappdata%\urd\BIN\;%LOCALAPPDATA%\Urd\bin2";
        assert_eq!(update_path_value("", bin, true), bin);
        assert_eq!(update_path_value("", bin, false), "");
        assert_eq!(update_path_value(old, bin, true), old);
        assert_eq!(
            update_path_value(&format!("{old};{bin}"), bin, false),
            r"C:\Tools;%LOCALAPPDATA%\Urd\bin2"
        );
        assert_eq!(
            update_path_value("C:\\Tools", bin, true),
            format!("C:\\Tools;{bin}")
        );
        assert_eq!(
            update_path_value("C:\\Tools;", bin, true),
            format!("C:\\Tools;{bin}")
        );
    }
}
