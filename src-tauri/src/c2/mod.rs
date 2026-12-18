//! Adapted from c2lycloud/c2-cloud-client 162274b apps/desktop/src-tauri/src/main.rs.
//! Apache-2.0, Copyright 2026 The C2 Cloud authors. See third-party/c2-cloud-client.
pub(crate) mod bridge_key;
pub(crate) mod commands;
mod identity;
pub(crate) mod mcp_prefs;
mod settings;

use c2ly_core::{
    consent::{Ask, Consent, Mode},
    supervisor::{run_device_loop, Control},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    path::PathBuf,
    sync::{atomic::Ordering, Arc, Mutex},
};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::{mpsc, oneshot, Mutex as AsyncMutex, Notify};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    url: String,
    pin: String,
    profile: Option<String>,
    root: String,
    alt: Option<String>,
    proxy: Option<String>,
    wait: u64,
    consent: String,
    deny_ask: bool,
    writes_in_folder: bool,
    net: bool,
    folders: Vec<String>,
    /// 激活码 / 加入码 / 席位卡：只随这次启动交给核心，停下就没了，不进设置、不进日志。
    #[serde(default)]
    invite: Option<String>,
}
struct Prepared {
    conn: Connection,
    identity: identity::Identity,
}
struct Running {
    generation: u64,
    ctl: Arc<Control>,
    wake: Arc<Notify>,
    completed: oneshot::Receiver<bool>,
}
#[derive(Default)]
struct Lifecycle {
    prepared: Option<Prepared>,
    running: Option<Running>,
}
#[derive(Clone, Serialize)]
struct Event {
    generation: u64,
    seq: u64,
    name: String,
    payload: Value,
}
#[derive(Default)]
struct Events {
    outbox: BTreeMap<String, Value>,
    generation: u64,
    seq: u64,
    latest: BTreeMap<String, Event>,
    pending: BTreeMap<u64, (Event, oneshot::Sender<bool>)>,
    questions_open: bool,
}
impl Events {
    fn event(&mut self, name: &str, payload: Value) -> Event {
        self.seq += 1;
        Event {
            generation: self.generation,
            seq: self.seq,
            name: name.into(),
            payload,
        }
    }
    fn queue_question(&mut self, generation: u64, ask: Ask) -> Option<Event> {
        if self.generation != generation || !self.questions_open {
            return None;
        }
        self.pending.retain(|_, (_, tx)| !tx.is_closed());
        let id = self.seq + 1;
        let event = self.event(
            "c2ly-consent",
            json!({"id": id, "tool": ask.tool, "summary": ask.summary}),
        );
        self.pending.insert(id, (event.clone(), ask.reply));
        Some(event)
    }

    fn answer(&mut self, id: u64, allow: bool) -> bool {
        self.pending
            .remove(&id)
            .is_some_and(|(_, tx)| tx.send(allow).is_ok())
    }

    fn snapshot(&mut self) -> Value {
        self.pending.retain(|_, (_, tx)| !tx.is_closed());
        json!({
            "generation": self.generation,
            "seq": self.seq,
            "version": c2ly_core::update::CURRENT_VERSION,
            "outbox": self.outbox.values().collect::<Vec<_>>(),
            "events": self.latest.values().chain(self.pending.values().map(|(e, _)| e)).collect::<Vec<_>>()
        })
    }

    // 未确认的发送按账号区分，换连接时仍要留给 WebView 恢复。
    fn reset(&mut self) {
        self.generation += 1;
        self.latest.clear();
        self.pending.clear();
        self.questions_open = true;
    }

    fn close_questions(&mut self) {
        self.questions_open = false;
        self.pending.clear();
    }
}
#[derive(Default)]
pub struct Core {
    embedded: std::sync::atomic::AtomicBool,
    keep_running: std::sync::atomic::AtomicBool,
    hidden_for_artifacts: std::sync::atomic::AtomicBool,
    prefs: Mutex<Option<Value>>,
    lifecycle: AsyncMutex<Lifecycle>,
    events: Mutex<Events>,
    consent: Mutex<Option<Arc<Consent>>>,
}
impl Core {
    async fn is_running(&self) -> bool {
        self.lifecycle.lock().await.running.is_some()
    }
}

