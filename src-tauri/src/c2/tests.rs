//! Loopback integration of the pinned supervisor, protocol, OS-independent identity
//! adapter, and first-task consent. No external service or real keychain is used.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use c2ly_protocol::{
    crypto::{verify_b64, DeviceKey},
    transport::{mux, recv_json},
    ClientMsg, RpcRequest, RpcResponse, ServerMsg, PLANE_CONTROL, PLANE_DEVICE, PROTOCOL_VERSION,
};
use sha2::{Digest, Sha256};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::{timeout, Duration},
};
use tokio_rustls::{
    rustls::{
        pki_types::{PrivateKeyDer, PrivatePkcs8KeyDer},
        ServerConfig,
    },
    TlsAcceptor,
};
use zeroize::Zeroizing;

#[test]
fn only_last_artifact_can_end_an_artifact_only_session() {
    assert!(should_exit("artifact-a", true, false, false));
    assert!(!should_exit("artifact-a", true, true, false), "保持运行");
    assert!(!should_exit("artifact-a", true, false, true), "另有成品");
    assert!(!should_exit("pop-1", false, false, false), "在后台继续");
    assert!(!should_exit("pop-1", true, false, false), "收回面板");
    assert!(
        !should_exit("artifact-a", false, false, false),
        "Cmd+H 或已唤回主窗"
    );
}

#[test]
fn recheck_main_close_after_page_reply() {
    assert_eq!(main_close(false, false), MainClose::Close);
    assert_eq!(main_close(false, true), MainClose::HideForArtifacts);
    assert_eq!(main_close(true, true), MainClose::KeepRunning);
}

#[tokio::test]
async fn unexpected_exit_clears_running_and_reports_failure() {
    let core = Core::default();
    let (reply, answer) = oneshot::channel();
    let generation = {
        let mut events = core.events.lock().unwrap();
        events.reset();
        let generation = events.generation;
        events
            .queue_question(
                generation,
                Ask {
                    tool: "fixture".into(),
                    summary: "".into(),
                    reply,
                },
            )
            .unwrap();
        generation
    };
    for panics in [true, false] {
        let (exit, task, finished, run) = controlled_connection(generation, panics);
        core.lifecycle.lock().await.running = Some(run);
        assert!(core.is_running().await);
        // 异常退出不经过 halt()；留着的监听会在下次连上（可能是另一个账号）时把请求送进那个容器。
        let local = commands::ports::port_forward(3000, Some(0)).await.unwrap();
        exit.send(()).unwrap();
        let mut emitted = None;
        watch_connection(&core, generation, task, finished, |event| {
            emitted = Some(event)
        })
        .await;
        assert!(
            !core.is_running().await,
            "finished connection still reports running"
        );
        assert_eq!(
            commands::ports::port_list(),
            json!([]),
            "unexpected exit left a port forwarding listener"
        );
        drop(wait_for_port_release(local).await);
        let emitted = emitted.unwrap();
        assert_eq!(emitted.generation, generation);
        assert_eq!(emitted.name, "c2ly-status");
        assert_eq!(emitted.payload, "stopped|连接任务异常退出");
        assert_eq!(
            core.events.lock().unwrap().snapshot()["events"][0]["payload"],
            emitted.payload
        );
    }
    assert!(
        answer.await.is_err(),
        "unanswered permission must not survive the task"
    );
}

fn controlled_connection(
    generation: u64,
    panics: bool,
) -> (
    oneshot::Sender<()>,
    tauri::async_runtime::JoinHandle<()>,
    oneshot::Sender<bool>,
    Running,
) {
    let (exit, wait) = oneshot::channel();
    let task = tauri::async_runtime::JoinHandle::Tokio(tokio::spawn(async move {
        wait.await.unwrap();
        assert!(!panics, "controlled connection failure");
    }));
    let (finished, completed) = oneshot::channel();
    (
        exit,
        task,
        finished,
        Running {
            generation,
            ctl: Control::new(),
            wake: Arc::new(Notify::new()),
            completed,
        },
    )
}

