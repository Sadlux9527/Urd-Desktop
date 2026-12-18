//! proc.run：直接跑一个程序（不经过 shell），有超时和输出上限。
//! 老页面写死了 /usr/bin/git 之类的路径；路径不存在时按文件名去 PATH 里找，Windows 上也能跑。

use super::{b64, expand, home, s, shown, R, READ_MAX};
use base64::Engine;
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

#[cfg(unix)]
const EXTRA_PATH: &str = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

fn search_path() -> Vec<PathBuf> {
    let v: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    #[cfg(unix)]
    let v: Vec<PathBuf> = v
        .into_iter()
        .chain(EXTRA_PATH.split(':').map(PathBuf::from))
        .collect();
    // Git 和 Node 的安装包默认目录：装的时候没勾「加到 PATH」，或者装完还没重新登录，PATH 里就没有
    #[cfg(windows)]
    let v: Vec<PathBuf> = v
        .into_iter()
        .chain(
            [
                ("ProgramFiles", r"Git\cmd"),
                ("LOCALAPPDATA", r"Programs\Git\cmd"),
                ("ProgramFiles", "nodejs"),
            ]
            .into_iter()
            .filter_map(|(k, d)| std::env::var_os(k).map(|b| PathBuf::from(b).join(d))),
        )
        .collect();
    v
}

const WIN_EXT: [&str; 4] = [".exe", ".cmd", ".bat", ".com"];

/// 一个名字在 Windows 上可能对应的文件名。npm 会在 npm.cmd 旁边放一个没有扩展名的 sh 脚本，所以原名排最后。
fn names(name: &str, windows: bool) -> Vec<String> {
    let lower = name.to_ascii_lowercase();
    if !windows || WIN_EXT.iter().any(|e| lower.ends_with(e)) {
        return vec![name.to_string()];
    }
    WIN_EXT
        .iter()
        .map(|e| format!("{name}{e}"))
        .chain([name.to_string()])
        .collect()
}

fn executable_file(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.is_file() && std::fs::metadata(path).is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    path.is_file()
}

fn find_command(dirs: &[PathBuf], candidates: &[String]) -> Option<PathBuf> {
    dirs.iter()
        .flat_map(|dir| candidates.iter().map(move |name| dir.join(name)))
        .find(|candidate| executable_file(candidate))
}

/// 找可执行文件：给的路径存在就用；否则按文件名在 PATH 里找（Windows 补 .exe/.cmd/.bat）。
pub fn resolve(exe: &str) -> Option<PathBuf> {
    resolve_in(exe, search_path(), true)
}

fn resolve_in(
    exe: &str,
    dirs: impl IntoIterator<Item = PathBuf>,
    try_home: bool,
) -> Option<PathBuf> {
    let p = expand(exe, &home());
    let names = names(&p.file_name()?.to_string_lossy(), cfg!(windows));
    let here = p
        .parent()
        .filter(|_| try_home || exe.contains('/'))
        .map(Path::to_path_buf);
    let dirs: Vec<_> = here.into_iter().chain(dirs).collect();
    find_command(&dirs, &names)
}

#[cfg(unix)]
fn effective_path(explicit: Option<&str>) -> std::ffi::OsString {
    if let Some(path) = explicit {
        return path.into();
    }
    let base = tauri::async_runtime::block_on(crate::shell_path::get())
        .map(std::ffi::OsString::from)
        .or_else(|| std::env::var_os("PATH"));
    let mut dirs: Vec<_> = base.iter().flat_map(std::env::split_paths).collect();
    for dir in EXTRA_PATH.split(':').map(PathBuf::from) {
        if !dirs.contains(&dir) {
            dirs.push(dir);
        }
    }
    std::env::join_paths(dirs).expect("paths split on ':' can be joined")
}