#[tauri::command]
pub async fn core_prepare(
    app: AppHandle,
    state: State<'_, Core>,
    connection: Connection,
) -> Result<String, String> {
    let mut lifecycle = state.lifecycle.lock().await;
    if lifecycle.running.is_some() {
        return Err("请先断开内置核心".into());
    }
    lifecycle.prepared = None;
    let service = settings::proxy_service(&app.config().identifier);
    let mut connection = connection;
    connection.invite = connection.invite.filter(|s| !s.trim().is_empty());
    if Mode::parse(&connection.consent).is_none() || connection.consent.trim().is_empty() {
        return Err("请选择权限模式".into());
    }
    let prepared = tauri::async_runtime::spawn_blocking(move || {
        let profile = connection.profile.as_deref();
        let identity = match connection.invite {
            Some(_) => identity::Identity::read_or_create(profile)?,
            None => identity::Identity::read(profile)?,
        };
        if let Some(proxy) = &connection.proxy {
            connection.proxy = Some(settings::full_proxy(&service, proxy)?);
        }
        Ok::<_, String>(Prepared {
            conn: connection,
            identity,
        })
    })
    .await
    .map_err(|_| "设备身份预检中断")??;
    let id = prepared.identity.device_id.clone();
    lifecycle.prepared = Some(prepared);
    Ok(id)
}

fn install_asker(app: AppHandle, generation: u64, consent: &Consent) {
    let (tx, mut rx) = mpsc::unbounded_channel::<Ask>();
    consent.set_asker(tx);
    tauri::async_runtime::spawn(async move {
        while let Some(ask) = rx.recv().await {
            let state = app.state::<Core>();
            let mut events = state.events.lock().unwrap();
            if let Some(event) = events.queue_question(generation, ask) {
                let _ = app.emit("core-event", event);
            }
        }
    });
}

fn classify_report_line(line: String) -> (String, Value) {
    match line.split_once(':') {
        Some((
            kind @ ("status" | "usage" | "member" | "endpoint" | "policy" | "chat" | "activity"
            | "update"),
            data,
        )) => {
            if kind == "update" {
                match serde_json::from_str(data) {
                    Ok(value) => ("c2ly-update".into(), value),
                    Err(_) => ("c2ly-log".into(), Value::from(line)),
                }
            } else {
                (
                    format!("c2ly-{kind}"),
                    if kind == "status" {
                        Value::from(data)
                    } else {
                        serde_json::from_str(data).unwrap_or_else(|_| Value::from(data))
                    },
                )
            }
        }
        _ => ("c2ly-log".into(), Value::from(line)),
    }
}

fn report(app: &AppHandle, generation: u64, line: String) {
    let state = app.state::<Core>();
    let mut events = state.events.lock().unwrap();
    if events.generation != generation {
        return;
    }
    let (name, value) = classify_report_line(line);
    if name == "c2ly-chat" && value["kind"] == "accepted" {
        if let Some(id) = value["text"].as_str() {
            events.outbox.remove(id);
        }
    }
    let event = events.event(&name, value);
    if matches!(
        name.as_str(),
        "c2ly-status" | "c2ly-usage" | "c2ly-member" | "c2ly-endpoint" | "c2ly-policy"
    ) {
        events.latest.insert(name, event.clone());
    }
    let _ = app.emit("core-event", event);
}