#[tokio::test]
async fn stopped_connection_observer_ignores_a_new_generation() {
    let core = Core::default();
    core.events.lock().unwrap().reset();
    let (exit, task, finished, old) = controlled_connection(1, false);
    let (exit_new, task_new, finished_new, new) = controlled_connection(2, false);
    let mut life = core.lifecycle.lock().await;
    life.running = Some(old);
    exit.send(()).unwrap();
    let state = &core;
    tokio::join!(
        watch_connection(&core, 1, task, finished, |_| panic!(
            "stopped connection reported failure"
        )),
        async move {
            halt(state, &mut life).await.unwrap();
            state.events.lock().unwrap().reset();
            life.running = Some(new);
            drop(life);
        }
    );
    assert!(core.is_running().await);
    assert!(core.events.lock().unwrap().latest.is_empty());
    exit_new.send(()).unwrap();
    let mut life = core.lifecycle.lock().await;
    tokio::join!(
        watch_connection(&core, 2, task_new, finished_new, |_| panic!(
            "stopped connection reported failure"
        )),
        async move {
            halt(state, &mut life).await.unwrap();
            drop(life);
        }
    );
}

#[test]
fn non_json_update_notice_is_routed_as_log() {
    let (name, value) = classify_report_line("update: notice ignored: fixture".into());
    assert_eq!(name, "c2ly-log");
    assert_eq!(value, Value::from("update: notice ignored: fixture"));
}

#[test]
fn json_update_notice_keeps_update_event_route() {
    let (name, value) = classify_report_line("update: {\"version\":\"1.2\"}".into());
    assert_eq!(name, "c2ly-update");
    assert_eq!(value["version"], "1.2");
}

#[test]
fn core_snapshot_keeps_pending_sends_when_the_connection_changes() {
    let mut events = Events::default();
    let held = json!({"msg": {"id": "first"}, "account": "c1", "sent": false});
    let sent = json!({"msg": {"id": "second"}, "account": "c2", "sent": true});
    events.outbox.insert("first".into(), held.clone());
    events.outbox.insert("second".into(), sent.clone());

    events.reset();

    assert_eq!(events.snapshot()["outbox"], json!([held, sent]));
}

#[tokio::test]
async fn pinned_login_consent_messages_and_reconnect() {
    if run_in_child("pinned_login_consent_messages_and_reconnect") {
        return;
    }
    timeout(Duration::from_secs(20), loopback())
        .await
        .expect("loopback scenario timed out");
}

fn run_in_child(name: &str) -> bool {
    // These settings are process-wide in the upstream core. Run the entire scenario
    // in its own test process (including proxy env overrides), even under cargo test.
    const CHILD: &str = "C2DESK_LOOPBACK_TEST_CHILD";
    if std::env::var_os(CHILD).is_some() {
        return false;
    }
    {
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", &format!("c2::tests::{name}"), "--nocapture"])
            .env(CHILD, "1")
            .env_remove("C2LY_KEY_FILE")
            .env("NO_PROXY", "")
            .env("no_proxy", "")
            .env_remove("HTTPS_PROXY")
            .env_remove("https_proxy")
            .env_remove("ALL_PROXY")
            .env_remove("all_proxy")
            .status()
            .unwrap();
        assert!(status.success(), "{name} failed in its child process");
    }
    true
}