/// 超时后连同它拉起的子进程一起停，不然子进程还占着输出管道，读输出会一直等下去。
/// 子进程要自成一个进程组（process_group(0)）。
pub(crate) fn kill_tree(pid: u32) {
    #[cfg(unix)]
    unsafe {
        libc::kill(-(pid as libc::pid_t), libc::SIGKILL);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill")
            .args(["/T", "/F", "/PID", &pid.to_string()])
            .creation_flags(0x0800_0000)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

#[derive(Default)]
struct CapturedOutput {
    bytes: Vec<u8>,
    truncated: bool,
}

struct OutputReader {
    retained: Arc<Mutex<Option<CapturedOutput>>>,
    worker: JoinHandle<()>,
}

impl OutputReader {
    fn new(mut pipe: impl Read + Send + 'static, cap: usize) -> Self {
        let retained = Arc::new(Mutex::new(Some(CapturedOutput::default())));
        let capture = Arc::clone(&retained);
        let worker = std::thread::spawn(move || {
            let mut buf = [0u8; 65536];
            while let Ok(n) = pipe.read(&mut buf) {
                if n == 0 {
                    break;
                }
                let mut slot = capture.lock().unwrap();
                let Some(out) = slot.as_mut() else {
                    // Keep inherited pipes open after the deadline so later background
                    // writes do not get a broken pipe, but no longer retain any bytes.
                    drop(slot);
                    let _ = std::io::copy(&mut pipe, &mut std::io::sink());
                    break;
                };
                let room = cap - out.bytes.len();
                out.truncated |= n > room;
                out.bytes.extend_from_slice(&buf[..n.min(room)]);
            }
        });
        Self { retained, worker }
    }

    fn finish(self) -> CapturedOutput {
        if self.worker.is_finished() {
            let _ = self.worker.join();
        }
        self.retained.lock().unwrap().take().unwrap_or_default()
    }
}

pub fn run(a: &Value) -> R {
    let exe_arg = s(a, "exe").filter(|e| !e.is_empty()).ok_or("缺少 exe")?;
    let cwd = s(a, "cwd")
        .filter(|c| !c.is_empty())
        .map(|c| expand(c, &home()));
    #[cfg(unix)]
    let explicit_path = s(&a["env"], "PATH");
    #[cfg(unix)]
    let path = effective_path(explicit_path);
    #[cfg(unix)]
    let exe = {
        // Relative PATH entries are relative to the child's working directory.
        let base = cwd.clone().or_else(|| std::env::current_dir().ok());
        let dirs = std::env::split_paths(&path).map(|dir| {
            if let Some(base) = &base {
                base.join(dir)
            } else {
                dir
            }
        });
        resolve_in(exe_arg, dirs, explicit_path.is_none())
    };
    #[cfg(not(unix))]
    let exe = resolve(exe_arg);
    let exe = exe.ok_or_else(|| format!("程序不存在：{exe_arg}"))?;
    let args: Vec<String> = a["args"]
        .as_array()
        .map(|v| {
            v.iter()
                .map(|x| {
                    x.as_str()
                        .map(String::from)
                        .unwrap_or_else(|| x.to_string())
                })
                .collect()
        })
        .unwrap_or_default();
    let timeout = Duration::from_millis(
        a["timeoutMs"]
            .as_f64()
            .map(|t| t.clamp(100.0, 600_000.0) as u64)
            .unwrap_or(30_000),
    );
    let cap = a["maxOutput"]
        .as_u64()
        .map(|c| c.clamp(1024, READ_MAX))
        .unwrap_or(1024 * 1024) as usize;
    let b64out = s(a, "encoding") == Some("base64");
    let stdin: Option<Vec<u8>> = match (s(a, "stdin"), s(a, "stdinB64")) {
        (Some(t), _) => Some(t.as_bytes().to_vec()),
        (None, Some(b)) => Some(b64().decode(b).map_err(|e| e.to_string())?),
        _ => None,
    };

    let mut cmd = Command::new(&exe);
    cmd.args(&args);
    // macOS / Linux: minimal environment and the same PATH used to resolve the executable.
    // Windows must inherit variables such as SystemRoot.
    #[cfg(unix)]
    {
        cmd.env_clear();
        for k in ["HOME", "USER", "LOGNAME", "TMPDIR", "LANG", "SHELL"] {
            if let Ok(v) = std::env::var(k) {
                cmd.env(k, v);
            }
        }
        cmd.env("PATH", path);
        // 自成一个进程组，超时好一起停
        std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    if let Some(env) = a["env"].as_object() {
        for (k, v) in env {
            if let Some(v) = v.as_str() {
                cmd.env(k, v);
            }
        }
    }
    if let Some(cwd) = cwd {
        cmd.current_dir(cwd);
    }
    cmd.stdin(if stdin.is_some() {
        Stdio::piped()
    } else {
        Stdio::null()
    })
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());

    let t0 = Instant::now();
    let mut child = cmd.spawn().map_err(|e| format!("启动失败：{e}"))?;
    if let (Some(data), Some(mut w)) = (stdin, child.stdin.take()) {
        std::thread::spawn(move || {
            let _ = w.write_all(&data);
        });
    }
    let out = OutputReader::new(child.stdout.take().ok_or("no stdout")?, cap);
    let err = OutputReader::new(child.stderr.take().ok_or("no stderr")?, cap);

    let mut child_done = false;
    let mut status = None;
    let timed_out = loop {
        if !child_done {
            match child.try_wait() {
                Ok(None) => {}
                result => {
                    child_done = true;
                    status = result.ok().flatten();
                }
            }
        }
        if child_done && out.worker.is_finished() && err.worker.is_finished() {
            break false;
        }
        let remaining = timeout.saturating_sub(t0.elapsed());
        if remaining.is_zero() {
            break true;
        }
        std::thread::sleep(remaining.min(Duration::from_millis(10)));
    };
    if timed_out && !child_done {
        kill_tree(child.id());
        let _ = child.kill();
        status = child.wait().ok();
    }
    let out = out.finish();
    let err = err.finish();
    let code = status.and_then(|s| s.code()).unwrap_or(-1);
    #[cfg(unix)]
    let signal = {
        use std::os::unix::process::ExitStatusExt;
        status.and_then(|s| s.signal()).unwrap_or(0)
    };
    #[cfg(not(unix))]
    let signal = 0;
    let text = |b: Vec<u8>| {
        if b64out {
            b64().encode(b)
        } else {
            String::from_utf8_lossy(&b).into_owned()
        }
    };
    Ok(json!({
        "code": code, "signal": signal, "stdout": text(out.bytes), "stderr": text(err.bytes),
        "truncated": out.truncated || err.truncated, "timedOut": timed_out, "ms": t0.elapsed().as_millis() as u64, "exe": shown(&exe),
    }))
}

#[cfg(all(test, target_os = "macos", debug_assertions))]
#[path = "proc_path_tests.rs"]
mod path_tests;

#[cfg(test)]
mod tests {
    use super::*;

    const PIPE_FIXTURE: &str = "native::proc::tests::proc_pipe_fixture";
    const PIPE_FIXTURE_ADDR: &str = "URD_PROC_PIPE_FIXTURE_ADDR";
    const PIPE_FIXTURE_HOLDER: &str = "URD_PROC_PIPE_FIXTURE_HOLDER";

    #[test]
    fn windows_names_prefer_real_programs() {
        assert_eq!(
            names("npm", true),
            ["npm.exe", "npm.cmd", "npm.bat", "npm.com", "npm"]
        );
        assert_eq!(names("Git.EXE", true), ["Git.EXE"]);
        assert_eq!(names("python3.11", true)[0], "python3.11.exe");
        assert_eq!(names("git", false), ["git"]);
    }

    #[cfg(unix)]
    #[test]
    fn skips_non_executable_command_and_uses_later_path_match() {
        use std::os::unix::fs::PermissionsExt;
        let dirs = tempfile::tempdir().unwrap();
        let first = dirs.path().join("first");
        let second = dirs.path().join("second");
        std::fs::create_dir_all(&first).unwrap();
        std::fs::create_dir_all(&second).unwrap();
        std::fs::write(first.join("probe-command"), "not executable").unwrap();
        let executable = second.join("probe-command");
        std::fs::write(&executable, "#!/bin/sh\nexit 0\n").unwrap();
        std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o755)).unwrap();

        assert_eq!(
            find_command(&[first, second], &["probe-command".into()]),
            Some(executable)
        );
    }

    /// 页面写死的 /usr/bin/git 换个目录也找得到
    #[test]
    fn falls_back_to_path() {
        let git = resolve("/no/such/dir/git").expect("本机应该有 git");
        assert!(git.is_file());
    }

    #[cfg(unix)]
    #[test]
    fn timeout_stops_grandchildren() {
        let t = Instant::now();
        let r = run(&json!({ "exe": "/bin/sh", "args": ["-c", "sleep 20 & sleep 20; echo no"], "timeoutMs": 300, "env": { "PATH": EXTRA_PATH } })).unwrap();
        assert_eq!(r["timedOut"], true);
        assert!(t.elapsed() < Duration::from_secs(5));
    }

    #[test]
    #[ignore = "subprocess fixture"]
    fn proc_pipe_fixture() {
        // Only when the test below starts it; a plain `--include-ignored` run passes by.
        let Ok(addr) = std::env::var(PIPE_FIXTURE_ADDR) else {
            return;
        };
        if std::env::var_os(PIPE_FIXTURE_HOLDER).is_some() {
            let mut stream = std::net::TcpStream::connect(addr).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(10)))
                .unwrap();
            stream.write_all(b"ready").unwrap();
            stream.read_exact(&mut [0]).unwrap();
            std::io::stdout().write_all(b"background stdout\n").unwrap();
            std::io::stderr().write_all(b"background stderr\n").unwrap();
            stream.write_all(b"alive").unwrap();
            // Close our side ourselves and wait for the test to close its side. Left to process
            // exit, Windows resets the connection and the test's read fails with 10054.
            stream.shutdown(std::net::Shutdown::Write).unwrap();
            let _ = stream.read(&mut [0]);
            std::process::exit(0);
        }
        println!("parent stdout");
        eprintln!("parent stderr");
        let mut holder = Command::new(std::env::current_exe().unwrap());
        holder
            .args(["--exact", PIPE_FIXTURE, "--ignored", "--nocapture"])
            .env(PIPE_FIXTURE_HOLDER, "1")
            .stdout(Stdio::inherit())
            .stderr(Stdio::inherit());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            holder.creation_flags(0x0800_0000);
        }
        holder.spawn().unwrap();
        std::process::exit(23);
    }

    #[tokio::test]
    async fn deadline_covers_inherited_output_without_stopping_background_process() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::time::timeout;

        let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let env = json!({ (PIPE_FIXTURE_ADDR): addr });
        #[cfg(unix)]
        let env = {
            let mut env = env;
            env["PATH"] = EXTRA_PATH.into();
            env
        };
        let mut request = tokio::task::spawn_blocking(move || {
            run(&json!({
                "exe": std::env::current_exe().unwrap(),
                "args": ["--exact", PIPE_FIXTURE, "--ignored", "--nocapture"],
                "env": env,
                "timeoutMs": Duration::from_secs(1).as_millis(),
            }))
        });

        let guard = Duration::from_secs(5);
        let (mut holder, _) = timeout(guard, listener.accept()).await.unwrap().unwrap();
        let mut ready = [0; 5];
        timeout(guard, holder.read_exact(&mut ready))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(&ready, b"ready");

        let result = timeout(guard, &mut request).await;
        let returned_before_release = result.is_ok();
        let release = holder.write_all(b"x").await;
        let mut late = Vec::new();
        timeout(guard, holder.read_to_end(&mut late))
            .await
            .unwrap()
            .unwrap();
        // Lets the background process exit (it waits for this side to close).
        drop(holder);
        let result = match result {
            Ok(result) => result,
            Err(_) => request.await,
        }
        .unwrap()
        .unwrap();

        assert_eq!(result["timedOut"], true);
        assert!(returned_before_release);
        assert_eq!(result["code"], 23);
        assert!(result["stdout"].as_str().unwrap().contains("parent stdout"));
        assert!(result["stderr"].as_str().unwrap().contains("parent stderr"));
        assert!(!result["stdout"]
            .as_str()
            .unwrap()
            .contains("background stdout"));
        assert!(!result["stderr"]
            .as_str()
            .unwrap()
            .contains("background stderr"));
        release.unwrap();
        assert_eq!(late, b"alive");
    }
}