#[tauri::command]
pub async fn start(app: AppHandle, state: State<'_, Core>) -> Result<(), String> {
    let mut life = state.lifecycle.lock().await;
    if life.running.is_some() {
        return Err("内置核心已运行".into());
    }
    if official_running().await {
        return Err("请先退出官方 C2 Cloud，再连接".into());
    }
    identity::check_backend()?;
    let prepared = life.prepared.as_ref().ok_or("请先预检设备身份并载入权限")?;
    let conn = &prepared.conn;
    let root = if conn.root.trim().is_empty() {
        app.path()
            .home_dir()
            .map_err(|_| "找不到主目录")?
            .join("C2 Cloud")
    } else {
        PathBuf::from(conn.root.trim())
    };
    std::fs::create_dir_all(&root).map_err(|_| "不能创建工作目录")?;
    let root = c2ly_core::plain_path(root.canonicalize().map_err(|_| "不能打开工作目录")?);
    let consent = Consent::new(Mode::parse(&conn.consent).ok_or("权限模式无效")?);
    consent.set_deny(conn.deny_ask);
    c2ly_core::sandbox::set_local_network(conn.net);
    c2ly_core::device::set_writes_in_folder(conn.writes_in_folder);
    c2ly_core::folders::set(&conn.folders);
    let generation = {
        let mut e = state.events.lock().unwrap();
        e.reset();
        e.generation
    };
    // 上一条连接之后才到的 port_forward（前端异步还没回来时连接就停了）不能带进新连接。
    commands::ports::port_stop_all();
    install_asker(app.clone(), generation, &consent);
    *state.consent.lock().unwrap() = Some(consent.clone());
    let Prepared { identity, conn } = life.prepared.take().unwrap();
    identity.install();
    c2ly_core::identity::set_profile(conn.profile.as_deref().unwrap_or(""));
    c2ly_core::tls::set_pin(Some(conn.pin));
    c2ly_core::set_proxy(conn.proxy);
    c2ly_core::set_alt(conn.alt.filter(|s| !s.is_empty()));
    c2ly_core::set_connect_timeout(conn.wait);
    let ctl = Control::new();
    let wake = Arc::new(Notify::new());
    let signal = ctl.clone();
    let changed = wake.clone();
    let watched = app.clone();
    let task = tauri::async_runtime::spawn(async move {
        let log = |line| report(&app, generation, line);
        if let Some(invite) = conn.invite {
            run_registration(&conn.url, invite, root, signal, changed, consent, &log).await;
        } else {
            run_device_loop(&conn.url, None, root, signal, consent, &log).await;
        }
    });
    let (finished, completed) = oneshot::channel();
    life.running = Some(Running {
        generation,
        ctl,
        wake,
        completed,
    });
    let observer = watched.clone();
    tauri::async_runtime::spawn(async move {
        let state = observer.state::<Core>();
        watch_connection(&state, generation, task, finished, |event| {
            let _ = observer.emit("core-event", event);
        })
        .await;
    });
    tauri::async_runtime::spawn(yield_to_official(watched, generation));
    Ok(())
}

// 登记和普通连接都使用官方 supervisor，由它生成带接管标志的首个握手。
// 登记上线后退出带码的 supervisor，后续只用设备身份。
async fn run_registration(
    url: &str,
    invite: String,
    root: PathBuf,
    ctl: Arc<Control>,
    changed: Arc<Notify>,
    consent: Arc<Consent>,
    log: &(dyn Fn(String) + Send + Sync),
) {
    {
        let registering = Control::new();
        let first_log = |line: String| {
            if line == "status:online" {
                registering.stop();
            }
            // 这里退出的是登记任务，最终连接仍由外层 ctl 控制。
            if line != "status:stopped" {
                log(line);
            }
        };
        let first = run_device_loop(
            url,
            Some(invite),
            root.clone(),
            registering.clone(),
            consent.clone(),
            &first_log,
        );
        tokio::pin!(first);
        loop {
            if ctl.is_stopped() {
                log("status:stopped".into());
                return;
            }
            if ctl.is_paused() {
                registering.pause();
            } else {
                registering.resume();
            }
            tokio::select! {
                _ = changed.notified() => {},
                _ = &mut first => break,
            }
        }
    }
    // The registration supervisor has exited, dropping its invite before this
    // identity-only supervisor starts reconnecting.
    if !ctl.is_stopped() {
        run_device_loop(url, None, root, ctl.clone(), consent, log).await;
    }
}