async fn loopback() {
    let root = tempfile::tempdir().unwrap();
    let seed = [28; 32];
    let expected = DeviceKey::from_seed(&seed).device_id();
    identity::Identity::decode("device-key".into(), Zeroizing::new(STANDARD.encode(seed)))
        .unwrap()
        .install();
    let cert = rcgen::generate_simple_self_signed(vec!["localhost".into()]).unwrap();
    let pin = format!("{:x}", Sha256::digest(cert.cert.der()));
    let config = ServerConfig::builder()
        .with_no_client_auth()
        .with_single_cert(
            vec![cert.cert.der().clone()],
            PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(cert.key_pair.serialize_der())),
        )
        .unwrap();
    let acceptor = TlsAcceptor::from(Arc::new(config));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("wss://{}", listener.local_addr().unwrap());
    let accept = || async {
        let (tcp, _) = listener.accept().await.unwrap();
        acceptor.accept(tcp).await
    };
    let consent = Consent::new(Mode::AskAll);
    let (asker, mut questions) = mpsc::unbounded_channel();
    consent.set_asker(asker);
    let (error, tls) = {
        c2ly_core::tls::set_pin(Some("00".repeat(32)));
        tokio::join!(
            c2ly_core::run_m2_logged(&url, None, root.path().into(), consent.clone(), &|_| {}),
            accept()
        )
    };
    assert!(error.unwrap_err().to_string().contains("fingerprint"));
    assert!(tls.is_err());
    let proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
    c2ly_core::set_proxy(Some(format!("http://{}", proxy.local_addr().unwrap())));
    let (failure, ()) = tokio::join!(
        c2ly_core::run_m2_logged(&url, None, root.path().into(), consent.clone(), &|_| {}),
        async {
            let (mut tcp, _) = proxy.accept().await.unwrap();
            // Drain the request before closing so Windows delivers the 407 instead of a reset.
            let mut headers = Vec::new();
            while !headers.ends_with(b"\r\n\r\n") {
                assert!(headers.len() < 8192);
                headers.push(tcp.read_u8().await.unwrap());
            }
            assert!(headers.starts_with(b"CONNECT "));
            tcp.write_all(b"HTTP/1.1 407 Proxy Authentication Required\r\n\r\n")
                .await
                .unwrap();
        }
    );
    let rejection = failure.unwrap_err().to_string();
    assert!(
        rejection.contains("407 Proxy Authentication Required"),
        "{rejection}"
    );
    c2ly_core::set_proxy(None);
    c2ly_core::tls::set_pin(Some(pin.clone()));
    let mut outbox = Events::default();
    let pending = json!({"msg": {"t": "chat_send", "id": "tracked", "text": "pending"}});
    assert_eq!(send_tracked(&mut outbox, pending.clone(), true), Ok(false));
    assert_eq!(outbox.snapshot()["outbox"][0]["sent"], false);
    let ctl = Control::new();
    let run_ctl = ctl.clone();
    let dir = root.path().to_owned();
    let (chats, mut chat_rx) = mpsc::unbounded_channel();
    let run = tokio::spawn(async move {
        run_registration(
            &url,
            "fixture-invite".into(),
            dir,
            run_ctl,
            Arc::new(Notify::new()),
            consent,
            &|line| {
                if line == "status:online" {
                    c2ly_core::chat::send(ClientMsg::ChatList).unwrap();
                }
                if let Some(payload) = line.strip_prefix("chat:") {
                    chats
                        .send(serde_json::from_str::<Value>(payload).unwrap())
                        .unwrap();
                }
            },
        )
        .await;
    });
    for first in [true, false] {
        let tls = accept().await.unwrap();
        // 第一轮是旧服务器：不理 early=1 和 x-c2ly-login，收到 Hello 才出题。
        // 第二轮是新服务器（0.1.51 起）：升级请求里的快速登录对得上就直接回 Welcome。
        let mut path = String::new();
        let mut quick = None;
        let ws = tokio_tungstenite::accept_hdr_async(
            tls,
            |req: &tokio_tungstenite::tungstenite::handshake::server::Request, res| {
                path = req.uri().to_string();
                quick = req
                    .headers()
                    .get(c2ly_protocol::QUICK_LOGIN_HEADER)
                    .and_then(|h| h.to_str().ok())
                    .map(str::to_owned);
                Ok(res)
            },
        )
        .await
        .unwrap();
        assert!(path.contains("early=1"), "连接地址没带 early=1：{path}");
        let quick =
            c2ly_protocol::QuickLogin::from_header(&quick.expect("升级请求里没有 x-c2ly-login"))
                .expect("x-c2ly-login 解不开");
        let (tx, mut control, mut device) = mux(ws);
        let ClientMsg::Hello {
            device_id,
            public_key,
            invite,
            takeover,
            ..
        } = recv_json(&mut control).await.unwrap()
        else {
            panic!("expected hello")
        };
        assert_eq!(device_id, expected);
        assert_eq!(
            invite.as_deref(),
            if first { Some("fixture-invite") } else { None }
        );
        assert!(takeover);
        // 请求头里的 Hello 就是随后那一帧，签名绑定本机钉住的证书（login v3）
        let ClientMsg::Hello {
            device_id: quick_id,
            ..
        } = &quick.hello
        else {
            panic!("x-c2ly-login 里不是 hello")
        };
        assert_eq!(quick_id, &device_id);
        assert!(verify_b64(
            &public_key,
            &c2ly_protocol::quick_login_message(&quick.nonce, quick.at, &device_id, &pin),
            &quick.signature
        ));
        if first {
            tx.send_json(
                PLANE_CONTROL,
                &ServerMsg::Challenge {
                    nonce: "fixture".into(),
                    cert: None,
                    proof: None,
                },
            )
            .await
            .unwrap();
            let ClientMsg::Proof { signature } = recv_json(&mut control).await.unwrap() else {
                panic!("expected signed proof")
            };
            assert!(verify_b64(
                &public_key,
                &c2ly_protocol::login_message("fixture", &device_id, &pin),
                &signature
            ));
        }
        tx.send_json(
            PLANE_CONTROL,
            &ServerMsg::Welcome {
                proto: PROTOCOL_VERSION,
                server: "test".into(),
                session_id: "s".into(),
                member: None,
                zip: false,
                cert: None,
                proof: None,
            },
        )
        .await
        .unwrap();
        assert!(matches!(
            recv_json::<ClientMsg>(&mut control).await.unwrap(),
            ClientMsg::ChatList
        ));
        if first {
            assert_eq!(send_tracked(&mut outbox, pending.clone(), true), Ok(true));
            assert_eq!(outbox.snapshot()["outbox"][0]["sent"], true);
            let ClientMsg::ChatSend { id, text, .. } = recv_json(&mut control).await.unwrap()
            else {
                panic!("expected tracked send");
            };
            assert_eq!(id.as_deref(), Some("tracked"));
            assert_eq!(text, "pending");
        }
        tx.send_json(PLANE_CONTROL, &ServerMsg::ChatSessions { sessions: vec![] })
            .await
            .unwrap();
        assert_eq!(chat_rx.recv().await.unwrap()["t"], "sessions");
        // 其他助手的状态（agents_get 的回复和登录结束时的推送）要转到窗口：0.1.53 的核心把它丢了
        tx.send_json(
            PLANE_CONTROL,
            &ServerMsg::Agents {
                state: json!({"on": true, "agents": [{"id": "codex", "signed_in": false}]}),
            },
        )
        .await
        .unwrap();
        let agents = chat_rx.recv().await.unwrap();
        assert_eq!(
            (
                agents["t"].as_str(),
                agents["state"]["agents"][0]["id"].as_str()
            ),
            (Some("agents"), Some("codex"))
        );
        if first {
            tx.send_json(PLANE_DEVICE,&RpcRequest{id:1,method:"tools/call".into(),params:json!({"name":"fs_write","arguments":{"path":"first.txt","text":"test"}})}).await.unwrap();
            let question = questions.recv().await.unwrap();
            assert_eq!(question.tool, "fs_write");
            let mut events = Events::default();
            events.reset();
            let event = events.queue_question(events.generation, question).unwrap();
            let snapshot = events.snapshot();
            let restored = &snapshot["events"][0];
            assert_eq!(restored["name"], "c2ly-consent");
            let id = restored["payload"]["id"].as_u64().unwrap();
            assert_eq!(id, event.seq);
            assert!(!root.path().join("first.txt").exists());
            assert!(events.answer(id, false));
            assert!(!events.answer(id, true)); // A late second click cannot change the decision.
            assert_eq!(events.snapshot()["events"], json!([]));
            let answer: RpcResponse = recv_json(&mut device).await.unwrap();
            assert!(answer.error.is_some());
            assert!(!root.path().join("first.txt").exists());
        } else {
            ctl.stop();
        }
    }
    run.await.unwrap();
}

