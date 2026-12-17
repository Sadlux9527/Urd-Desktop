use crate::open_intent::{OpenIntent, OpenIntents, OpenTarget};
use tauri::{AppHandle, Manager};
#[cfg(any(not(target_os = "macos"), test))]
use tauri_plugin_notification::ActionPerformed;
use tauri_plugin_notification::NotificationExt;

#[cfg(any(not(target_os = "macos"), test))]
fn click_intent(action: &ActionPerformed) -> Option<OpenIntent> {
    if action.action_id() != "tap" {
        return None;
    }
    let target = action.notification()?.extra().get("target")?;
    serde_json::from_value::<OpenTarget>(target.clone())
        .ok()
        .map(Into::into)
}

// show() 只跟踪注册监听后发出的通知。
#[cfg(not(target_os = "macos"))]
pub fn register_click_handler(app: &AppHandle) -> tauri_plugin_notification::Result<()> {
    let handle = app.clone();
    app.notification().on_action(move |action| {
        if let Some(intent) = click_intent(action) {
            crate::show_main(&handle);
            handle.state::<OpenIntents>().push(&handle, intent);
        }
    })
}

#[cfg(target_os = "macos")]
pub use mac::register_click_handler;

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use block2::{DynBlock, RcBlock};
    use objc2::rc::Retained;
    use objc2::runtime::{Bool, ProtocolObject};
    use objc2::{define_class, msg_send, AnyThread, DefinedClass};
    use objc2_foundation::{
        ns_string, NSBundle, NSDictionary, NSError, NSObject, NSObjectProtocol, NSString, NSUUID,
    };
    use objc2_user_notifications::{
        UNAuthorizationOptions as Auth, UNMutableNotificationContent, UNNotification,
        UNNotificationDefaultActionIdentifier, UNNotificationPresentationOptions as Present,
        UNNotificationRequest, UNNotificationResponse, UNNotificationSound,
        UNUserNotificationCenter as Center, UNUserNotificationCenterDelegate,
    };
    use std::sync::OnceLock;

    // 系统只弱引用 delegate。回调不保证在主线程；唯一实例只持有线程安全的 AppHandle。
    // 有它就说明在正式 .app 里，通知一律交给 UNUserNotificationCenter。
    static DELEGATE: OnceLock<Retained<Delegate>> = OnceLock::new();

    pub(super) fn user_info(target: &OpenTarget) -> Retained<NSDictionary> {
        let json = NSString::from_str(&serde_json::to_string(target).unwrap());
        let info =
            NSDictionary::<NSString, NSString>::from_slices(&[ns_string!("target")], &[&json]);
        // SAFETY: 不可变字典，键和值都是对象，只擦除泛型以匹配 userInfo。
        unsafe { Retained::cast_unchecked(info) }
    }

    pub(super) fn read_target(info: &NSDictionary) -> Option<OpenTarget> {
        let value = info
            .objectForKey(ns_string!("target"))?
            .downcast::<NSString>()
            .ok()?;
        serde_json::from_str(&value.to_string()).ok()
    }

    define_class!(
        // SAFETY: NSObject 无额外子类约束，不重写析构。
        #[unsafe(super = NSObject)]
        #[name = "UrdNotificationDelegate"]
        #[ivars = AppHandle]
        struct Delegate;

        // SAFETY: 继承 NSObject 的协议实现。
        unsafe impl NSObjectProtocol for Delegate {}

        // SAFETY: 两个选择子的签名与系统协议一致，回调参数只在调用期间使用，完成块各调一次。
        unsafe impl UNUserNotificationCenterDelegate for Delegate {
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn present(&self, _: &Center, _: &UNNotification, done: &DynBlock<dyn Fn(Present)>) {
                done.call((Present::Banner | Present::List | Present::Sound,));
            }

            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn receive(
                &self,
                _: &Center,
                response: &UNNotificationResponse,
                done: &DynBlock<dyn Fn()>,
            ) {
                // SAFETY: 框架提供的只读 NSString 常量在整个进程内有效。
                if &*response.actionIdentifier() == unsafe { UNNotificationDefaultActionIdentifier }
                {
                    let app = self.ivars();
                    crate::show_main(app);
                    let info = response.notification().request().content().userInfo();
                    if let Some(target) = read_target(&info) {
                        // 只传拥有所有权的 Rust 数据；队列由 Mutex 保护，Tauri 负责跨线程派发。
                        app.state::<OpenIntents>()
                            .push(app, OpenIntent::from(target));
                    }
                }
                done.call(());
            }
        }
    );

    pub fn register_click_handler(app: &AppHandle) -> tauri_plugin_notification::Result<()> {
        let bundle = NSBundle::mainBundle();
        if tauri::is_dev()
            || !bundle.bundlePath().to_string().ends_with(".app")
            || !bundle.bundleIdentifier().is_some_and(|id| id.length() > 0)
        {
            return Ok(());
        }
        let delegate = DELEGATE.get_or_init(|| {
            let this = Delegate::alloc().set_ivars(app.clone());
            // SAFETY: 已分配并初始化 Rust 字段，调用父类 NSObject 的无参 init。
            unsafe { msg_send![super(this), init] }
        });
        let center = Center::currentNotificationCenter();
        center.setDelegate(Some(ProtocolObject::from_ref(&**delegate)));
        // 授权结果不用记：用户不允许时系统自己拦下通知，之后在系统设置里打开也立刻生效
        let completion = RcBlock::new(|_: Bool, _: *mut NSError| {});
        center.requestAuthorizationWithOptions_completionHandler(
            Auth::Alert | Auth::Sound,
            &completion,
        );
        Ok(())
    }

    pub(super) fn send(
        app: AppHandle,
        title: String,
        body: String,
        sound: bool,
        target: Option<OpenTarget>,
    ) {
        // 开发版、coretest 不在 .app 里，用插件（点了只把 Urd 带到前面）。
        // .app 里绝不退回插件：旧接口会改写进程的 bundle id，可能以别的身份绕过用户的通知设置
        if DELEGATE.get().is_none() {
            return plugin_notify(app, title, body, sound, None);
        }
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(&title));
        content.setBody(&NSString::from_str(&body));
        if sound {
            // soundNamed 只在 app 包和容器里找，找不到系统的 Glass，用系统默认提示音
            content.setSound(Some(&UNNotificationSound::defaultSound()));
        }
        if let Some(target) = target {
            // SAFETY: user_info 只包含 NSString 键和值，可由系统复制并持久化。
            unsafe { content.setUserInfo(&user_info(&target)) };
        }
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
            &NSUUID::UUID().UUIDString(),
            &content,
            None,
        );
        let completion = RcBlock::new(|error: *mut NSError| {
            if !error.is_null() {
                log::warn!("系统通知没发出去");
            }
        });
        Center::currentNotificationCenter()
            .addNotificationRequest_withCompletionHandler(&request, Some(&completion));
    }
}

