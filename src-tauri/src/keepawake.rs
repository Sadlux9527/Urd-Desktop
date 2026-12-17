use std::sync::{mpsc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

const MIN_TTL: Duration = Duration::from_secs(5);
const DEFAULT_TTL: Duration = Duration::from_secs(90);
const MAX_TTL: Duration = Duration::from_secs(300);

trait Inhibitor {
    type Guard;
    fn acquire(&self) -> Result<Self::Guard, String>;
}

struct LeaseMachine<I: Inhibitor> {
    inhibitor: I,
    lease: Option<(Instant, I::Guard)>,
}

impl<I: Inhibitor> LeaseMachine<I> {
    fn new(inhibitor: I) -> Self {
        Self {
            inhibitor,
            lease: None,
        }
    }

    fn deadline(&self) -> Option<Instant> {
        self.lease.as_ref().map(|(deadline, _)| *deadline)
    }

    fn renew(&mut self, now: Instant, ttl: Duration) -> Result<Instant, String> {
        let deadline = now + ttl.clamp(MIN_TTL, MAX_TTL);
        if let Some((until, _)) = &mut self.lease {
            *until = deadline;
        } else {
            self.lease = Some((deadline, self.inhibitor.acquire()?));
        }
        Ok(deadline)
    }

    fn release(&mut self) -> bool {
        self.lease.take().is_some()
    }

    fn expire_if_due(&mut self, now: Instant) -> bool {
        self.deadline().is_some_and(|until| until <= now) && self.release()
    }
}

enum Command {
    Renew(Duration),
    Release,
    Shutdown,
}

// 只在线程内创建和销毁系统令牌，不需要把 Objective-C 对象或 HANDLE 标成 Send。
fn run<I: Inhibitor>(mut machine: LeaseMachine<I>, rx: mpsc::Receiver<Command>) {
    loop {
        let command = match machine.deadline() {
            None => rx.recv().ok(),
            Some(deadline) => {
                match rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                    Ok(cmd) => Some(cmd),
                    Err(mpsc::RecvTimeoutError::Disconnected) => None,
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        machine.expire_if_due(Instant::now());
                        continue;
                    }
                }
            }
        };
        match command {
            Some(Command::Renew(ttl)) => {
                // 系统拒绝时不影响任务，下次续租再试。
                let _ = machine.renew(Instant::now(), ttl);
            }
            Some(Command::Release) => {
                machine.release();
            }
            Some(Command::Shutdown) | None => break,
        }
    }
}

pub struct KeepAwake {
    tx: mpsc::Sender<Command>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl KeepAwake {
    pub fn new() -> Self {
        let (tx, rx) = mpsc::channel();
        let worker = thread::spawn(move || run(LeaseMachine::new(System), rx));
        Self {
            tx,
            worker: Mutex::new(Some(worker)),
        }
    }

    pub fn shutdown(&self) {
        if let Some(worker) = self.worker.lock().unwrap().take() {
            let _ = self.tx.send(Command::Shutdown);
            let _ = worker.join();
        }
    }
}

#[tauri::command]
pub fn keepawake_lease(state: tauri::State<'_, KeepAwake>, ttl_ms: Option<u64>) {
    let ttl = ttl_ms.map(Duration::from_millis).unwrap_or(DEFAULT_TTL);
    let _ = state.tx.send(Command::Renew(ttl));
}

#[tauri::command]
pub fn keepawake_release(state: tauri::State<'_, KeepAwake>) {
    let _ = state.tx.send(Command::Release);
}

struct System;

#[cfg(target_os = "macos")]
mod mac {
    use super::{Inhibitor, System};
    use objc2::rc::{autoreleasepool, Retained};
    use objc2::runtime::{NSObjectProtocol, ProtocolObject};
    use objc2_foundation::{ns_string, NSActivityOptions, NSProcessInfo};

    pub(super) struct Activity(Retained<ProtocolObject<dyn NSObjectProtocol>>);

    impl Inhibitor for System {
        type Guard = Activity;
        fn acquire(&self) -> Result<Activity, String> {
            Ok(autoreleasepool(|_| {
                Activity(
                    NSProcessInfo::processInfo().beginActivityWithOptions_reason(
                        NSActivityOptions::UserInitiated,
                        ns_string!("Urd Desktop: running local task"),
                    ),
                )
            }))
        }
    }

    impl Drop for Activity {
        fn drop(&mut self) {
            // 令牌来自 beginActivity，仍由此 guard 持有且只结束一次。
            autoreleasepool(|_| unsafe { NSProcessInfo::processInfo().endActivity(&self.0) });
        }
    }
}

#[cfg(windows)]
mod win {
    use super::{Inhibitor, System};
    use windows::core::PWSTR;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::Power::{
        PowerClearRequest, PowerCreateRequest, PowerRequestExecutionRequired,
        PowerRequestSystemRequired, PowerSetRequest,
    };
    use windows::Win32::System::SystemServices::POWER_REQUEST_CONTEXT_VERSION;
    use windows::Win32::System::Threading::{
        POWER_REQUEST_CONTEXT_SIMPLE_STRING, REASON_CONTEXT, REASON_CONTEXT_0,
    };