/// 鼠标键盘每步都问；「10 分钟内都允许」只对送达的、鼠标键盘的那条问题生效，关开关就收回。
#[test]
fn allowing_the_mouse_and_keyboard_for_a_while() {
    let core = Core::default();
    let consent = Consent::new(Mode::Skip);
    *core.consent.lock().unwrap() = Some(consent.clone());
    core.events.lock().unwrap().reset();
    let ask = |tool: &str| {
        let (reply, answered) = oneshot::channel();
        let mut events = core.events.lock().unwrap();
        let generation = events.generation;
        let id = events
            .queue_question(
                generation,
                Ask {
                    tool: tool.into(),
                    summary: "click at 1, 2".into(),
                    reply,
                },
            )
            .unwrap()
            .seq;
        (id, answered)
    };
    assert!(consent.needs("desktop_click"));
    desktop_switch(&core, true); // 开关开着才会问到鼠标键盘

    // 不生效：拒绝、超出 1～60 分钟、不是鼠标键盘的问题、已经答过或不存在的问题
    let (id, _a) = ask("desktop_click");
    assert!(reply_consent(&core, id, false, Some(10)));
    let (id, _b) = ask("desktop_click");
    assert!(reply_consent(&core, id, true, Some(61)));
    let (id, _c) = ask("exec");
    assert!(reply_consent(&core, id, true, Some(10)));
    assert!(!reply_consent(&core, id, true, Some(10)));
    let (id, answered) = ask("desktop_type");
    drop(answered); // 等着的那一步已经超时走了
    assert!(!reply_consent(&core, id, true, Some(10)));
    assert!(consent.needs("desktop_click"));

    let (id, mut answered) = ask("desktop_click");
    assert!(reply_consent(&core, id, true, Some(10)));
    assert_eq!(answered.try_recv(), Ok(true));
    assert!(!consent.needs("desktop_click"));

    desktop_switch(&core, true);
    assert!(c2ly_core::desktop::enabled());
    assert!(!consent.needs("desktop_click"));
    desktop_switch(&core, false);
    assert!(!c2ly_core::desktop::enabled());
    assert!(consent.needs("desktop_click"));

    // 开关关着时才答的那条（开着时问的）：这一步照答，但不记「10 分钟内都允许」，再打开开关也还要问
    let (id, _d) = ask("desktop_click");
    assert!(reply_consent(&core, id, true, Some(10)));
    desktop_switch(&core, true);
    assert!(consent.needs("desktop_click"));
    desktop_switch(&core, false);
}