async fn official_running() -> bool {
    tauri::async_runtime::spawn_blocking(|| crate::kernel::running(&crate::kernel::kernel_id()))
        .await
        .unwrap_or(false)
}

/// 两边用同一个设备身份，同时连会互相顶。连着的时候官方被打开了（手动点开、开机自启），
/// 这边让开，由页面问要不要再接管。
async fn yield_to_official(app: AppHandle, generation: u64) {
    let state = app.state::<Core>();
    loop {
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        if state.events.lock().unwrap().generation != generation
            || state.lifecycle.lock().await.running.is_none()
        {
            return;
        }
        if official_running().await {
            break;
        }
    }
    let mut life = state.lifecycle.lock().await;
    if state.events.lock().unwrap().generation != generation || life.running.is_none() {
        return;
    }
    let _ = halt(&state, &mut life).await;
    let mut events = state.events.lock().unwrap();
    let event = events.event("c2ly-official", Value::Null);
    events.latest.insert(event.name.clone(), event.clone());
    let _ = app.emit("core-event", event);
}

#[tauri::command]
pub async fn stop(state: State<'_, Core>) -> Result<(), String> {
    let mut life = state.lifecycle.lock().await;
    halt(&state, &mut life).await
}

async fn halt(state: &Core, life: &mut Lifecycle) -> Result<(), String> {
    life.prepared = None;
    if let Some(run) = life.running.take() {
        run.ctl.stop();
        run.wake.notify_one();
        let failed = run.completed.await.unwrap_or(true);
        clear_connection(state);
        state.events.lock().unwrap().close_questions();
        if failed {
            return Err("连接任务异常退出".into());
        }
    }
    Ok(())
}

/// 连接结束（halt 或异常退出）时调用。端口转发的监听也在这里停：留着的话，下次连上另一个账号时
/// 浏览器的请求会被送进那个账号的容器，让给官方 App 时也会占着同号端口。
fn clear_connection(state: &Core) {
    commands::ports::port_stop_all();
    *state.consent.lock().unwrap() = None;
    keyring::set_default_credential_builder(keyring::default::default_credential_builder());
    c2ly_core::set_proxy(None);
}

async fn watch_connection(
    state: &Core,
    generation: u64,
    task: tauri::async_runtime::JoinHandle<()>,
    finished: oneshot::Sender<bool>,
    emit: impl FnOnce(Event),
) {
    let failed = task.await.is_err();
    // halt 拿着生命周期锁等连接退出，得先让它收到结果。
    let _ = finished.send(failed);
    let mut life = state.lifecycle.lock().await;
    if !life
        .running
        .as_ref()
        .is_some_and(|run| run.generation == generation)
    {
        return;
    }
    life.running = None;
    clear_connection(state);
    let mut events = state.events.lock().unwrap();
    events.close_questions();
    let event = events.event("c2ly-status", json!("stopped|连接任务异常退出"));
    events.latest.insert(event.name.clone(), event.clone());
    emit(event);
}