/// A system notification (the window decides when one is wanted).
/// Tauri's notification plugin: shows under Urd's own name and icon (osascript showed
/// "Script Editor"; the PowerShell toast used an app id Urd never registered).
#[tauri::command]
pub(crate) fn notify(
    app: AppHandle,
    title: String,
    body: String,
    sound: bool,
    target: Option<OpenTarget>,
) {
    let clip = |s: &str| {
        s.chars()
            .filter(|c| !c.is_control())
            .take(200)
            .collect::<String>()
    };
    #[cfg(target_os = "macos")]
    mac::send(app, clip(&title), clip(&body), sound, target);
    #[cfg(not(target_os = "macos"))]
    plugin_notify(app, clip(&title), clip(&body), sound, target);
}

fn plugin_notify(
    app: AppHandle,
    title: String,
    body: String,
    sound: bool,
    target: Option<OpenTarget>,
) {
    let mut n = app.notification().builder().title(title).body(body);
    if let Some(target) = target {
        n = n.extra("target", target);
    }
    if sound {
        // Windows doesn't know "Glass" and would go silent
        n = n.sound(if cfg!(windows) { "Default" } else { "Glass" });
    }
    let _ = n.show();
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn click(action: &str, target: Value) -> Option<OpenIntent> {
        let event = serde_json::from_value(json!({
            "actionId": action,
            "notification": {"id": 1, "title": "标题", "extra": {"target": target}}
        }))
        .unwrap();
        click_intent(&event)
    }

    #[test]
    fn inbox_and_settings_taps() {
        for target in [
            json!({"kind":"openInbox","account":"c1"}),
            json!({"kind":"openInbox","account":"c1","consent":"101"}),
            json!({"kind":"openSettings","account":"c1","tab":"account"}),
        ] {
            let intent = click("tap", target.clone()).unwrap();
            assert_eq!(serde_json::to_value(intent).unwrap()["target"], target);
        }
    }

    #[test]
    fn test_notification_has_no_destination() {
        let event = serde_json::from_value(json!({
            "actionId":"tap", "notification":{"id":1,"title":"测试"}
        }))
        .unwrap();
        assert!(click_intent(&event).is_none());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn user_info_round_trip() {
        use super::mac::{read_target, user_info};
        let target = OpenTarget::FocusSession {
            account: "c1".into(),
            session: "对话".into(),
        };
        let info = user_info(&target);
        assert_eq!(info.count(), 1);
        assert_eq!(read_target(&info), Some(target));
        assert_eq!(read_target(&objc2_foundation::NSDictionary::new()), None);
    }

    #[test]
    fn only_taps_with_complete_targets_navigate() {
        let session = json!({"kind":"focusSession", "session":"s1", "account":"c1"});
        assert!(click("dismiss", session.clone()).is_none());
        assert!(click("tap", json!({"kind":"focusSession","session":"s1"})).is_none());
        assert!(click("tap", json!({"kind":"focusSession","account":"c1"})).is_none());
        assert!(click("tap", Value::Null).is_none());
        let intent = click("tap", session.clone()).unwrap();
        assert_eq!(serde_json::to_value(intent).unwrap()["target"], session);
    }
}
