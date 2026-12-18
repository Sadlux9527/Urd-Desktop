//! 官方 C2 Cloud 内核：找 bridge.json、看进程在不在、不在就拉起来。
//! bridge.json 的 token 只经命令返回给页面（内存里用），这里不落盘、不打日志。

use serde_json::{json, Value};
use std::path::PathBuf;

pub const DEFAULT_ID: &str = "com.c2ly.cloud";

/// 内核的 bundle id / identifier；测试时用 C2_KERNEL_ID 指到别的副本（例如 com.c2ly.cloud.bgtest）。
pub fn kernel_id() -> String {
    if !cfg!(debug_assertions) {
        return DEFAULT_ID.to_string();
    }
    std::env::var("C2_KERNEL_ID")
        .ok()
        .filter(|id| {
            id.strip_prefix("com.c2ly.cloud.").is_some_and(|suffix| {
                !suffix.is_empty()
                    && suffix
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'.')
            })
        })
        .unwrap_or_else(|| DEFAULT_ID.to_string())
}

/// 官方用 Tauri 的 app_config_dir()：macOS ~/Library/Application Support/<id>，Windows %APPDATA%\<id>，Linux ~/.config/<id>
fn config_dir(id: &str) -> Option<PathBuf> {
    Some(dirs::config_dir()?.join(id))
}

pub fn pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    #[cfg(unix)]
    {
        let r = unsafe { libc::kill(pid as libc::pid_t, 0) };
        r == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let out = std::process::Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"])
            .creation_flags(0x0800_0000)
            .output();
        match out {
            Ok(o) => String::from_utf8_lossy(&o.stdout).contains(&format!("\"{pid}\"")),
            Err(_) => true,
        }
    }
}

/// { id, found, alive, running, port, token, pid, version, bridge, age }；没有 bridge.json 时 found=false。
/// bridge 是桥接版本（0.1.48 起是 2，以前没有）；age 是 bridge.json 写下多少毫秒了，官方每次启动都重写它。
/// alive 只看 pid 在不在，running 还认过它就是官方程序。
pub fn info(id: &str) -> Value {
    let Some(path) = config_dir(id).map(|d| d.join("bridge.json")) else {
        return json!({ "id": id, "found": false, "alive": false });
    };
    let Ok(text) = std::fs::read_to_string(&path) else {
        return json!({ "id": id, "found": false, "alive": false });
    };
    let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    let pid = v["pid"].as_u64().unwrap_or(0) as u32;
    let alive = pid_alive(pid);
    let age = std::fs::metadata(&path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.elapsed().ok())
        .map(|d| d.as_millis() as u64);
    json!({
        "id": id, "found": true, "alive": alive, "running": alive && running(id),
        "port": v["port"], "token": v["token"], "pid": pid, "version": v["version"],
        "bridge": v["bridge"], "age": age,
    })
}

/// 官方是不是真的在跑。bridge.json 在官方异常退出后会留下，里面的 pid 可能已经归了别的程序，所以再认一下是不是它。
pub fn running(id: &str) -> bool {
    live_pid(id).is_some()
}

fn live_pid(id: &str) -> Option<u32> {
    // 上次认过不是官方的 pid 就不再查：连着的时候每几秒看一次，Windows 上每查一次要起一个 tasklist
    static GONE: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    use std::sync::atomic::Ordering::Relaxed;
    let text = std::fs::read_to_string(config_dir(id)?.join("bridge.json")).ok()?;
    let pid = serde_json::from_str::<Value>(&text).ok()?["pid"].as_u64()? as u32;
    if pid == 0 || pid == GONE.load(Relaxed) {
        return None;
    }
    if pid_alive(pid) && is_kernel(pid, id) {
        return Some(pid);
    }
    GONE.store(pid, Relaxed);
    None
}

#[cfg(target_os = "macos")]
fn is_kernel(pid: u32, id: &str) -> bool {
    use objc2_app_kit::NSRunningApplication;
    NSRunningApplication::runningApplicationWithProcessIdentifier(pid as libc::pid_t)
        .is_some_and(|a| a.bundleIdentifier().is_some_and(|b| b.to_string() == id))
}

#[cfg(windows)]
fn is_kernel(pid: u32, _id: &str) -> bool {
    use std::os::windows::process::CommandExt;
    let out = std::process::Command::new("tasklist")
        .args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"])
        .creation_flags(0x0800_0000)
        .output();
    out.is_ok_and(|o| o.status.success() && is_kernel_exe(&String::from_utf8_lossy(&o.stdout)))
}

#[cfg(not(any(target_os = "macos", windows)))]
fn is_kernel(_pid: u32, _id: &str) -> bool {
    true
}

