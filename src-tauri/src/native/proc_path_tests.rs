use super::run;
use crate::c2::{commands::mcp, mcp_prefs::mcp_prefs};
use serde_json::json;
use std::{fs, os::unix::fs::PermissionsExt, path::Path, time::Duration};
use tokio::process::Command;

const LAUNCHD_PATH: &str = "/usr/bin:/bin:/usr/sbin:/sbin";
const FIXTURE: &str = "native::proc::path_tests::launchd_fixture";

fn script(path: &Path, body: &str) {
    fs::write(path, format!("#!/bin/sh\n{body}\n")).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

async fn launchd(case: &str) {
    let home = tempfile::tempdir().unwrap();
    let dir = home.path();
    for subdir in ["profile bin", "interactive bin", "override bin", "keys"] {
        fs::create_dir(dir.join(subdir)).unwrap();
    }
    // Keep the login and interactive files under test, but don't run the machine's
    // /etc/zprofile (path_helper) or /etc/zshrc in every concurrent fixture.
    // The standalone macOS check also exercises the host's path_helper with the same temporary HOME.
    let system_zsh = std::env::var("URD_TEST_SYSTEM_ZSH").as_deref() == Ok("1");
    if !system_zsh {
        fs::write(dir.join(".zshenv"), "unsetopt GLOBAL_RCS\n").unwrap();
    }
    fs::write(
        dir.join(".zprofile"),
        "printf '%s' \"$PATH\" > \"$HOME/login-path\"\nexport PATH=\"$HOME/profile bin:$PATH\"\nprintf 'profile banner without a newline'",
    )
    .unwrap();
    fs::write(
        dir.join(".zshrc"),
        if case == "deadline" {
            "printf '%s' \"$$\" > \"$HOME/shell-pid\"\nread ignored < \"$HOME/blocked\""
        } else {
            "export PATH=\"$HOME/interactive bin:$PATH\"\n\
             export URD_PATH_PROBE_ONLY=not-passed\n\
             printf 'interactive banner\\n'\n\
             printf x >> \"$HOME/probes\""
        },
    )
    .unwrap();
    if case == "deadline" {
        assert!(std::process::Command::new("/usr/bin/mkfifo")
            .arg(dir.join("blocked"))
            .status()
            .unwrap()
            .success());
    }
    script(
        &dir.join("profile bin/urd-profile-probe"),
        "printf '%s\\n' \"$PATH\"\nurd-interactive-probe",
    );
    script(
        &dir.join("interactive bin/urd-interactive-probe"),
        "printf 'interactive:%s\\n' \"${URD_PATH_PROBE_ONLY-unset}\"",
    );
    script(
        &dir.join("override bin/urd-interactive-probe"),
        "printf 'override:%s\\n' \"$PATH\"",
    );
    for bin in ["profile bin", "override bin"] {
        script(
            &dir.join(bin).join("urd-mcp-path-probe"),
            "printf '%s' \"$PATH\" > \"$URD_PATH_RECORD\"",
        );
    }
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", FIXTURE, "--ignored", "--nocapture"])
        .env_clear()
        .env("PATH", LAUNCHD_PATH)
        .env("SHELL", "/bin/zsh")
        .env("HOME", dir)
        .env("ZDOTDIR", dir)
        .env("CFFIXED_USER_HOME", dir)
        .env("C2DESK_TEST_KEYS", dir.join("keys"))
        .env("URD_PATH_CASE", case)
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    match tokio::time::timeout(Duration::from_secs(8), child.wait()).await {
        Ok(status) => {
            assert!(status.unwrap().success(), "{case}: launchd fixture failed");
            if system_zsh && case == "proc" {
                // Capture before the user's .zprofile and proc.run append their own directories.
                let login = fs::read_to_string(dir.join("login-path")).unwrap();
                let system = fs::read_to_string("/etc/paths").unwrap();
                for expected in system.lines().filter(|p| p.starts_with('/')) {
                    assert!(
                        login.split(':').any(|p| p == expected),
                        "missing system path: {expected}"
                    );
                }
            }
        }
        Err(_) => {
            if let Ok(pid) = fs::read_to_string(dir.join("shell-pid")) {
                let pid: libc::pid_t = pid.parse().unwrap();
                unsafe { libc::kill(-pid, libc::SIGKILL) };
            }
            child.kill().await.unwrap();
            panic!("{case}: launchd fixture did not exit");
        }
    }
}

#[tokio::test]
async fn proc_uses_profile_and_interactive_path_without_importing_shell_environment() {
    launchd("proc").await;
}

#[tokio::test]
async fn proc_explicit_path_controls_lookup_and_child() {
    launchd("override").await;
}

#[tokio::test]
async fn proc_probe_deadline_reaps_shell_and_falls_back() {
    launchd("deadline").await;
}

#[tokio::test]
async fn mcp_path_is_runtime_only_and_explicit_override_wins() {
    launchd("mcp").await;
}

#[test]
#[ignore = "subprocess fixture"]
fn launchd_fixture() {
    let Ok(case) = std::env::var("URD_PATH_CASE") else {
        return;
    };
    let home = super::home();
    let override_path = format!("{}:/bin", home.join("override bin").display());
    match case.as_str() {
        "proc" => {
            let out = run(&json!({ "exe": "urd-profile-probe" })).unwrap();
            assert_eq!(out["code"], 0);
            let (path, nested) = out["stdout"].as_str().unwrap().split_once('\n').unwrap();
            assert!(!path.contains("banner"), "{path}");
            let paths: Vec<_> = std::env::split_paths(path).collect();
            assert!(paths.contains(&home.join("profile bin")), "{path}");
            assert!(paths.contains(&home.join("interactive bin")), "{path}");
            assert_eq!(nested, "interactive:unset\n");
            let interactive = run(&json!({ "exe": "urd-interactive-probe" })).unwrap();
            assert_eq!(interactive["stdout"], "interactive:unset\n");
            assert_eq!(fs::read(home.join("probes")).unwrap(), b"x");
        }
        "override" => {
            let out =
                run(&json!({ "exe": "urd-interactive-probe", "env": { "PATH": override_path } }))
                    .unwrap();
            assert_eq!(out["stdout"], format!("override:{override_path}\n"));
        }
        "deadline" => {
            let out =
                run(&json!({ "exe": "sh", "args": ["-c", "printf '%s' \"$PATH\""] })).unwrap();
            assert_eq!(out["code"], 0);
            let path = out["stdout"].as_str().unwrap();
            assert!(
                std::env::split_paths(path).any(|dir| dir == Path::new("/usr/local/bin")),
                "{path}"
            );
            let pid: libc::pid_t = fs::read_to_string(home.join("shell-pid"))
                .unwrap()
                .parse()
                .unwrap();
            assert_eq!(
                unsafe { libc::kill(pid, 0) },
                -1,
                "probe shell still exists"
            );
            assert_eq!(
                std::io::Error::last_os_error().raw_os_error(),
                Some(libc::ESRCH)
            );
        }
        "mcp" => tauri::async_runtime::block_on(async {
            let implicit = home.join("mcp-implicit-path");
            let explicit = home.join("mcp-explicit-path");
            let original = json!({ "servers": [
                { "name": "implicit", "command": "exec urd-mcp-path-probe", "env": { "URD_PATH_RECORD": implicit } },
                { "name": "explicit", "command": "exec urd-mcp-path-probe", "env": { "URD_PATH_RECORD": explicit, "PATH": override_path } }
            ] });
            mcp_prefs(Some(original.clone())).await.unwrap();
            mcp::set_mcp(
                serde_json::from_value(original["servers"].clone()).unwrap(),
                None,
            )
            .await;
            mcp::test_mcp().await; // Both probes exit after recording the actual subprocess environment.
            assert_eq!(mcp_prefs(None).await.unwrap(), Some(original));
            assert_eq!(fs::read_to_string(explicit).unwrap(), override_path);
            let actual = fs::read_to_string(implicit).unwrap();
            assert!(
                std::env::split_paths(&actual).any(|dir| dir == home.join("profile bin")),
                "{actual}"
            );
            mcp::set_mcp(vec![], None).await;
        }),
        _ => panic!("unknown path test {case}"),
    }
}
