//! pty.*：本机交互终端，底层是 WezTerm 的 portable-pty（macOS/Linux 伪终端，Windows ConPTY）。
//! 每个会话一个读线程，输出推 pty.data 事件给订阅的窗口，同时留最近 64KB 给页面刷新后 pty.attach 回放。

use super::{b64, emit_to, expand, home, proc, s, shown, PTY_RING, R};
use base64::Engine;
use portable_pty::{native_pty_system, Child, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, WebviewWindow};

struct Pty {
    pid: u32,
    argv0: String,
    cwd: String,
    /// Windows 上 shell 退出后就拿走（见 wait_exit）
    master: Option<Box<dyn MasterPty + Send>>,
    writer: Option<Sender<Vec<u8>>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    /// 事件发给哪个窗口；attach 时换成新的
    owner: Arc<Mutex<String>>,
    ring: Arc<Mutex<VecDeque<u8>>>,
    exit: Arc<Mutex<Option<i64>>>,
}

static PTYS: Mutex<Option<HashMap<u32, Pty>>> = Mutex::new(None);
static NEXT: Mutex<u32> = Mutex::new(0);
const EXITED_PTY_LIMIT: usize = 32;

fn writer_queue(writer: Box<dyn Write + Send>) -> Sender<Vec<u8>> {
    let (sender, receiver) = mpsc::channel::<Vec<u8>>();
    std::thread::spawn(move || {
        let mut writer = writer;
        for data in receiver {
            if writer
                .write_all(&data)
                .and_then(|()| writer.flush())
                .is_err()
            {
                break;
            }
        }
    });
    sender
}

fn with<T>(f: impl FnOnce(&mut HashMap<u32, Pty>) -> T) -> T {
    let mut g = PTYS.lock().unwrap_or_else(|e| e.into_inner());
    f(g.get_or_insert_with(HashMap::new))
}

fn retain_recent_exited<T>(m: &mut HashMap<u32, T>, is_exited: impl Fn(&T) -> bool, limit: usize) {
    let mut exited: Vec<u32> = m
        .iter()
        .filter_map(|(id, p)| is_exited(p).then_some(*id))
        .collect();
    exited.sort_unstable();
    let excess = exited.len().saturating_sub(limit);
    for id in exited.into_iter().take(excess) {
        m.remove(&id);
    }
}

fn default_argv() -> Vec<String> {
    #[cfg(windows)]
    {
        // 全新的 Windows 默认不许跑任何 .ps1，npm / pnpm 敲下去就报错（PowerShell 优先选 npm.ps1）。
        // 只给这个终端进程放开本地脚本，不改系统设置；公司组策略另有规定时以组策略为准
        [
            "powershell.exe",
            "-NoLogo",
            "-ExecutionPolicy",
            "RemoteSigned",
        ]
        .map(String::from)
        .to_vec()
    }
    #[cfg(not(windows))]
    {
        let sh = std::env::var("SHELL")
            .ok()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "/bin/zsh".into());
        vec![sh, "-l".into()]
    }
}

fn size(a: &Value) -> PtySize {
    let n = |k: &str, d: u16| a[k].as_u64().map(|v| v.clamp(1, 1000) as u16).unwrap_or(d);
    PtySize {
        rows: n("rows", 24),
        cols: n("cols", 80),
        pixel_width: 0,
        pixel_height: 0,
    }
}