/// tasklist 一行的第一格是程序名：装好的叫 C2 Cloud.exe 或 c2ly-desktop.exe。
#[cfg(any(windows, test))]
fn is_kernel_exe(csv: &str) -> bool {
    let name = csv
        .trim()
        .split(',')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(name.trim_matches('"'), "c2 cloud.exe" | "c2ly-desktop.exe")
}

/// 退出官方并等进程真的没了。官方开着「关窗后留在后台」时窗口是藏着的，客气的请求关不掉它，
/// 过几秒就直接结束（用户已经点了同意）。
pub fn quit(id: &str) -> Result<(), String> {
    match live_pid(id) {
        Some(pid) => end(pid, std::time::Duration::from_secs(6)),
        None => Ok(()),
    }
}

fn end(pid: u32, patience: std::time::Duration) -> Result<(), String> {
    for force in [false, true] {
        signal(pid, force);
        let t0 = std::time::Instant::now();
        while t0.elapsed() < patience {
            if !pid_alive(pid) {
                return Ok(());
            }
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
    }
    Err("官方 C2 Cloud 没有退出，请手动退出它再试".into())
}

#[cfg(unix)]
fn signal(pid: u32, force: bool) {
    unsafe {
        libc::kill(
            pid as libc::pid_t,
            if force { libc::SIGKILL } else { libc::SIGTERM },
        )
    };
}

#[cfg(windows)]
fn signal(pid: u32, force: bool) {
    use std::os::windows::process::CommandExt;
    let pid = pid.to_string();
    let mut args = vec!["/PID", &pid];
    if force {
        args.push("/F");
    }
    let _ = std::process::Command::new("taskkill")
        .args(args)
        .creation_flags(0x0800_0000)
        .output();
}

#[cfg(any(test, windows))]
fn display_icon_path(text: &str) -> &str {
    let text = text.trim();
    let path = match text.rsplit_once(',') {
        Some((path, index)) if index.trim().parse::<i32>().is_ok() => path.trim(),
        _ => text,
    };
    path.strip_prefix('"')
        .and_then(|tail| tail.strip_suffix('"'))
        .unwrap_or(path)
}

/// 找 Windows 上装好的官方 exe：注册表卸载项里的 DisplayIcon，退到常见安装位置。
#[cfg(windows)]
fn windows_exe() -> Option<PathBuf> {
    use std::os::windows::process::CommandExt;
    for root in ["HKCU", "HKLM"] {
        let key = format!(r"{root}\Software\Microsoft\Windows\CurrentVersion\Uninstall\C2 Cloud");
        if let Ok(o) = std::process::Command::new("reg")
            .args(["query", &key, "/v", "DisplayIcon"])
            .creation_flags(0x0800_0000)
            .output()
        {
            let s = String::from_utf8_lossy(&o.stdout);
            if let Some(line) = s.lines().find(|l| l.contains("DisplayIcon")) {
                if let Some(p) = line.split("REG_SZ").nth(1) {
                    let p = PathBuf::from(display_icon_path(p));
                    if p.exists() {
                        return Some(p);
                    }
                }
            }
        }
    }
    let mut cands = vec![];
    for base in [
        std::env::var("LOCALAPPDATA").ok(),
        std::env::var("ProgramFiles").ok(),
    ]
    .into_iter()
    .flatten()
    {
        for exe in ["C2 Cloud.exe", "c2ly-desktop.exe"] {
            cands.push(PathBuf::from(&base).join("C2 Cloud").join(exe));
        }
    }
    cands.into_iter().find(|p| p.exists())
}

/// 拉起官方内核。已在运行时不动它（macOS 上再 open 会触发 Reopen 把官方窗口叫出来）。
/// exe：Windows 上自定义安装位置时由页面传入。
pub fn launch(id: &str, exe: Option<String>) -> Result<Value, String> {
    let cur = info(id);
    if cur["running"].as_bool() == Some(true) {
        return Ok(json!({ "launched": false, "running": true }));
    }
    start(id, exe)
}

/// open：没在跑就拉起；window：把官方窗口叫出来（再启动一次，官方的单实例 / Reopen 会显示窗口）；restart：关掉再开；
/// hide：把官方窗口收起来；quit：退出并等它真的没了（内置核心接管前）。
pub fn ctl(id: &str, action: &str, exe: Option<String>) -> Result<Value, String> {
    match action {
        "open" => launch(id, exe),
        "window" => start(id, exe),
        "hide" => Ok(json!({ "hidden": hide_verified(live_pid(id), hide) })),
        "restart" => {
            quit(id)?;
            start(id, exe)
        }
        "quit" => quit(id).map(|()| json!({ "running": false })),
        _ => Err(format!("不认识的动作 {action}")),
    }
}

/// 官方还没有后台模式时，由壳把它的窗口收起来。macOS 等同按 ⌘H（Dock 图标还在）；
/// Windows 只最小化：窗口真隐藏后，restart 用的 taskkill 找不到窗口，关不掉它。
#[cfg(target_os = "macos")]
fn hide(pid: u32) -> bool {
    use objc2_app_kit::NSRunningApplication;
    NSRunningApplication::runningApplicationWithProcessIdentifier(pid as libc::pid_t)
        .is_some_and(|a| a.hide())
}

fn hide_verified(pid: Option<u32>, hide: impl FnOnce(u32) -> bool) -> bool {
    pid.is_some_and(hide)
}

#[cfg(windows)]
fn hide(pid: u32) -> bool {
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowTextLengthW, GetWindowThreadProcessId, IsWindowVisible,
        ShowWindowAsync, SW_SHOWMINNOACTIVE,
    };
    unsafe extern "system" fn each(h: HWND, l: LPARAM) -> BOOL {
        let ctx = &mut *(l.0 as *mut (u32, bool));
        let mut pid = 0u32;
        GetWindowThreadProcessId(h, Some(&mut pid));
        if pid == ctx.0 && IsWindowVisible(h).as_bool() && GetWindowTextLengthW(h) > 0 {
            let _ = ShowWindowAsync(h, SW_SHOWMINNOACTIVE);
            ctx.1 = true;
        }
        true.into()
    }
    let mut ctx = (pid, false);
    if pid != 0 {
        let _ = unsafe { EnumWindows(Some(each), LPARAM(&mut ctx as *mut _ as isize)) };
    }
    ctx.1
}

