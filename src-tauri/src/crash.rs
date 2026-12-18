//! 出错留记录：页面报的错和 Rust 的 panic 写进日志（tauri-plugin-log，在应用的日志文件夹），
//! panic 另写一份报告，下次启动时提示；启动失败弹系统对话框，不再一闪就没。
//! 只记错误信息、调用栈、版本和系统。外部网址只留到主机，凭据、邮箱和用户目录名打码。

use regex::Regex;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

/// 上次 panic 的报告。下次启动时改名成 crash-<秒>.txt 留着，再提示一次
const PENDING: &str = "last-crash.txt";
/// 留几份旧报告
const KEEP: usize = 5;

static DIR: Mutex<Option<PathBuf>> = Mutex::new(None);

/// 跟 Tauri 的 app_log_dir 一样的位置；建窗口之前就要用，那时还没有 AppHandle
pub fn guess_dir(identifier: &str) -> Option<PathBuf> {
    if cfg!(target_os = "macos") {
        dirs::home_dir().map(|h| h.join("Library/Logs").join(identifier))
    } else {
        dirs::data_local_dir().map(|d| d.join(identifier).join("logs"))
    }
}

pub fn set_dir(dir: PathBuf) {
    *DIR.lock().unwrap_or_else(|e| e.into_inner()) = Some(dir);
}

fn dir() -> Option<PathBuf> {
    DIR.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// 页面日志可能在私钥中间截断，缺少结束标记时一直遮到文本末尾。
static PRIVATE_KEY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"(?s)-----BEGIN (?:[A-Z0-9-]+ )*PRIVATE KEY-----.*?",
        r"(?:-----END (?:[A-Z0-9-]+ )*PRIVATE KEY-----|\z)",
    ))
    .unwrap()
});
static EMAIL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"[A-Za-z0-9.!#$%&'*+=?^_`{|}~-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}(?-u:\b)").unwrap()
});
static HOME: LazyLock<Regex> = LazyLock::new(|| {
    // 只有 Windows 用户名后还有路径分隔符时，才把空格算进用户名。
    Regex::new(concat!(
        r"(?im)([a-z]:(?:/|\\{1,2})users(?:/|\\{1,2}))",
        r#"[^\s/\\"'<>:;,()\[\]]+(?:(?: +[^\s/\\"'<>:;,()\[\]]+)+([/\\]))?"#,
        r#"|((?:^|[\s"'(\[<=,;]|file://)/(?:Users|home)/)[^\s/\\"'<>:;,()\[\]]+"#,
    ))
    .unwrap()
});
static CREDENTIAL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"(?i)(\b(?:(?:[a-z0-9_-]+_)?(?:token|key|password|secret)|passwd|authorization",
        r"|accessToken|refreshToken|authToken|apiKey|clientSecret|privateKey)",
        r#"(?:\\?["'])?[ \t]*[:=][ \t]*(?:\r?\n[ \t]*)?|\bbearer[ \t\r\n]+)"#,
        r"(?:(?:bearer|basic)[ \t\r\n]+)?",
        // 转义 JSON、普通引号值和裸值都不跨行。
        r#"(\\"(?:\\\\\\[^\r\n]|\\\\|[^"\\\r\n])*(?:\\")?"#,
        r#"|"(?:\\[^\r\n]|[^"\\\r\n])*"?|'(?:\\[^\r\n]|[^'\\\r\n])*'?"#,
        r"|[^\s:,;&}\])][^\s,;&}\])]*)",
    ))
    .unwrap()
});
static URL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)\b((?:https?|wss?)://)([^/\s?#"'<>)\]]+)([^\s"'<>)\]]*)"#).unwrap()
});
/// 登录码、激活码、卡密：四个一组用 - 连起来
static CODE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\b[A-Z0-9]{4}(?:-[A-Z0-9]{4})+\b").unwrap());
/// token、c2ly1. 长码这类：32 个字符以上不带 / 和 . 的一串
static LONG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[A-Za-z0-9_\-+=]{32,}").unwrap());

