// C2 Cloud：断网恢复（network_back）与代理连不上连续失败 3 次后停止重连并提示（对应原版 app.js:382-394, 481-486）。
// 谁来做：
// - network_back 在 Rust 端是幂等的唤醒信号（nudge），原版也会发一次，这边在 Cloud 账号下同样发（独立运行时和未来自编译版直接可用）。
// - 代理失败 3 次时原版的提示压在 iframe 底下看不到，所以这边计数到 3 后调 stop 并弹窗告诉用户。
import { transport } from "../bridge";

export const PROXY_BAD = "代理连不上，已停止连接：请检查代理的地址、端口和账号，或清空代理后再连接。";
const PROXY_RE = /the proxy|proxy's port/i;
const SLEEP_GAP_MS = 30_000;
const TICK_MS = 10_000;

let proxyFails = 0;

/** 状态变化时检查是不是代理连续失败；到第 3 次就停连并提示。 */
export function onProxyStatus(raw: string, isCloud: boolean, onStop: (msg: string) => void) {
  const sep = raw.indexOf("|");
  const state = sep < 0 ? raw : raw.slice(0, sep);
  const detail = sep < 0 ? "" : raw.slice(sep + 1);
  if (state === "online" || state === "stopped" || state === "paused") {
    proxyFails = 0;
    return;
  }
  if (state === "error" && isCloud && PROXY_RE.test(detail)) {
    proxyFails += 1;
    if (proxyFails >= 3) {
      proxyFails = 0;
      transport.invoke("stop").catch(() => {});
      onStop(PROXY_BAD);
    }
    return;
  }
  if (state === "error") proxyFails = 0;
}

/** 网络恢复或电脑休眠醒来时，马上让底层查一下连接、别傻等退避。 */
export function watchNetworkBack(isCloud: () => boolean) {
  const nudge = () => {
    if (!isCloud()) return;
    transport.invoke("network_back").catch(() => {});
  };
  window.addEventListener("online", nudge);
  let tickAt = Date.now();
  const timer = window.setInterval(() => {
    const now = Date.now();
    if (now - tickAt > SLEEP_GAP_MS) nudge();
    tickAt = now;
  }, TICK_MS);
  return () => {
    window.removeEventListener("online", nudge);
    clearInterval(timer);
  };
}

export function resetNet() {
  proxyFails = 0;
}