#[tokio::test]
async fn cloud_port_forwarding() {
    if run_in_child("cloud_port_forwarding") {
        return;
    }
    timeout(Duration::from_secs(20), port_loopback())
        .await
        .expect("port forwarding scenario timed out");
}

async fn port_loopback() {
    use commands::ports::{port_forward, port_list, port_stop};

    let root = tempfile::tempdir().unwrap();
    identity::Identity::decode(
        "device-key".into(),
        Zeroizing::new(STANDARD.encode([28; 32])),
    )
    .unwrap()
    .install();
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("ws://{}", listener.local_addr().unwrap());
    let state = Core::default();
    let ctl = Control::new();
    let run_ctl = ctl.clone();
    let dir = root.path().to_owned();
    let (online, mut ready) = mpsc::unbounded_channel();
    let task = tauri::async_runtime::JoinHandle::Tokio(tokio::spawn(async move {
        run_device_loop(
            &url,
            None,
            dir,
            run_ctl,
            Consent::new(Mode::AskAll),
            &|line| {
                if line == "status:online" {
                    online.send(()).unwrap();
                }
            },
        )
        .await;
    }));
    let (finished, completed) = oneshot::channel();
    state.lifecycle.lock().await.running = Some(Running {
        generation: 0,
        ctl,
        wake: Arc::new(Notify::new()),
        completed,
    });
    let observer = watch_connection(&state, 0, task, finished, |_| {});
    let scenario = async {
        let (tx, mut control) = accept_port_server(&listener).await;
        ready.recv().await.unwrap();
        let remote = 3000;
        let local = port_forward(remote, Some(0)).await.unwrap();
        let mut browser = TcpStream::connect(("127.0.0.1", local)).await.unwrap();
        let id = receive_port_open(&mut control, remote).await;
        send_port_event(&tx, "port_opened", json!({"id": id, "stream": "live"})).await;
        exchange_port_bytes(&mut browser, &tx, &mut control, "live").await;

        let mut rejected = TcpStream::connect(("127.0.0.1", local)).await.unwrap();
        let id = receive_port_open(&mut control, remote).await;
        let error = format!("nothing answers on port {remote} in your cloud computer");
        send_port_event(&tx, "port_error", json!({"id": id, "error": error})).await;
        assert_eq!(rejected.read(&mut [0]).await.unwrap(), 0);
        // 核心先关本机连接，再在外层任务里记错误、减连接数：等它记完（外层 20 秒期限兔底）。
        let expected =
            json!([{"remote": remote, "local": local, "connections": 1, "error": error}]);
        while port_list() != expected {
            tokio::task::yield_now().await;
        }

        assert!(port_stop(local));
        assert_eq!(port_list(), json!([]));
        // stop() aborts the upstream accept task. Wait for the socket to be released
        // before trying a new connection, with the original stream still open.
        drop(wait_for_port_release(local).await);
        assert_eq!(
            TcpStream::connect(("127.0.0.1", local))
                .await
                .unwrap_err()
                .kind(),
            std::io::ErrorKind::ConnectionRefused
        );
        exchange_port_bytes(&mut browser, &tx, &mut control, "live").await;

        drop(tx);
        assert!(recv_json::<ClientMsg>(&mut control).await.is_err());
        let (tx, mut control) = accept_port_server(&listener).await;
        ready.recv().await.unwrap();
        assert_eq!(
            browser.read(&mut [0]).await.unwrap(),
            0,
            "reconnect left an old stream open"
        );

        let local = port_forward(remote, Some(local)).await.unwrap();
        let mut life = state.lifecycle.lock().await;
        halt(&state, &mut life).await.unwrap();
        assert_eq!(
            port_list(),
            json!([]),
            "halt left a port forwarding listener registered"
        );
        let rebound = wait_for_port_release(local).await;
        assert_eq!(rebound.local_addr().unwrap().port(), local);
        drop(tx);
        assert!(recv_json::<ClientMsg>(&mut control).await.is_err());
    };
    tokio::join!(observer, scenario);
}