/// 先处理完整的私钥和网址，再匹配散落在报错和调用栈里的敏感字段。
pub fn scrub(s: &str) -> String {
    let s = PRIVATE_KEY.replace_all(s, "…");
    let s = URL.replace_all(&s, |c: &regex::Captures| {
        let (scheme, authority, tail) = (&c[1], &c[2], &c[3]);
        let hidden = if tail.is_empty() { "" } else { "/…" };
        if let Some((_, host)) = authority.rsplit_once('@') {
            return format!("{scheme}…@{host}{hidden}");
        }
        // 开发版和 Windows 正式版的页面栈帧需要文件名与行列号。
        let host = authority.split(':').next().unwrap_or_default();
        let path = match host.to_ascii_lowercase().as_str() {
            "localhost" | "127.0.0.1" | "tauri.localhost" => {
                tail.split(['?', '#']).next().unwrap_or_default()
            }
            _ => hidden,
        };
        format!("{scheme}{authority}{path}")
    });
    let s = CREDENTIAL.replace_all(&s, |c: &regex::Captures| {
        // 键盘事件里的常见按键名保留；key= 和其他不确定的短值照常遮掉。
        if c[1].trim_end() == "key:"
            && matches!(
                &c[2],
                "\"Enter\"" | "\"Escape\"" | "\"Tab\"" | "\"Backspace\""
            )
        {
            c[0].to_string()
        } else {
            format!("{}…", &c[1])
        }
    });
    let s = HOME.replace_all(&s, "${1}${3}…${2}");
    let s = EMAIL.replace_all(&s, |c: &regex::Captures| {
        // WebKit 的函数名@文件:行:列和 Git 的 user@host:repo 不是邮箱。
        if s[c.get(0).unwrap().end()..].starts_with(':') {
            c[0].to_string()
        } else {
            "…".to_string()
        }
    });
    let s = CODE.replace_all(&s, "…");
    LONG.replace_all(&s, "…").into_owned()
}

fn now() -> String {
    time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_default()
}

fn head(what: &str) -> String {
    format!(
        "Urd {} {what}\n时间（UTC）：{}\n系统：{} {}\n",
        env!("CARGO_PKG_VERSION"),
        now(),
        std::env::consts::OS,
        std::env::consts::ARCH
    )
}

fn panic_text(info: &std::panic::PanicHookInfo) -> String {
    let msg = info
        .payload()
        .downcast_ref::<&str>()
        .map(|s| s.to_string())
        .or_else(|| info.payload().downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "（没有说明）".into());
    let at = info
        .location()
        .map(|l| format!("{}:{}", l.file(), l.line()))
        .unwrap_or_default();
    let thread = std::thread::current().name().unwrap_or("?").to_string();
    let bt = std::backtrace::Backtrace::force_capture();
    scrub(&format!(
        "{}线程：{thread}\n位置：{at}\n原因：{msg}\n\n调用栈：\n{bt}\n",
        head("出错")
    ))
}

/// 装 panic 钩子：先写报告和日志，再交给原来的钩子（照常打印、照常退出）
pub fn install_panic_hook() {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let text = panic_text(info);
        log::error!(target: "urd_desktop_lib::panic", "{text}");
        if let Some(d) = dir() {
            let _ = std::fs::create_dir_all(&d);
            let _ = std::fs::write(d.join(PENDING), &text);
        }
        prev(info);
    }));
}

/// 启动失败：写一份报告，弹系统对话框说原因和日志在哪
pub fn startup_failed(err: &str) {
    let text = scrub(&format!("{}原因：{err}\n", head("启动失败")));
    let file = dir().map(|d| {
        let _ = std::fs::create_dir_all(&d);
        let f = d.join("startup-error.txt");
        let _ = std::fs::write(&f, &text);
        f
    });
    eprintln!("{text}");
    let where_ = file
        .map(|f| format!("\n\n记录在：{}", f.display()))
        .unwrap_or_default();
    rfd::MessageDialog::new()
        .set_level(rfd::MessageLevel::Error)
        .set_title("Urd 启动失败")
        .set_description(format!("{}{where_}", scrub(err)))
        .set_buttons(rfd::MessageButtons::Ok)
        .show();
}

/// 上次是不是 panic 退出的：有就把报告改名留着，返回它的路径；只提示这一次
pub fn take_pending(d: &Path) -> Option<PathBuf> {
    let p = d.join(PENDING);
    if !p.is_file() {
        return None;
    }
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|t| t.as_secs())
        .unwrap_or(0);
    let kept = d.join(format!("crash-{secs}.txt"));
    std::fs::rename(&p, &kept).ok()?;
    prune(d);
    Some(kept)
}

fn prune(d: &Path) {
    let Ok(rd) = std::fs::read_dir(d) else { return };
    let mut old: Vec<PathBuf> = rd
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("crash-") && n.ends_with(".txt"))
        })
        .collect();
    old.sort();
    while old.len() > KEEP {
        let _ = std::fs::remove_file(old.remove(0));
    }
}

/// 页面报的错（未处理的异常、Promise 拒绝、界面渲染出错），打码后写进日志
#[tauri::command]
pub fn log_error(text: String) {
    let text: String = text.chars().take(8000).collect();
    log::error!(target: "urd_desktop_lib::web", "{}", scrub(&text));
}