#[cfg(not(any(target_os = "macos", windows)))]
fn hide(_pid: u32) -> bool {
    false
}

fn start(id: &str, exe: Option<String>) -> Result<Value, String> {
    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("/usr/bin/open");
        match exe.filter(|s| !s.is_empty()) {
            Some(app) => cmd.arg(app),
            None => cmd.args(["-b", id]),
        };
        let out = cmd.output().map_err(|e| e.to_string())?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(if err.is_empty() {
                format!("没找到 {id}，先装官方 C2 Cloud")
            } else {
                err
            });
        }
        Ok(json!({ "launched": true }))
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = id; // Windows 按安装位置找，不看 id
        let path = exe
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .or_else(windows_exe)
            .ok_or("没找到官方 C2 Cloud，先安装它，或在设置里填 exe 位置")?;
        // DETACHED_PROCESS：官方程序不跟着本程序的控制台
        std::process::Command::new(&path)
            .creation_flags(0x0000_0008)
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(json!({ "launched": true, "path": path }))
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let path = exe
            .filter(|s| !s.is_empty())
            .ok_or("这个系统上要指定官方程序位置")?;
        std::process::Command::new(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(json!({ "launched": true }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_display_icon_path_and_removes_icon_index() {
        let path = r"C:\Projects, Inc\C2 Cloud.exe";
        assert_eq!(display_icon_path(&format!(r#"  "{path}",-1  "#)), path);
        assert_eq!(display_icon_path(&format!("{path},0")), path);
        assert_eq!(display_icon_path(&format!(r#""{path}""#)), path);
    }

    #[test]
    fn only_the_official_program_counts_as_running() {
        assert!(is_kernel_exe(
            "\"C2 Cloud.exe\",\"12\",\"Console\",\"1\",\"9 K\"\r\n"
        ));
        assert!(is_kernel_exe(
            "\"c2ly-desktop.exe\",\"12\",\"Console\",\"1\",\"9 K\""
        ));
        assert!(!is_kernel_exe(
            "\"urd-desktop.exe\",\"12\",\"Console\",\"1\",\"9 K\""
        ));
        assert!(!is_kernel_exe(
            "INFO: No tasks are running which match the specified criteria."
        ));
        #[cfg(target_os = "macos")]
        assert!(!is_kernel(std::process::id(), DEFAULT_ID)); // pid 活着，但不是官方程序
    }

    #[test]
    fn hide_requires_a_verified_live_kernel_pid() {
        let mut hidden = Vec::new();
        assert!(!hide_verified(None, |pid| {
            hidden.push(pid);
            true
        }));
        assert!(hidden.is_empty());
        assert!(hide_verified(Some(42), |pid| {
            hidden.push(pid);
            true
        }));
        assert_eq!(hidden, [42]);
    }

    /// 赖着不退的进程：先客气地请，不理就结束，返回时进程真的没了。
    #[cfg(unix)]
    #[test]
    fn takeover_waits_for_the_process_to_be_gone() {
        for script in ["sleep 60", "trap '' TERM; while :; do sleep 1; done"] {
            let mut child = std::process::Command::new("/bin/sh")
                .args(["-c", script])
                .spawn()
                .unwrap();
            let pid = child.id();
            std::thread::sleep(std::time::Duration::from_millis(300));
            let reap = std::thread::spawn(move || child.wait());
            end(pid, std::time::Duration::from_millis(1500)).unwrap();
            assert!(!pid_alive(pid));
            reap.join().unwrap().unwrap();
        }
    }
}