async fn accept_port_server(
    listener: &TcpListener,
) -> (
    c2ly_protocol::transport::MuxSender,
    c2ly_protocol::transport::PlaneRx,
) {
    let (tcp, _) = listener.accept().await.unwrap();
    let ws = tokio_tungstenite::accept_async(tcp).await.unwrap();
    let (tx, mut control, _device) = mux(ws);
    assert!(matches!(
        recv_json(&mut control).await.unwrap(),
        ClientMsg::Hello { .. }
    ));
    tx.send_json(
        PLANE_CONTROL,
        &ServerMsg::Challenge {
            nonce: "fixture".into(),
            cert: None,
            proof: None,
        },
    )
    .await
    .unwrap();
    assert!(matches!(
        recv_json(&mut control).await.unwrap(),
        ClientMsg::Proof { .. }
    ));
    tx.send_json(
        PLANE_CONTROL,
        &ServerMsg::Welcome {
            proto: PROTOCOL_VERSION,
            server: "test".into(),
            session_id: "s".into(),
            member: None,
            zip: false,
            cert: None,
            proof: None,
        },
    )
    .await
    .unwrap();
    (tx, control)
}

async fn receive_port_open(control: &mut c2ly_protocol::transport::PlaneRx, remote: u16) -> String {
    let ClientMsg::PortOpen { id, port } = recv_json(control).await.unwrap() else {
        panic!("expected port_open");
    };
    assert_eq!(port, remote);
    id
}

async fn send_port_event(tx: &c2ly_protocol::transport::MuxSender, kind: &str, body: Value) {
    tx.send_json(
        PLANE_CONTROL,
        &ServerMsg::ChatEvent {
            session: String::new(),
            kind: kind.into(),
            text: body.to_string(),
        },
    )
    .await
    .unwrap();
}

async fn exchange_port_bytes(
    browser: &mut TcpStream,
    tx: &c2ly_protocol::transport::MuxSender,
    control: &mut c2ly_protocol::transport::PlaneRx,
    stream: &str,
) {
    let outgoing = b"\x00browser to cloud\xff";
    browser.write_all(outgoing).await.unwrap();
    let mut received = Vec::new();
    while received.len() < outgoing.len() {
        let ClientMsg::PortData {
            stream: actual,
            data,
        } = recv_json(control).await.unwrap()
        else {
            panic!("expected port_data");
        };
        assert_eq!(actual, stream);
        received.extend(STANDARD.decode(data).unwrap());
    }
    assert_eq!(received, outgoing);

    let incoming = b"\xffcloud to browser\x00";
    send_port_event(
        tx,
        "port_data",
        json!({"stream": stream, "data": STANDARD.encode(incoming)}),
    )
    .await;
    let mut received = [0; 18];
    browser.read_exact(&mut received).await.unwrap();
    assert_eq!(&received, incoming);
}

async fn wait_for_port_release(port: u16) -> TcpListener {
    loop {
        match TcpListener::bind(("127.0.0.1", port)).await {
            Ok(listener) => return listener,
            Err(error) if error.kind() == std::io::ErrorKind::AddrInUse => {
                tokio::task::yield_now().await
            }
            Err(error) => panic!("could not bind released port {port}: {error}"),
        }
    }
}