    pub(super) struct Request {
        handle: HANDLE,
        execution: bool,
    }

    impl Inhibitor for System {
        type Guard = Request;
        fn acquire(&self) -> Result<Request, String> {
            let mut reason: Vec<_> = "Urd Desktop: running local task\0".encode_utf16().collect();
            let context = REASON_CONTEXT {
                Version: POWER_REQUEST_CONTEXT_VERSION,
                Flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING,
                Reason: REASON_CONTEXT_0 {
                    SimpleReasonString: PWSTR(reason.as_mut_ptr()),
                },
            };
            // SIMPLE_STRING 对应的 UTF-16 字符串以 NUL 结尾，在创建请求期间有效。
            let handle = unsafe { PowerCreateRequest(&context) }.map_err(|e| e.to_string())?;
            // 刚创建的句柄由本线程独占，失败时直接关闭，成功时交给 Request。
            unsafe {
                if let Err(e) = PowerSetRequest(handle, PowerRequestSystemRequired) {
                    let _ = CloseHandle(handle);
                    return Err(e.to_string());
                }
                let execution = PowerSetRequest(handle, PowerRequestExecutionRequired).is_ok();
                Ok(Request { handle, execution })
            }
        }
    }

    impl Drop for Request {
        fn drop(&mut self) {
            // 仅清除这个句柄上成功设置的请求，最后关闭唯一的句柄。
            unsafe {
                if self.execution {
                    let _ = PowerClearRequest(self.handle, PowerRequestExecutionRequired);
                }
                let _ = PowerClearRequest(self.handle, PowerRequestSystemRequired);
                let _ = CloseHandle(self.handle);
            }
        }
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
impl Inhibitor for System {
    type Guard = ();
    fn acquire(&self) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct FakeInhibitor(mpsc::Sender<&'static str>, bool);
    struct Guard(mpsc::Sender<&'static str>);

    impl Inhibitor for FakeInhibitor {
        type Guard = Guard;
        fn acquire(&self) -> Result<Guard, String> {
            if self.1 {
                return Err("unavailable".into());
            }
            self.0.send("acquired").unwrap();
            Ok(Guard(self.0.clone()))
        }
    }

    impl Drop for Guard {
        fn drop(&mut self) {
            let _ = self.0.send("released");
        }
    }

    fn setup() -> (LeaseMachine<FakeInhibitor>, mpsc::Receiver<&'static str>) {
        let (tx, rx) = mpsc::channel();
        (LeaseMachine::new(FakeInhibitor(tx, false)), rx)
    }

    #[test]
    fn renew_extends_without_reacquiring() {
        let (mut m, events) = setup();
        let now = Instant::now();
        let first = m.renew(now, DEFAULT_TTL).unwrap();
        let next = m.renew(now + MIN_TTL, DEFAULT_TTL).unwrap();
        assert_eq!(next, first + MIN_TTL);
        assert!(!m.expire_if_due(first));
        assert!(m.expire_if_due(next));
        assert_eq!(
            events.try_iter().collect::<Vec<_>>(),
            ["acquired", "released"]
        );
    }

    #[test]
    fn release_is_immediate_and_idempotent() {
        let (mut m, events) = setup();
        let now = Instant::now();
        assert_eq!(
            m.renew(now, Duration::ZERO).unwrap(),
            now + Duration::from_secs(5)
        );
        assert!(m.release());
        assert!(!m.release());
        assert_eq!(
            m.renew(now, Duration::MAX).unwrap(),
            now + Duration::from_secs(300)
        );
        assert_eq!(
            events.try_iter().collect::<Vec<_>>(),
            ["acquired", "released", "acquired"]
        );
    }

    #[test]
    fn failure_does_not_leave_a_lease() {
        let (mut m, _events) = setup();
        m.inhibitor.1 = true;
        assert!(m.renew(Instant::now(), DEFAULT_TTL).is_err());
        assert!(m.deadline().is_none());
        m.inhibitor.1 = false;
        assert!(m.renew(Instant::now(), DEFAULT_TTL).is_ok());
    }

    #[test]
    fn worker_expires_without_another_command_and_releases_on_shutdown() {
        let (mut m, events) = setup();
        // 直接把截止时间改成现在：Instant 减 90 秒在刚开机不到 90 秒的机器上会 panic
        m.renew(Instant::now(), DEFAULT_TTL).unwrap();
        m.lease.as_mut().unwrap().0 = Instant::now();
        let (tx, rx) = mpsc::channel();
        let worker = std::thread::spawn(move || run(m, rx));
        assert_eq!(events.recv().unwrap(), "acquired");
        assert_eq!(events.recv().unwrap(), "released");
        tx.send(Command::Renew(DEFAULT_TTL)).unwrap();
        assert_eq!(events.recv().unwrap(), "acquired");
        tx.send(Command::Shutdown).unwrap();
        worker.join().unwrap();
        assert_eq!(events.try_recv().unwrap(), "released");
    }
}