fn open(app: &AppHandle, w: &WebviewWindow, a: &Value) -> R {
    let argv: Vec<String> = a["argv"]
        .as_array()
        .map(|v| {
            v.iter()
                .filter_map(|x| x.as_str().map(String::from))
                .collect()
        })
        .filter(|v: &Vec<String>| !v.is_empty())
        .unwrap_or_else(default_argv);
    let cwd = s(a, "cwd")
        .filter(|c| !c.is_empty())
        .map(|c| expand(c, &home()))
        .unwrap_or_else(home);
    let pair = native_pty_system()
        .openpty(size(a))
        .map_err(|e| e.to_string())?;
    let mut cmd = CommandBuilder::new(proc::resolve(&argv[0]).unwrap_or_else(|| (&argv[0]).into()));
    cmd.args(&argv[1..]);
    cmd.cwd(&cwd);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERM_PROGRAM", "C2");
    if std::env::var("LANG").map(|l| l.is_empty()).unwrap_or(true) {
        cmd.env("LANG", "zh_CN.UTF-8");
    }
    if let Some(env) = a["env"].as_object() {
        for (k, v) in env {
            if let Some(v) = v.as_str() {
                cmd.env(k, v);
            }
        }
    }
    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("启动失败：{e}"))?;
    drop(pair.slave);
    let pid = child.process_id().unwrap_or(0);
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let killer = child.clone_killer();

    let id = {
        let mut n = NEXT.lock().unwrap_or_else(|e| e.into_inner());
        *n += 1;
        *n
    };
    let owner = Arc::new(Mutex::new(w.label().to_string()));
    let ring = Arc::new(Mutex::new(VecDeque::with_capacity(PTY_RING)));
    let exit = Arc::new(Mutex::new(None));
    let writer = writer_queue(writer);
    with(|m| {
        m.insert(
            id,
            Pty {
                pid,
                argv0: argv[0].clone(),
                cwd: shown(&cwd),
                master: Some(pair.master),
                writer: Some(writer.clone()),
                killer,
                owner: owner.clone(),
                ring: ring.clone(),
                exit: exit.clone(),
            },
        )
    });

    let app = app.clone();
    let wait = wait_exit(id, child);
    std::thread::spawn(move || {
        let mut buf = [0u8; 16384];
        // ConPTY 一启动先问光标在哪（portable-pty 带了 INHERIT_CURSOR），没人答 shell 就不往下走。
        // 自检这类没有 xterm 的地方答不了，所以在这里答掉，也不再往页面送
        let mut ask = cfg!(windows);
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let mut out = buf[..n].to_vec();
                    if ask {
                        if let Some(i) = out.windows(4).position(|x| x == b"\x1b[6n") {
                            ask = false;
                            out.drain(i..i + 4);
                            let _ = writer.send(b"\x1b[1;1R".to_vec());
                        }
                    }
                    if out.is_empty() {
                        continue;
                    }
                    {
                        let mut r = ring.lock().unwrap_or_else(|e| e.into_inner());
                        r.extend(&out);
                        let over = r.len().saturating_sub(PTY_RING);
                        r.drain(..over);
                    }
                    let to = owner.lock().unwrap_or_else(|e| e.into_inner()).clone();
                    emit_to(
                        &app,
                        &to,
                        json!({ "type": "pty.data", "id": id, "b64": b64().encode(&out) }),
                    );
                }
            }
        }
        let code = wait();
        drop(writer);
        let (master, writer) = with(|m| {
            if let Some(pty) = m.get_mut(&id) {
                *pty.exit.lock().unwrap_or_else(|e| e.into_inner()) = Some(code);
                let master = pty.master.take();
                let writer = pty.writer.take();
                retain_recent_exited(m, |p| exited(p).0, EXITED_PTY_LIMIT);
                (master, writer)
            } else {
                (None, None)
            }
        });
        drop(master);
        drop(writer);
        let to = owner.lock().unwrap_or_else(|e| e.into_inner()).clone();
        emit_to(
            &app,
            &to,
            json!({ "type": "pty.exit", "id": id, "code": code }),
        );
    });
    Ok(json!({ "id": id, "pid": pid }))
}

/// 读完输出后用来取退出码。
/// Windows：shell 退出后 ConPTY 不会自己关输出管道，读线程等不到头，所以另起一个线程等 shell 退出再关掉 ConPTY。
#[cfg(windows)]
fn wait_exit(id: u32, mut child: Box<dyn Child + Send + Sync>) -> impl FnOnce() -> i64 + Send {
    let t = std::thread::spawn(move || {
        let code = child.wait().map(|s| s.exit_code() as i64).unwrap_or(-1);
        // 关的时候会等剩下的输出被读走，不能拿着 PTYS 的锁
        let master = with(|m| m.get_mut(&id).and_then(|p| p.master.take()));
        drop(master);
        code
    });
    move || t.join().unwrap_or(-1)
}
#[cfg(not(windows))]
fn wait_exit(_id: u32, mut child: Box<dyn Child + Send + Sync>) -> impl FnOnce() -> i64 + Send {
    move || child.wait().map(|s| s.exit_code() as i64).unwrap_or(-1)
}

fn exited(p: &Pty) -> (bool, i64) {
    match *p.exit.lock().unwrap_or_else(|e| e.into_inner()) {
        Some(c) => (true, c),
        None => (false, 0),
    }
}

#[cfg(unix)]
fn signal(p: &mut Pty, sig: i64) -> bool {
    let sig = match sig {
        2 => libc::SIGINT,
        9 => libc::SIGKILL,
        15 => libc::SIGTERM,
        _ => libc::SIGHUP,
    };
    let pid = p.pid as libc::pid_t;
    let r1 = unsafe { libc::kill(-pid, sig) };
    let r2 = unsafe { libc::kill(pid, sig) };
    r1 == 0 || r2 == 0
}
#[cfg(not(unix))]
fn signal(p: &mut Pty, _sig: i64) -> bool {
    p.killer.kill().is_ok()
}

