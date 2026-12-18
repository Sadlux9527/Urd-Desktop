//! Adapted from c2lycloud/c2-cloud-client 162274b, apps/desktop/src-tauri/src/main.rs.
//! Apache-2.0, Copyright 2026 The C2 Cloud authors.
use std::collections::VecDeque;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::AppHandle;
use tokio::io::{AsyncRead, AsyncReadExt};

const SHELL_TAIL: usize = 30_000;

/// A new Git worktree of the repository holding `root`, for a conversation of its own.
#[tauri::command]
pub(crate) async fn new_worktree(root: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || c2ly_core::folders::new_worktree(&root))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Whether the project's own Claude Code hooks (.claude/settings.json) run on this computer.
#[tauri::command]
pub(crate) fn set_hooks(on: bool) {
    c2ly_core::hooks::set_enabled(on);
}
/// One directory of a project folder, for the side panel's file tree.
#[tauri::command]
pub(crate) async fn list_dir(root: String, rel: String) -> Result<Vec<(String, bool)>, String> {
    tauri::async_runtime::spawn_blocking(move || c2ly_core::folders::list(&root, &rel))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Where a path an answer named is in a project folder (see `folders::find`).
#[tauri::command]
pub(crate) async fn find_file(root: String, rel: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || c2ly_core::folders::find(&root, &rel))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// A text file of a project folder, for the side panel.
#[tauri::command]
pub(crate) async fn read_text(root: String, rel: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || c2ly_core::folders::read(&root, &rel))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[cfg(windows)]
fn windows_shell(command: &str) -> std::process::Command {
    use std::os::windows::process::CommandExt;

    let mut cmd = std::process::Command::new("cmd");
    // /S removes the outer quotes. cmd reads the command verbatim, not as a C argv entry.
    cmd.args(["/S", "/C"])
        .raw_arg(format!("\"{command}\""))
        .creation_flags(c2ly_core::CREATE_NO_WINDOW);
    cmd
}

/// A command the owner typed after `!` in the composer, run in the project folder by
/// their own shell, as in Claude Code's bash mode: `{code, out}` (stdout and stderr
/// together, the end kept when long). Two minutes at most; the folder must be one of
/// theirs.
#[tauri::command]
pub(crate) async fn run_shell(root: String, command: String) -> Result<serde_json::Value, String> {
    let dir = tauri::async_runtime::spawn_blocking(move || c2ly_core::folders::allowed(&root))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    #[cfg(windows)]
    let mut cmd = tokio::process::Command::from(windows_shell(&command));
    #[cfg(not(windows))]
    let mut cmd = {
        // A login shell: an app started from the Dock has a bare PATH otherwise.
        let shell = std::env::var("SHELL")
            .ok()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "/bin/sh".into());
        let mut c = tokio::process::Command::new(shell);
        c.args(["-lc", &command]);
        c
    };
    cmd.current_dir(&dir);
    shell_output(cmd, Duration::from_secs(120)).await
}

async fn shell_output(
    mut cmd: tokio::process::Command,
    limit: Duration,
) -> Result<serde_json::Value, String> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    // A group of its own, so that the timeout stops what the shell started too.
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let pid = child.id();
    let (stdout, read_stdout) = collect(child.stdout.take().unwrap());
    let (stderr, read_stderr) = collect(child.stderr.take().unwrap());
    let status = match tokio::time::timeout(limit, child.wait()).await {
        Ok(status) => status.map_err(|e| e.to_string())?,
        Err(_) => {
            if let Some(pid) = pid {
                crate::native::kill_tree(pid);
            }
            return Err("stopped after 2 minutes".into());
        }
    };
    // The shell is done. A job it left running (`npm run dev &`) keeps the pipes open:
    // show what there is rather than wait for it.
    let reading = async { tokio::join!(read_stdout, read_stderr) };
    let _ = tokio::time::timeout(Duration::from_millis(500), reading).await;
    let take = |tail: &Mutex<ShellTail>| std::mem::take(&mut *tail.lock().unwrap());
    Ok(
        serde_json::json!({ "code": status.code(), "out": shell_text(take(&stdout), take(&stderr)) }),
    )
}