/// 上次意外退出的报告；没有就是 null
#[tauri::command]
pub fn last_crash(app: tauri::AppHandle) -> Option<String> {
    use tauri::Manager;
    let d = app.path().app_log_dir().ok()?;
    take_pending(&d).map(|p| p.display().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrub_keeps_hosts_and_hides_codes_and_tokens() {
        let s = scrub(
            "fetch https://c2ly.com/s/abcd?token=SECRET failed; wss://a.test:8443/link; code ABCD-EFGH-JKLM-NPQR; \
             invite K7QM-3XPA; c2ly1.eyJ1Ijoid3NzOi8vYS50ZXN0OjEiLCJjIjoiQ09ERS1BIn0; at src/components/Chat.tsx:12",
        );
        assert!(s.contains("https://c2ly.com/…"), "{s}");
        assert!(s.contains("wss://a.test:8443/…"), "{s}");
        for gone in [
            "SECRET",
            "/s/abcd",
            "ABCD-EFGH",
            "K7QM-3XPA",
            "eyJ1Ijoid3Nz",
        ] {
            assert!(!s.contains(gone), "{gone} 还在：{s}");
        }
        assert!(s.contains("src/components/Chat.tsx:12"), "{s}");
    }

    #[test]
    fn scrub_hides_email_addresses() {
        assert_eq!(
            scrub("登录失败：someone@example.com, retry <dev+qa@sub.example.org>"),
            "登录失败：…, retry <…>"
        );
    }

    #[test]
    fn scrub_keeps_file_locations_without_home_names() {
        for (path, masked) in [
            ("/Users/alice/Desktop/x.rs:3", "/Users/…/Desktop/x.rs:3"),
            ("/home/bob/src/main.rs:42", "/home/…/src/main.rs:42"),
            (r"C:\Users\Jane Doe\app\x.js:8", r"C:\Users\…\app\x.js:8"),
            ("D:/Users/小明/app/x.js:8", "D:/Users/…/app/x.js:8"),
        ] {
            assert_eq!(scrub(path), masked);
        }
    }

    #[test]
    fn scrub_hides_whole_private_keys_even_if_log_is_cut_short() {
        let s = scrub(
            "parse -----BEGIN RSA PRIVATE KEY-----\r\nabc=\r\n-----END RSA PRIVATE KEY----- failed\n\
             -----BEGIN PRIVATE KEY-----\nxyz=\n-----END PRIVATE KEY-----\n\
             -----BEGIN OPENSSH PRIVATE KEY-----\npartial",
        );
        assert_eq!(s, "parse … failed\n…\n…");
    }

    #[test]
    fn scrub_hides_short_authorization_values() {
        let s = scrub(
            "Bearer ab.cd+/=, Authorization: bEaReR xy.z; authorization=Basic dGVzdA== failed",
        );
        for gone in ["ab.cd", "xy.z", "dGVzdA"] {
            assert!(!s.contains(gone), "{s}");
        }
        assert!(s.ends_with(" failed"), "{s}");
    }

    #[test]
    fn scrub_hides_credential_fields_but_keeps_diagnostics() {
        let details = r#"Urd 0.5.0 出错 at src/components/Chat.tsx:12 urd_desktop_lib::panic std::panic::key::read key: "Enter""#;
        let s = scrub(&format!(
            r#"TOKEN=short&access_token=a.b+c== key=abc "api_key": "xyz" password='two words' passwd:123 secret="a\"TAIL99" {details}"#
        ));
        for gone in [
            "short", "a.b+c", "abc", "xyz", "two", "words", "123", "TAIL99",
        ] {
            assert!(!s.contains(gone), "{s}");
        }
        assert!(s.ends_with(details), "{s}");
    }

    #[test]
    fn scrub_handles_debug_windows_paths() {
        assert_eq!(
            scrub(r#"{"path":"C:\\Users\\alice\\Desktop\\x.rs:3"}"#),
            r#"{"path":"C:\\Users\\…\\Desktop\\x.rs:3"}"#
        );
    }

    #[test]
    fn scrub_distinguishes_home_roots_from_source_paths() {
        let frames = "at src/home/x.ts:12 at src/components/users/List.tsx:8";
        let trace = "std::backtrace at /Users/alice/.cargo/registry/src/index.crates.io-6f17d22bba15001f/tokio-1.40.0/src/lib.rs:10";
        let input = format!("{frames}\n{trace}\n(file:///home/alice/file) path=/Users/alice/a");
        assert_eq!(scrub(&input), input.replace("alice", "…"));
    }

    #[test]
    fn scrub_keeps_errors_after_bare_home_dirs() {
        let input = "failed to read /Users/alice (permission denied)\ncannot open '/Users/alice', EACCES\ncopy /Users/alice to /tmp/x";
        assert_eq!(scrub(input), input.replace("alice", "…"));
    }

    #[test]
    fn scrub_distinguishes_email_from_versions_and_frames() {
        let input = "react@19.0.0 @tauri-apps/api@2.9.0 node_modules/.pnpm/react@19.0.0/index.js:1 \
                     git@github.com:org/repo sendMessage@Chat.tsx:42:5 联系alice@example.com失败 dir/alice@example.com";
        assert_eq!(scrub(input), input.replace("alice@example.com", "…"));
    }

    #[test]
    fn scrub_hides_escaped_json_values() {
        assert_eq!(
            scrub(r#"body="{\"token\":\"abc123\",\"api_key\":\"xyz789\"}" failed"#),
            r#"body="{\"token\":…,\"api_key\":…}" failed"#
        );
    }

    #[test]
    fn scrub_hides_folded_authorization() {
        assert_eq!(
            scrub("Authorization: Bearer\nabc123\nAuthorization:\n  Basic dGVzdA==\nfailed"),
            "Authorization: …\nAuthorization:\n  …\nfailed"
        );
    }

    #[test]
    fn scrub_hides_url_userinfo_without_losing_hosts() {
        assert_eq!(
            scrub("http://admin:s3cr3t@localhost:8080/api https://alice:s3cr3t@api.example.com/v1/chat"),
            "http://…@localhost:8080/… https://…@api.example.com/…"
        );
    }

    #[test]
    fn scrub_stops_unclosed_quotes_at_stack_frames() {
        assert_eq!(
            scrub("Error: invalid key: \"unclosed\n    at App (src/App.tsx:12:3)"),
            "Error: invalid key: …\n    at App (src/App.tsx:12:3)"
        );
    }

    #[test]
    fn scrub_hides_compound_credentials_not_ordinary_words() {
        for field in [
            "refresh_token",
            "client_secret",
            "auth_token",
            "db_password",
            "signing_key",
            "accessToken",
            "refreshToken",
            "authToken",
            "apiKey",
            "clientSecret",
            "privateKey",
        ] {
            assert_eq!(
                scrub(&format!(r#""{field}":"abc123" monkey=yes turkey=no"#)),
                format!(r#""{field}":… monkey=yes turkey=no"#)
            );
        }
    }

    #[test]
    fn scrub_keeps_local_frames_without_queries_or_fragments() {
        assert_eq!(
            scrub("at App (http://localhost:5198/src/App.tsx:12:3?abc) at onClick (http://tauri.localhost/assets/index-Abc123.js:42:15#xyz) http://127.0.0.1/a.js:1:2 https://localhost.example/api"),
            "at App (http://localhost:5198/src/App.tsx:12:3) at onClick (http://tauri.localhost/assets/index-Abc123.js:42:15) http://127.0.0.1/a.js:1:2 https://localhost.example/…"
        );
    }

    const CHILD_DIR: &str = "URD_CRASH_TEST_DIR";

    /// 由下一条测试在单独的进程里跑：panic 钩子整个进程共用，同一进程里别的测试线程
    /// 这时 panic（c2::tests 故意让连接失败）也会写进这份报告
    #[test]
    #[ignore = "只在 panic_writes_a_report_that_is_picked_up_once 起的子进程里跑"]
    fn panic_in_own_process() {
        let Some(d) = std::env::var_os(CHILD_DIR) else {
            return;
        };
        set_dir(PathBuf::from(d));
        install_panic_hook();
        panic!("测试用的 panic https://x.test/p?k=SECRET");
    }

    #[test]
    fn panic_writes_a_report_that_is_picked_up_once() {
        let d = tempfile::tempdir().unwrap();
        let out = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "crash::tests::panic_in_own_process",
                "--include-ignored",
            ])
            .env(CHILD_DIR, d.path())
            .output()
            .unwrap();
        assert!(
            !out.status.success(),
            "子进程该 panic：{}",
            String::from_utf8_lossy(&out.stdout)
        );
        let text = std::fs::read_to_string(d.path().join(PENDING)).unwrap();
        assert!(text.contains("测试用的 panic https://x.test/…"), "{text}");
        assert!(!text.contains("SECRET"));
        assert!(text.contains(env!("CARGO_PKG_VERSION")));
        let kept = take_pending(d.path()).expect("该有上次的报告");
        assert_eq!(std::fs::read_to_string(&kept).unwrap(), text);
        assert!(take_pending(d.path()).is_none(), "只提示一次");
    }

    #[test]
    fn keeps_only_the_newest_reports() {
        let d = tempfile::tempdir().unwrap();
        for i in 0..8 {
            std::fs::write(d.path().join(format!("crash-{}.txt", 1000 + i)), "x").unwrap();
        }
        std::fs::write(d.path().join(PENDING), "y").unwrap();
        take_pending(d.path()).unwrap();
        let n = std::fs::read_dir(d.path()).unwrap().count();
        assert_eq!(n, KEEP);
    }
}
