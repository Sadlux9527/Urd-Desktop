// 页面报的错写进日志（Rust 那边 crash.rs 打码后交给 tauri-plugin-log）；上次 panic 退出的话，启动时说一声。
// 同一个错只报一次，一次运行最多报 20 条，免得一个循环里的错把日志刷满。
import { invoke } from "@tauri-apps/api/core";
import * as native from "./native";

const seen = new Set<string>();
let count = 0;

export function reportError(where: string, e: unknown) {
  const text = e instanceof Error ? `${e.name}: ${e.message}\n${e.stack || ""}` : String(e);
  const key = text.split("\n", 1)[0].slice(0, 300); // 同一句错从不同地方抛出，调用栈不同，也算一个
  if (seen.has(key) || count >= 20) return;
  seen.add(key);
  count++;
  invoke("log_error", { text: `[${where}] ${text}\nUA: ${navigator.userAgent}` }).catch(() => {});
}

export function watchErrors() {
  addEventListener("error", (e) => reportError("error", e.error ?? e.message));
  addEventListener("unhandledrejection", (e) => reportError("unhandledrejection", e.reason));
}

/** 上次意外退出了：问要不要看记录。只问这一次，报告文件留着 */
export async function noticeLastCrash() {
  const file = await invoke<string | null>("last_crash").catch(() => null);
  if (!file) return;
  const { ask } = await import("./components/ui");
  const open = await ask({
    title: "上次 Urd 意外退出了",
    body: `出错的经过记在这个文件里，可以发给开发者看：\n${file}`,
    ok: "打开所在文件夹",
    cancel: "知道了",
  });
  if (open) await native.call("ws.reveal", { path: file }).catch(() => {});
}