/// Read a pipe in the background until it closes, even when nobody waits any more: a job
/// left running must not hit a broken pipe.
fn collect(
    pipe: impl AsyncRead + Unpin + Send + 'static,
) -> (
    Arc<Mutex<ShellTail>>,
    tokio::task::JoinHandle<std::io::Result<()>>,
) {
    let tail = Arc::<Mutex<ShellTail>>::default();
    let reading = tail.clone();
    (
        tail,
        tokio::spawn(async move { read_shell_tail(pipe, &reading).await }),
    )
}

/// What the owner sees: stdout, then stderr when it says anything, cut to the last
/// `SHELL_TAIL` bytes. The same text as cutting the two whole outputs joined together.
fn shell_text(stdout: ShellTail, stderr: ShellTail) -> String {
    let mut cut_output = stdout.discarded;
    let mut text = stdout.into_text();
    if stderr.non_blank && stderr.discarded {
        // stderr alone filled the tail, so no stdout or separator can survive the cut.
        cut_output = true;
        text = stderr.into_text();
    } else if stderr.non_blank {
        if !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
        }
        text.push_str(&stderr.into_text());
    }
    if text.len() > SHELL_TAIL {
        cut_output = true;
        let mut cut = text.len() - SHELL_TAIL;
        while !text.is_char_boundary(cut) {
            cut += 1;
        }
        text.drain(..cut);
    }
    if cut_output {
        text.insert_str(0, "\u{2026}\n");
    }
    text
}

#[derive(Default)]
struct ShellTail {
    bytes: VecDeque<u8>,
    discarded: bool,
    non_blank: bool,
}

impl ShellTail {
    fn push(&mut self, text: &str) {
        self.non_blank = self.non_blank || !text.trim().is_empty();
        let discard = (self.bytes.len() + text.len()).saturating_sub(SHELL_TAIL);
        self.discarded |= discard != 0;
        // A piece longer than the tail replaces everything kept so far.
        let own = discard.saturating_sub(self.bytes.len());
        self.bytes.drain(..discard - own);
        self.bytes.extend(&text.as_bytes()[own..]);
    }

    fn into_text(mut self) -> String {
        while self.bytes.front().is_some_and(|b| b & 0xc0 == 0x80) {
            self.bytes.pop_front();
        }
        String::from_utf8(self.bytes.into()).unwrap()
    }
}

