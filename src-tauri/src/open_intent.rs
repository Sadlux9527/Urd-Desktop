use crate::native::expand;
use serde::{Deserialize, Serialize};
use std::{path::Path, sync::Mutex};
use tauri::{AppHandle, Emitter, EventTarget, State, WebviewWindow};
use url::Url;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum OpenTarget {
    FocusSession {
        account: String,
        session: String,
    },
    OpenInbox {
        account: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        consent: Option<String>,
    },
    OpenSettings {
        account: String,
        tab: String,
    },
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct OpenIntent {
    #[serde(skip_serializing_if = "Option::is_none")]
    target: Option<OpenTarget>,
    folder: Option<String>,
    prompt: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    images: Vec<String>,
    warning: Option<String>,
}

impl From<OpenTarget> for OpenIntent {
    fn from(target: OpenTarget) -> Self {
        Self {
            target: Some(target),
            ..Self::default()
        }
    }
}

fn directory(raw: &str, cwd: Option<&Path>) -> Option<String> {
    if raw.is_empty() {
        return None;
    }
    let path = expand(raw, cwd.unwrap_or(Path::new("")));
    if cwd.is_none() && !path.is_absolute() {
        return None;
    }
    path.is_dir().then(|| {
        dunce::canonicalize(&path)
            .unwrap_or_else(|_| dunce::simplified(&path).to_owned())
            .to_string_lossy()
            .into_owned()
    })
}

#[derive(Debug, PartialEq, Eq)]
pub enum LaunchAction {
    ShowMain,
    Main(OpenIntent),
    Artifact(String),
}

pub(crate) fn artifact(id: &str) -> Option<LaunchAction> {
    (!id.is_empty()
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')))
    .then(|| LaunchAction::Artifact(id.into()))
}

pub fn parse_deep_link(raw: &str) -> Option<LaunchAction> {
    let url = Url::parse(raw).ok()?;
    if url.scheme() == "urd"
        && url
            .host_str()
            .is_some_and(|h| h.eq_ignore_ascii_case("artifact"))
    {
        // Url 会折叠 ../ 等路径段，校验原始路径。
        let path = raw
            .split(['?', '#'])
            .next()?
            .split_once("://")?
            .1
            .split_once('/')?
            .1;
        return artifact(path);
    }
    let action = url
        .host_str()
        .filter(|host| !host.is_empty())
        .unwrap_or_else(|| url.path().trim_matches('/'));
    if url.scheme() != "urd" || !(action.is_empty() || action.eq_ignore_ascii_case("new")) {
        return None;
    }
    let mut intent = OpenIntent::default();
    for (key, value) in url.query_pairs() {
        match key.as_ref() {
            "folder" if !value.is_empty() => {
                intent.folder = directory(&value, None);
                intent.warning = intent.folder.is_none().then(|| "找不到指定的文件夹".into());
            }
            "prompt" if !value.is_empty() => intent.prompt = Some(value.into_owned()),
            _ => {}
        }
    }
    Some(LaunchAction::Main(intent))
}

pub fn parse_launch(args: &[String], cwd: &Path) -> Option<LaunchAction> {
    // 内部参数只认开头那几个：LaunchServices 冷启动时用 --urd-cwd 带回终端的工作目录，
    // 后面的都是用户写的，原样当文件夹或提示词
    let mut cwd = cwd;
    let mut args = args.iter().skip(1).peekable();
    while let Some(arg) = args.peek() {
        match arg.as_str() {
            "--urd-cwd" => {
                args.next();
                if let Some(dir) = args.next() {
                    cwd = Path::new(dir);
                }
            }
            s if s == "--urd-cli" || s.starts_with("-psn_") => {
                args.next();
            }
            _ => break,
        }
    }
    if let Some(first) = args.peek() {
        if first.as_str() == "--artifact" {
            return artifact(args.nth(1)?);
        }
        if let Some(id) = first.strip_prefix("--artifact=") {
            return artifact(id);
        }
    }
    let words: Vec<&str> = args.map(String::as_str).filter(|s| !s.is_empty()).collect();
    let first = words.first()?;
    if words.len() == 1
        && first
            .get(..6)
            .is_some_and(|s| s.eq_ignore_ascii_case("urd://"))
    {
        return parse_deep_link(first);
    }
    let folder = directory(first, Some(cwd));
    let rest = &words[usize::from(folder.is_some())..];
    Some(LaunchAction::Main(OpenIntent {
        folder,
        prompt: (!rest.is_empty()).then(|| rest.join(" ")),
        ..OpenIntent::default()
    }))
}

#[derive(Default)]
struct Inner {
    ready: bool,
    pending: Vec<OpenIntent>,
}

#[derive(Default)]
pub struct OpenIntents(Mutex<Inner>);

impl OpenIntent {
    pub fn draft(text: String, images: Vec<String>) -> Option<Self> {
        let prompt = (!text.trim().is_empty()).then_some(text);
        (prompt.is_some() || !images.is_empty()).then_some(Self {
            prompt,
            images,
            ..Default::default()
        })
    }
}

impl OpenIntents {
    fn enqueue(&self, intent: OpenIntent) -> Option<OpenIntent> {
        let mut inner = self.0.lock().unwrap();
        if inner.ready {
            Some(intent)
        } else {
            inner.pending.push(intent);
            None
        }
    }

    pub fn push(&self, app: &AppHandle, intent: OpenIntent) {
        if let Some(intent) = self.enqueue(intent) {
            Self::deliver(app, intent);
        }
    }

    fn deliver(app: &AppHandle, intent: OpenIntent) {
        let _ = app.emit_to(
            EventTarget::webview_window("main"),
            "urd-open-intent",
            intent,
        );
    }

    fn take(&self) -> Vec<OpenIntent> {
        let mut inner = self.0.lock().unwrap();
        inner.ready = true;
        std::mem::take(&mut inner.pending)
    }

    pub fn reset(&self) {
        self.0.lock().unwrap().ready = false;
    }
}

#[tauri::command]
pub fn take_open_intents(window: WebviewWindow, state: State<OpenIntents>) -> Vec<OpenIntent> {
    if window.label() == "main" {
        state.take()
    } else {
        Vec::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notification_targets_round_trip() {
        use serde_json::json;
        for target in [
            json!({"kind":"focusSession","account":"c1","session":"s1"}),
            json!({"kind":"openInbox","account":"c1","consent":"101"}),
            json!({"kind":"openInbox","account":"c1"}),
            json!({"kind":"openSettings","account":"c1","tab":"subscription"}),
        ] {
            let intent: OpenIntent = serde_json::from_value(json!({"target":target})).unwrap();
            assert_eq!(serde_json::to_value(intent).unwrap()["target"], target);
        }
    }

    fn launch(args: &[&str], cwd: &Path) -> Option<OpenIntent> {
        parse_launch(&args.iter().map(|s| s.to_string()).collect::<Vec<_>>(), cwd).map(main_intent)
    }

    fn main_intent(action: LaunchAction) -> OpenIntent {
        let LaunchAction::Main(intent) = action else {
            panic!("expected main window")
        };
        intent
    }

    fn parse_deep_link(raw: &str) -> Option<OpenIntent> {
        super::parse_deep_link(raw).map(main_intent)
    }

    #[test]
    fn artifact_launch() {
        for id in ["a1_B-9", "../x", "", "x/y", "a b"] {
            let expected = (id == "a1_B-9").then(|| LaunchAction::Artifact(id.into()));
            for args in [
                vec!["urd".into(), "--artifact".into(), id.into()],
                vec!["urd".into(), format!("--artifact={id}")],
                vec!["urd".into(), format!("urd://artifact/{id}")],
            ] {
                assert_eq!(parse_launch(&args, Path::new(".")), expected, "{args:?}");
            }
        }
        assert_eq!(
            parse_launch(&["urd".into(), "--artifact".into()], Path::new(".")),
            None
        );
    }

    #[test]
    fn launch_arguments() {
        let temp = tempfile::tempdir().unwrap();
        let cwd = dunce::canonicalize(temp.path()).unwrap();
        let legacy = launch(&["urd", "."], &cwd).unwrap();
        assert!(serde_json::to_value(legacy)
            .unwrap()
            .get("target")
            .is_none());
        assert_eq!(
            launch(
                &["urd", "--urd-cwd", cwd.to_str().unwrap(), "."],
                cwd.parent().unwrap()
            )
            .unwrap()
            .folder
            .as_deref(),
            cwd.to_str()
        );
        let child = cwd.join("子 目录");
        std::fs::create_dir(&child).unwrap();
        for args in [
            vec!["urd"],
            vec!["urd", "-psn_0_12345"],
            vec!["urd", "--urd-cli", "--urd-cwd", "dir"],
        ] {
            assert_eq!(launch(&args, &cwd), None);
        }
        for (arg, path) in [(".", &cwd), ("子 目录", &child)] {
            let intent = launch(&["urd", arg], &cwd).unwrap();
            assert_eq!(intent.folder.as_deref(), path.to_str());
            assert_eq!(intent.prompt, None);
        }
        for args in [vec!["urd", "修复登录 bug"], vec!["urd", "修复登录", "bug"]] {
            let intent = launch(&args, &cwd).unwrap();
            assert_eq!(intent.folder, None);
            assert_eq!(intent.prompt.as_deref(), Some("修复登录 bug"));
        }
        let intent = launch(&["urd", ".", "看看", "README"], &cwd).unwrap();
        assert_eq!(intent.folder.as_deref(), cwd.to_str());
        assert_eq!(intent.prompt.as_deref(), Some("看看 README"));
        assert_eq!(
            launch(
                &[
                    "urd",
                    "--urd-cli",
                    "--urd-cwd",
                    cwd.to_str().unwrap(),
                    ".",
                    "看看 README"
                ],
                cwd.parent().unwrap()
            ),
            Some(intent)
        );
        // 内部参数只在开头认，用户提示词里写到的照原样留着
        assert_eq!(
            launch(&["urd", "解释", "--urd-cwd", "用法"], &cwd)
                .unwrap()
                .prompt
                .as_deref(),
            Some("解释 --urd-cwd 用法")
        );
    }

    #[test]
    fn dash_prompts() {
        let temp = tempfile::tempdir().unwrap();
        for prompt in ["- 帮我列清单", "--help"] {
            let intent = launch(&["urd", prompt], temp.path()).unwrap();
            assert_eq!(intent.prompt.as_deref(), Some(prompt));
        }
    }

    #[test]
    fn link_expands_home() {
        let home = dunce::canonicalize(crate::native::home()).unwrap();
        let intent = parse_deep_link("urd://new?folder=~").unwrap();
        assert_eq!(intent.folder.as_deref(), home.to_str());
    }

    #[test]
    fn link_rejects_relative_folder() {
        for folder in [".", "tmp"] {
            let intent = parse_deep_link(&format!("urd://new?folder={folder}&prompt=hi")).unwrap();
            assert_eq!(intent.folder, None);
            assert_eq!(intent.warning.as_deref(), Some("找不到指定的文件夹"));
            assert_eq!(intent.prompt.as_deref(), Some("hi"));
        }
    }

    #[test]
    fn link_ignores_unknown_actions() {
        for raw in ["urd://other", "urd:///other"] {
            assert_eq!(parse_deep_link(raw), None);
        }
    }

    #[test]
    fn links() {
        let temp = tempfile::tempdir().unwrap();
        let child = temp.path().join("子 目录");
        std::fs::create_dir(&child).unwrap();
        let folder = child.to_str().unwrap().replace(' ', "%20");
        let raw = format!("urd://new?folder={folder}&prompt=%E4%BD%A0%E5%A5%BD%20world");
        let intent = launch(&["urd", &raw], temp.path()).unwrap();
        assert_eq!(
            intent.folder.as_deref(),
            dunce::canonicalize(child).unwrap().to_str()
        );
        assert_eq!(intent.prompt.as_deref(), Some("你好 world"));
        assert_eq!(intent.warning, None);
        for base in ["urd://new", "urd:///new", "urd://"] {
            let missing =
                parse_deep_link(&format!("{base}?folder={folder}/missing&prompt=hi")).unwrap();
            assert_eq!(missing.folder, None);
            assert_eq!(missing.prompt.as_deref(), Some("hi"));
            assert!(missing.warning.is_some());
        }
    }

    #[test]
    fn quick_entry_only_queues_nonblank_drafts() {
        let queue = OpenIntents::default();
        for text in ["", " \n ", "  第一行\n第二行"] {
            if let Some(intent) = OpenIntent::draft(text.into(), vec![]) {
                queue.enqueue(intent);
            }
        }
        if let Some(intent) = OpenIntent::draft(" ".into(), vec!["shot.png".into()]) {
            queue.enqueue(intent);
        }
        assert_eq!(
            queue.take(),
            vec![
                OpenIntent {
                    prompt: Some("  第一行\n第二行".into()),
                    ..Default::default()
                },
                OpenIntent {
                    images: vec!["shot.png".into()],
                    ..Default::default()
                }
            ]
        );
    }

    #[test]
    fn queue_across_reload() {
        let queue = OpenIntents::default();
        let a = parse_deep_link("urd://new?prompt=a").unwrap();
        let b = parse_deep_link("urd://new?prompt=b").unwrap();
        assert_eq!(queue.enqueue(a.clone()), None);
        assert_eq!(queue.enqueue(b.clone()), None);
        assert_eq!(queue.take(), vec![a.clone(), b.clone()]);
        assert!(queue.take().is_empty());
        assert_eq!(queue.enqueue(b.clone()), Some(b));
        queue.reset();
        assert_eq!(queue.enqueue(a.clone()), None);
        assert_eq!(queue.take(), vec![a]);
    }
}