#[tauri::command]
pub async fn is_running(state: State<'_, Core>) -> Result<bool, ()> {
    Ok(state.is_running().await)
}
#[tauri::command]
pub async fn network_back(state: State<'_, Core>) -> Result<(), ()> {
    if let Some(run) = &state.lifecycle.lock().await.running {
        run.ctl.nudge();
        run.wake.notify_one();
    }
    Ok(())
}
#[tauri::command]
pub fn core_snapshot(state: State<Core>) -> Value {
    state
        .embedded
        .store(true, std::sync::atomic::Ordering::Relaxed);
    state.events.lock().unwrap().snapshot()
}
#[tauri::command]
pub fn consent_reply(state: State<Core>, id: u64, allow: bool, minutes: Option<u64>) -> bool {
    reply_consent(&state, id, allow, minutes)
}
/// 答一条确认。鼠标键盘的问题点了「10 分钟内都允许」（minutes 1～60）：送达了才算，
/// 这段时间里鼠标键盘不再问（官方 consent_reply 的 minutes）。
fn reply_consent(core: &Core, id: u64, allow: bool, minutes: Option<u64>) -> bool {
    let mut events = core.events.lock().unwrap();
    let desktop = events.pending.get(&id).is_some_and(|(e, _)| {
        e.payload["tool"]
            .as_str()
            .is_some_and(c2ly_core::desktop::acts)
    });
    let delivered = events.answer(id, allow);
    // 开关关着时不记：关开关就是收回，晚到的「10 分钟内都允许」不能让它又生效
    let desktop = desktop && c2ly_core::desktop::enabled();
    if let (true, true, Some(m)) = (
        delivered && allow,
        desktop,
        minutes.filter(|m| (1..=60).contains(m)),
    ) {
        if let Some(c) = core.consent.lock().unwrap().as_ref() {
            c.trust_desktop(std::time::Duration::from_secs(m * 60));
        }
    }
    delivered
}
/// 主人的开关：Claude 能不能用鼠标和键盘（每步仍要问）。关掉同时收回「10 分钟内都允许」。
fn desktop_switch(core: &Core, on: bool) {
    c2ly_core::desktop::set_enabled(on);
    if !on {
        if let Some(c) = core.consent.lock().unwrap().as_ref() {
            c.trust_desktop(std::time::Duration::ZERO);
        }
    }
}
#[tauri::command]
pub fn set_desktop(state: State<Core>, on: bool) {
    desktop_switch(&state, on);
}
/// Claude 用鼠标键盘做完一步：窗口顶上显示「Claude 正在操控这台电脑」。不是状态，不进 latest。
pub fn desktop_step(app: &AppHandle, tool: &str, what: &str) {
    let state = app.state::<Core>();
    let event = state
        .events
        .lock()
        .unwrap()
        .event("c2ly-desktop", json!({"tool": tool, "what": what}));
    let _ = app.emit("core-event", event);
}
#[tauri::command]
pub fn control(msg: Value) -> Result<(), String> {
    let msg =
        serde_json::from_value::<c2ly_protocol::ClientMsg>(msg).map_err(|_| "请求格式错误")?;
    c2ly_core::chat::send(msg).map_err(|_| "尚未连接".into())
}
#[tauri::command]
pub async fn set_consent(state: State<'_, Core>, mode: String) -> Result<(), String> {
    let mode = Mode::parse(&mode).ok_or("权限模式无效")?;
    let mut life = state.lifecycle.lock().await;
    if let Some(p) = &mut life.prepared {
        p.conn.consent = mode.as_str().into();
    }
    if let Some(c) = state.consent.lock().unwrap().as_ref() {
        c.set_mode(mode);
    }
    Ok(())
}
#[tauri::command]
pub async fn set_consent_deny(state: State<'_, Core>, on: bool) -> Result<(), ()> {
    let mut life = state.lifecycle.lock().await;
    if let Some(p) = &mut life.prepared {
        p.conn.deny_ask = on;
    }
    if let Some(c) = state.consent.lock().unwrap().as_ref() {
        c.set_deny(on);
    }
    Ok(())
}
#[tauri::command]
pub async fn set_writes_in_folder(state: State<'_, Core>, on: bool) -> Result<(), ()> {
    let mut life = state.lifecycle.lock().await;
    if let Some(p) = &mut life.prepared {
        p.conn.writes_in_folder = on;
    }
    c2ly_core::device::set_writes_in_folder(on);
    Ok(())
}
#[tauri::command]
pub async fn set_network(state: State<'_, Core>, allowed: bool) -> Result<(), ()> {
    let mut life = state.lifecycle.lock().await;
    if let Some(p) = &mut life.prepared {
        p.conn.net = allowed;
    }
    c2ly_core::sandbox::set_local_network(allowed);
    Ok(())
}
#[tauri::command]
pub async fn set_folders(state: State<'_, Core>, folders: Vec<String>) -> Result<(), ()> {
    let mut life = state.lifecycle.lock().await;
    if let Some(p) = &mut life.prepared {
        p.conn.folders.clone_from(&folders);
    }
    c2ly_core::folders::set(&folders);
    Ok(())
}