async fn read_shell_tail(
    mut pipe: impl AsyncRead + Unpin,
    tail: &Mutex<ShellTail>,
) -> std::io::Result<()> {
    let mut buf = [0; 8192];
    let mut carry = 0;
    loop {
        let read = pipe.read(&mut buf[carry..]).await?;
        if read == 0 {
            if carry != 0 {
                tail.lock().unwrap().push("\u{fffd}");
            }
            return Ok(());
        }
        let end = carry + read;
        let mut remaining = &buf[..end];
        carry = 0;
        // Decode lossily before counting bytes, keeping incomplete UTF-8 for the next read.
        loop {
            match std::str::from_utf8(remaining) {
                Ok(text) => {
                    tail.lock().unwrap().push(text);
                    break;
                }
                Err(e) => {
                    let (valid, rest) = remaining.split_at(e.valid_up_to());
                    tail.lock()
                        .unwrap()
                        .push(std::str::from_utf8(valid).unwrap());
                    match e.error_len() {
                        Some(n) => {
                            tail.lock().unwrap().push("\u{fffd}");
                            remaining = &rest[n..];
                        }
                        None => {
                            carry = rest.len();
                            buf.copy_within(end - carry..end, 0);
                            break;
                        }
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    const FIXTURE: &str = "URD_SHELL_OUTPUT_FIXTURE";

    /// The old way: both outputs whole, joined, then cut.
    fn whole_then_cut(stdout: &[u8], stderr: &[u8]) -> String {
        let mut text = String::from_utf8_lossy(stdout).to_string();
        let err = String::from_utf8_lossy(stderr);
        if !err.trim().is_empty() {
            if !text.is_empty() && !text.ends_with('\n') {
                text.push('\n');
            }
            text.push_str(&err);
        }
        if text.len() > SHELL_TAIL {
            let mut cut = text.len() - SHELL_TAIL;
            while !text.is_char_boundary(cut) {
                cut += 1;
            }
            text = format!("\u{2026}\n{}", &text[cut..]);
        }
        text
    }

    #[tokio::test]
    async fn tails_read_piece_by_piece_give_the_same_text_as_cutting_the_whole_output() {
        let long = |unit: &str, bytes: usize| unit.repeat(bytes / unit.len() + 1).into_bytes();
        // A three-byte character across the 8192-byte read, and across the cut.
        let mut split_read = vec![b'a'; 8191];
        split_read.extend("\u{4e2d}\u{6587}".as_bytes());
        let mut split_cut = "\u{4e2d}".as_bytes().to_vec();
        split_cut.extend(vec![b'b'; SHELL_TAIL - 1]);
        let mut bad = vec![b'x'; 8190];
        bad.extend([0xe4, 0xb8, b'y', 0xff, 0xe4]);
        let outputs: Vec<Vec<u8>> = vec![
            vec![],
            b"short\n".to_vec(),
            b"no newline".to_vec(),
            b"   \n\t".to_vec(),
            vec![b' '; SHELL_TAIL + 500],
            vec![b'e'; SHELL_TAIL],
            vec![b'e'; SHELL_TAIL + 1],
            long("line of output\n", 3 * SHELL_TAIL),
            long("\u{4e2d}\u{6587}\u{8f93}\u{51fa}", 2 * SHELL_TAIL + 1),
            split_read,
            split_cut,
            bad,
        ];
        for stdout in &outputs {
            for stderr in &outputs {
                let (out, err) = (Mutex::default(), Mutex::default());
                read_shell_tail(&stdout[..], &out).await.unwrap();
                read_shell_tail(&stderr[..], &err).await.unwrap();
                let text = shell_text(out.into_inner().unwrap(), err.into_inner().unwrap());
                assert!(
                    text == whole_then_cut(stdout, stderr),
                    "stdout {} bytes starting {:?}, stderr {} bytes starting {:?}",
                    stdout.len(),
                    &stdout[..stdout.len().min(8)],
                    stderr.len(),
                    &stderr[..stderr.len().min(8)],
                );
            }
        }
    }

    #[test]
    #[ignore = "subprocess fixture"]
    fn shell_output_fixture() {
        // Only when the test below starts it; a plain `--include-ignored` run passes by.
        if std::env::var_os(FIXTURE).is_none() {
            return;
        }
        let mut stdout = std::io::stdout().lock();
        let mut stderr = std::io::stderr().lock();
        for _ in 0..48 * 1024 {
            stdout.write_all(&[b'A'; 1024]).unwrap();
        }
        stdout.flush().unwrap();
        // stderr is non-blank, even though its retained tail contains only whitespace.
        stderr.write_all(b"error").unwrap();
        for _ in 0..2 * 1024 {
            stderr.write_all(&[b' '; 1024]).unwrap();
        }
        stderr.write_all("\u{3000}".as_bytes()).unwrap();
        stderr.write_all(&[b'\t'; 29_999]).unwrap();
        stderr.flush().unwrap();
        std::process::exit(23);
    }

    #[cfg(unix)]
    fn sh(script: &str) -> tokio::process::Command {
        let mut cmd = tokio::process::Command::new("/bin/sh");
        cmd.args(["-c", script]);
        cmd
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn shell_output_does_not_wait_for_a_job_left_in_the_background() {
        let run = shell_output(sh("echo started; sleep 20 &"), Duration::from_secs(120));
        let out = tokio::time::timeout(Duration::from_secs(10), run)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(out["out"], "started\n");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn the_time_limit_stops_what_the_shell_started() {
        let dir = tempfile::tempdir().unwrap();
        let pid_file = dir.path().join("pid");
        let script = format!("sleep 20 & echo $! > '{}'; wait", pid_file.display());
        shell_output(sh(&script), Duration::from_secs(1))
            .await
            .unwrap_err();
        let pid: i32 = std::fs::read_to_string(&pid_file)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        // Killed at once; launchd reaps it a moment later.
        tokio::time::timeout(Duration::from_secs(5), async {
            while unsafe { libc::kill(pid, 0) } == 0 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("the background job is still running");
    }

    #[tokio::test]
    async fn shell_output_drains_both_pipes_and_keeps_the_utf8_tail() {
        let mut cmd = tokio::process::Command::new(std::env::current_exe().unwrap());
        cmd.args([
            "--exact",
            "c2::commands::project::tests::shell_output_fixture",
            "--ignored",
            "--nocapture",
        ])
        .env(FIXTURE, "1");
        let out = shell_output(cmd, Duration::from_secs(120)).await.unwrap();
        assert_eq!(out["code"], 23);
        let text = out["out"].as_str().unwrap();
        assert!(text.starts_with("\u{2026}\n"));
        let body = &text["\u{2026}\n".len()..];
        assert_eq!(body.len(), 29_999);
        assert!(body.bytes().all(|b| b == b'\t'));
    }
}

/// An image dropped on the window, as an attachment `{media_type, data}` (base64).
#[tauri::command]
pub(crate) async fn read_attachment(path: String) -> Result<serde_json::Value, String> {
    let media = match std::path::Path::new(&path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        _ => return Err("not an image".into()),
    };
    let bytes = tokio::fs::read(&path).await.map_err(|e| e.to_string())?;
    if bytes.len() > 5 * 1024 * 1024 {
        return Err("larger than 5 MB".into());
    }
    use base64::Engine;
    Ok(
        serde_json::json!({ "media_type": media, "data": base64::engine::general_purpose::STANDARD.encode(&bytes) }),
    )
}

/// Undo one of the agent's file changes shown in the panel.
#[tauri::command]
pub(crate) async fn undo_change(
    root: String,
    rel: String,
    old: Option<String>,
    new: String,
    edit: bool,
    all: bool,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        c2ly_core::folders::undo(&root, &rel, old.as_deref(), &new, edit, all)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

/// Save `text` to a file the owner picks (suggesting `name`); where it went, or none if
/// cancelled.
#[tauri::command]
pub(crate) async fn save_text(
    app: AppHandle,
    name: String,
    text: String,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let (kind, ext) = if name.ends_with(".html") {
            ("HTML", "html")
        } else {
            ("Markdown", "md")
        };
        app.dialog()
            .file()
            .set_file_name(&name)
            .add_filter(kind, &[ext])
            .blocking_save_file()
    })
    .await
    .map_err(|e| e.to_string())?;
    let Some(path) = picked.and_then(|p| p.into_path().ok()) else {
        return Ok(None);
    };
    std::fs::write(&path, text).map_err(|e| e.to_string())?;
    Ok(Some(path.display().to_string()))
}

#[cfg(all(test, windows))]
#[test]
fn preserves_windows_shell_quotes_and_compound_commands() {
    let out = windows_shell(r#"echo "one two" & echo three"#)
        .output()
        .unwrap();
    assert!(out.status.success());
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert_eq!(
        stdout.lines().map(str::trim_end).collect::<Vec<_>>(),
        ["\"one two\"", "three"]
    );
}