pub fn handle(app: &AppHandle, w: &WebviewWindow, op: &str, a: &Value) -> R {
    if op == "pty.open" {
        return open(app, w, a);
    }
    if op == "pty.list" {
        return Ok(with(|m| {
            let mut ids: Vec<&u32> = m.keys().collect();
            ids.sort();
            Value::Array(ids.into_iter().map(|id| {
                let p = &m[id];
                let (ex, code) = exited(p);
                json!({ "id": id, "pid": p.pid, "exited": ex, "code": code, "argv0": p.argv0, "cwd": p.cwd })
            }).collect())
        }));
    }
    let id = a["id"].as_u64().ok_or("no such pty")? as u32;
    with(|m| {
        let p = m.get_mut(&id).ok_or("no such pty")?;
        let (ex, code) = exited(p);
        match op {
            "pty.write" => {
                if ex {
                    return Err("pty 已结束".into());
                }
                let data = super::payload(a)?;
                let n = data.len();
                // 对方不读时 worker 会卡住；后续输入留在该 PTY 的 FIFO 队列里。
                p.writer
                    .as_ref()
                    .ok_or("pty 写入通道已关闭")?
                    .send(data)
                    .map_err(|_| "pty 写入线程已结束")?;
                Ok(json!({ "written": n }))
            }
            "pty.resize" => Ok(
                json!({ "ok": !ex && p.master.as_ref().is_some_and(|x| x.resize(size(a)).is_ok()) }),
            ),
            "pty.kill" => Ok(
                json!({ "ok": !ex && signal(p, a["sig"].as_i64().or(a["signal"].as_i64()).unwrap_or(1)) }),
            ),
            "pty.attach" => {
                *p.owner.lock().unwrap_or_else(|e| e.into_inner()) = w.label().to_string();
                let replay: Vec<u8> = p
                    .ring
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .iter()
                    .copied()
                    .collect();
                Ok(
                    json!({ "id": id, "pid": p.pid, "exited": ex, "code": code, "replay": b64().encode(replay) }),
                )
            }
            _ => Err(format!("unknown op {op}")),
        }
    })
}

pub fn kill_all() {
    with(|m| {
        for p in m.values_mut() {
            if !exited(p).0 {
                let _ = p.killer.kill();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    type Writes = Arc<Mutex<Vec<(std::thread::ThreadId, Vec<u8>)>>>;

    struct RecordingWriter {
        seen: Writes,
        started: mpsc::Sender<()>,
        release: mpsc::Receiver<()>,
        recorded: mpsc::Sender<()>,
        first: bool,
    }

    impl Write for RecordingWriter {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            if self.first {
                self.first = false;
                let _ = self.started.send(());
                let _ = self.release.recv();
            }
            self.seen
                .lock()
                .unwrap()
                .push((std::thread::current().id(), bytes.to_vec()));
            let _ = self.recorded.send(());
            Ok(bytes.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn queued_writes_preserve_order_on_one_worker_even_while_writer_is_blocked() {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let (started_tx, started_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let (recorded_tx, recorded_rx) = mpsc::channel();
        let queue = writer_queue(Box::new(RecordingWriter {
            seen: seen.clone(),
            started: started_tx,
            release: release_rx,
            recorded: recorded_tx,
            first: true,
        }));
        queue.send(b"first".to_vec()).unwrap();
        started_rx.recv().unwrap();
        queue.send(b"second".to_vec()).unwrap();
        queue.send(b"third".to_vec()).unwrap();
        release_tx.send(()).unwrap();
        for _ in 0..3 {
            recorded_rx.recv().unwrap();
        }
        drop(queue);

        let records = seen.lock().unwrap();
        assert_eq!(
            records
                .iter()
                .map(|(_, bytes)| bytes.clone())
                .collect::<Vec<_>>(),
            vec![b"first".to_vec(), b"second".to_vec(), b"third".to_vec()]
        );
        assert!(records.iter().all(|(thread, _)| *thread == records[0].0));
    }

    #[test]
    fn retention_keeps_only_recent_exited_sessions_and_allows_recent_attach() {
        let mut sessions: HashMap<u32, bool> = (1..=EXITED_PTY_LIMIT as u32 + 3)
            .map(|id| (id, true))
            .collect();
        sessions.insert(999, false);
        retain_recent_exited(&mut sessions, |exited| *exited, EXITED_PTY_LIMIT);

        assert_eq!(sessions.len(), EXITED_PTY_LIMIT + 1);
        assert!(!sessions.contains_key(&1));
        assert!(!sessions.contains_key(&2));
        assert!(!sessions.contains_key(&3));
        assert!(sessions.contains_key(&(EXITED_PTY_LIMIT as u32 + 3)));
        assert!(sessions.contains_key(&999));
    }
}