#[cfg(test)]
mod tests;

#[tauri::command]
pub fn set_keep_running(state: State<Core>, on: bool) {
    state
        .keep_running
        .store(on, std::sync::atomic::Ordering::Relaxed);
}
#[derive(Debug, PartialEq, Eq)]
enum MainClose {
    Close,
    KeepRunning,
    HideForArtifacts,
}

fn main_close(keep: bool, artifacts: bool) -> MainClose {
    if keep {
        MainClose::KeepRunning
    } else if artifacts {
        MainClose::HideForArtifacts
    } else {
        MainClose::Close
    }
}

pub fn set_artifact_only(app: &AppHandle, on: bool) {
    app.state::<Core>()
        .hidden_for_artifacts
        .store(on, Ordering::Release);
}

// 页面异步回复 Close 时也要重新判断，期间可能刚开了成品。
pub fn hide_instead_of_close(app: &AppHandle) -> tauri::Result<bool> {
    let keep = app.state::<Core>().keep_running.load(Ordering::Relaxed);
    let artifacts = crate::artifact_win::opening()
        || app
            .webview_windows()
            .keys()
            .any(|k| k.starts_with("artifact-"));
    let action = main_close(keep, artifacts);
    if action == MainClose::Close {
        return Ok(false);
    }
    if let Some(main) = app.get_webview_window("main") {
        main.hide()?;
        set_artifact_only(app, action == MainClose::HideForArtifacts);
        if !keep {
            close_popouts(app);
        }
    }
    Ok(true)
}

fn should_exit(label: &str, for_artifacts: bool, keep: bool, other: bool) -> bool {
    label.starts_with("artifact-") && for_artifacts && !keep && !other
}

pub fn artifact_closed(app: &AppHandle, closing: &str) {
    let state = app.state::<Core>();
    let other = crate::artifact_win::opening()
        || app.webview_windows().iter().any(|(label, w)| {
            label != closing
                && label.starts_with("artifact-")
                && (w.is_visible().unwrap_or(true) || w.is_minimized().unwrap_or(false))
        });
    if should_exit(
        closing,
        state.hidden_for_artifacts.load(Ordering::Acquire),
        state.keep_running.load(Ordering::Relaxed),
        other,
    ) {
        set_artifact_only(app, false);
        app.exit(0);
    }
}

pub fn window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    match event {
        tauri::WindowEvent::Destroyed if window.label().starts_with("artifact-") => {
            artifact_closed(window.app_handle(), window.label());
        }
        tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
            commands::transfer::offer(paths)
        }
        tauri::WindowEvent::CloseRequested { api, .. } if window.label() == "main" => {
            let app = window.app_handle();
            if hide_instead_of_close(app).unwrap_or(true) || crate::exit_guard::request_close(app) {
                api.prevent_close();
            } else {
                close_popouts(app);
            }
        }
        _ => {}
    }
}

