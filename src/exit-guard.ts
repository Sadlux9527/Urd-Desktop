import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { useAppUpdate } from "./app-update";
import { choose } from "./components/ui";
import { useC2 } from "./store";
import { sessionOnComputer } from "./store/selectors";

type Request = "close" | "quit";
const finish = (action: Request | "hide") => invoke("finish_main_exit", { action });
/** 告诉原生这边还在听；asking：要弹确认了，把窗口叫到前面。收到询问不回话，原生下一次会直接放行。 */
const alive = (asking = false) => invoke("main_exit_guard_ready", { asking });

export function watchMainExit() {
  let active = true,
    asking = false;
  const onRequest = async (kind: Request) => {
    if (asking) return alive(true);
    const s = useC2.getState();
    const chats = s.sessions.filter((c) => c.running && sessionOnComputer(s, c)).length;
    const commands = s.shell.filter((c) => c.running && !c.cloud).length;
    if ((!chats && !commands) || useAppUpdate.getState().busy === "install") {
      await finish(kind);
      return;
    }
    asking = true;
    try {
      await alive(true);
      const work = [chats && `${chats} 个本机对话`, commands && `${commands} 个本机命令`].filter(Boolean).join("、");
      const choice = await choose({
        title: "退出 Urd？",
        body: `有 ${work}还在运行，退出会打断。也可以只关掉窗口，让它们继续跑。`,
        ok: "退出",
        extra: "在后台继续",
        danger: "ok",
      });
      if (choice !== "cancel") await finish(choice === "ok" ? "quit" : "hide");
    } finally {
      asking = false;
    }
  };
  const listener = getCurrentWebviewWindow().listen<Request>("urd-exit-requested", ({ payload }) => {
    void onRequest(payload).catch((e) => console.warn("[exit]", e));
  });
  void listener.then(() => active && alive()).catch((e) => console.warn("[exit]", e));
  return () => {
    active = false;
    void listener.then((off) => off()).catch(() => {});
  };
}
