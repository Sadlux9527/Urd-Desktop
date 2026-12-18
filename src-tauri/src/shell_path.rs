//! Unix GUI launches do not inherit the user's shell PATH.

use std::{process::Stdio, sync::OnceLock, time::Duration};
use tokio::{io::AsyncReadExt, process::Command, sync::watch, time::timeout};

const DEADLINE: Duration = Duration::from_secs(2);
const MARKER: &[u8] = b"urd-shell-path";

fn probe() -> &'static watch::Receiver<Option<String>> {
    static PATH: OnceLock<watch::Receiver<Option<String>>> = OnceLock::new();
    PATH.get_or_init(|| {
        let (tx, rx) = watch::channel(None);
        tauri::async_runtime::spawn(async move {
            let _ = tx.send(read_shell_path().await);
        });
        rx
    })
}

pub(crate) fn start() {
    probe();
}

pub(crate) async fn get() -> Option<String> {
    // Each clone sees the one publication, even when the probe has already finished.
    let mut rx = probe().clone();
    let _ = rx.changed().await;
    let path = rx.borrow().clone();
    path
}

async fn read_shell_path() -> Option<String> {
    let shell = std::env::var_os("SHELL").filter(|s| !s.is_empty())?;
    let mut cmd = Command::new(shell);
    // Login files set up Homebrew/pyenv; nvm is commonly initialized only in interactive rc files.
    // printenv, not "$PATH": fish expands its PATH list with spaces.
    cmd.args([
        "-ilc",
        r#"printf '\000urd-shell-path\000'; /usr/bin/printenv PATH; printf '\000'"#,
    ])
    // oh-my-zsh would otherwise check for updates, and miss the deadline.
    .env("DISABLE_AUTO_UPDATE", "true")
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::null())
    .kill_on_drop(true);
    // A session of its own: an interactive shell in a background group of our terminal is
    // stopped as soon as it touches the terminal (cargo test, tauri dev). It also leads a
    // process group, so everything the rc files started can be ended with it.
    unsafe {
        cmd.pre_exec(|| {
            if libc::setsid() == -1 {
                Err(std::io::Error::last_os_error())
            } else {
                Ok(())
            }
        });
    }
    let mut child = cmd.spawn().ok()?;
    let mut stdout = child.stdout.take()?.take(1024 * 1024);
    let mut output = Vec::new();
    // Stop at the closing NUL: a job an rc file left running may keep the pipe open.
    let path = timeout(DEADLINE, async {
        let mut buf = [0; 4096];
        loop {
            match stdout.read(&mut buf).await {
                Ok(n) if n > 0 => output.extend_from_slice(&buf[..n]),
                _ => return None,
            }
            if let Some(path) = framed_path(&output) {
                return Some(path);
            }
        }
    })
    .await
    .ok()
    .flatten();
    // Only PATH was wanted: end the shell and whatever its startup files left in its group, then reap it.
    if let Some(pid) = child.id() {
        unsafe { libc::kill(-(pid as libc::pid_t), libc::SIGKILL) };
    }
    let _ = child.kill().await;
    path
}

/// The PATH between the marker and its closing NUL, once both have arrived.
fn framed_path(output: &[u8]) -> Option<String> {
    let mut fields = output.split(|&byte| byte == 0);
    fields.find(|&field| field == MARKER)?;
    let path = fields.next()?;
    fields.next()?; // A complete data frame ends with a NUL too.
    let path = std::str::from_utf8(path).ok()?.trim_end_matches('\n');
    (!path.is_empty()).then(|| path.to_string())
}

#[cfg(test)]
mod tests {
    use super::framed_path;

    #[test]
    fn path_is_taken_from_a_complete_frame_only() {
        assert_eq!(
            framed_path(b"motd\n\0urd-shell-path\0/a:/b\n\0later"),
            Some("/a:/b".into())
        );
        assert_eq!(framed_path(b"\0urd-shell-path\0/a:/b"), None);
        assert_eq!(framed_path(b"noise only"), None);
        assert_eq!(framed_path(b"\0urd-shell-path\0\n\0"), None);
    }
}