pub(crate) fn close_popouts(app: &AppHandle) {
    if app
        .state::<Core>()
        .embedded
        .load(std::sync::atomic::Ordering::Relaxed)
    {
        for (label, child) in app.webview_windows() {
            if label.starts_with("pop-") {
                let _ = child.close();
            }
        }
    }
}
#[tauri::command]
pub fn core_prefs(
    app: AppHandle,
    state: State<Core>,
    patch: Option<serde_json::Map<String, Value>>,
) -> Result<Value, String> {
    let path = settings::path(&app.config().identifier);
    let mut prefs = state.prefs.lock().unwrap();
    if prefs.is_none() {
        *prefs = Some(settings::load(&path)?);
    }
    let now = prefs.as_mut().unwrap();
    if let Some(patch) = patch {
        let mut next = now.clone();
        let map = next.as_object_mut().unwrap();
        map.extend(patch);
        map.retain(|_, v| !v.is_null());
        settings::clean(map);
        if next != *now {
            settings::store(&path, &next)?;
            *now = next;
        }
    }
    Ok(now.clone())
}
/// 存代理：密码进系统钥匙串，返回写进设置的地址（不带密码）。
#[tauri::command]
pub async fn core_proxy(app: AppHandle, proxy: String) -> Result<String, String> {
    let service = settings::proxy_service(&app.config().identifier);
    tauri::async_runtime::spawn_blocking(move || settings::save_proxy(&service, &proxy))
        .await
        .map_err(|_| "代理没能存下来")?
}
/// 不同意隐私条款时退出；留在后台时也靠它真正退出。
#[tauri::command]
pub fn quit_app(app: AppHandle) {
    crate::exit_guard::quit(&app);
}
#[tauri::command]
pub async fn probe_link(state: State<'_, Core>) -> Result<(), ()> {
    if let Some(run) = &state.lifecycle.lock().await.running {
        run.ctl.probe();
        run.wake.notify_one();
    }
    Ok(())
}
#[tauri::command]
pub async fn pause(state: State<'_, Core>) -> Result<(), ()> {
    if let Some(run) = &state.lifecycle.lock().await.running {
        run.ctl.pause();
        run.wake.notify_one();
    }
    Ok(())
}
#[tauri::command]
pub async fn resume(state: State<'_, Core>) -> Result<(), ()> {
    if let Some(run) = &state.lifecycle.lock().await.running {
        run.ctl.resume();
        run.wake.notify_one();
    }
    Ok(())
}

/// Rust owns the pending send until its protocol acknowledgement, including when
/// the WebView is between reload and listen(). Nothing is written to storage.
/// With `hold` a message written while reconnecting is kept too (answers false);
/// the window sends it on the next online.
#[tauri::command]
pub fn core_send_tracked(
    state: State<Core>,
    entry: Value,
    hold: Option<bool>,
) -> Result<bool, String> {
    send_tracked(
        &mut state.events.lock().unwrap(),
        entry,
        hold.unwrap_or(false),
    )
}

fn send_tracked(events: &mut Events, mut entry: Value, hold: bool) -> Result<bool, String> {
    let msg: c2ly_protocol::ClientMsg =
        serde_json::from_value(entry["msg"].clone()).map_err(|_| "消息格式错误")?;
    let c2ly_protocol::ClientMsg::ChatSend { id: Some(id), .. } = &msg else {
        return Err("消息缺少确认 ID".into());
    };
    let id = id.clone();
    let sent = c2ly_core::chat::send(msg).is_ok();
    if !sent && !hold {
        return Err("尚未连接".into());
    }
    if !events
        .outbox
        .get(&id)
        .is_some_and(|entry| entry["sent"] == true)
    {
        entry["sent"] = json!(sent);
        events.outbox.insert(id, entry);
    }
    Ok(sent)
}
#[tauri::command]
pub fn core_forget_send(state: State<Core>, id: String) {
    state.events.lock().unwrap().outbox.remove(&id);
}

#[tauri::command]
pub fn core_update_send_skips(state: State<Core>, skips: BTreeMap<String, u64>) {
    let mut events = state.events.lock().unwrap();
    for (id, skip) in skips {
        if let Some(entry) = events
            .outbox
            .get_mut(&id)
            .filter(|entry| entry["sent"] == true)
        {
            // Updates can arrive out of order, but a sent entry keeps its cursor.
            entry["skip"] = json!(skip.max(entry["skip"].as_u64().unwrap_or_default()));
        }
    }
}
