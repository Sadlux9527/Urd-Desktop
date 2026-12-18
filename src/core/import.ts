// 第一次用内置核心时，从正在运行的官方 C2 Cloud 读一次它存的设置，搬到 Urd 自己这份里。
import { invoke } from "@tauri-apps/api/core";
import { BridgeDenied, openBridge, type BridgeInfo } from "../bridge-pair";
import { normalizeMcp, saveOwnMcp, type McpServerCfg } from "../mcp";
import { importOfficial } from "./official";
import { writeCorePrefs } from "./transport";

export interface OfficialInfo extends BridgeInfo {
  found: boolean;
  alive: boolean;
  running?: boolean;
}
/** 官方 C2 Cloud：装过没有（found）、在不在跑（running） */
export const officialInfo = () => invoke<OfficialInfo>("kernel_info");
export const quitOfficial = () => invoke("kernel_ctl", { action: "quit" });
export const openOfficial = () => invoke("kernel_ctl", { action: "open" });

/** 只读它窗口里存的设置，不订阅事件、不改它的东西 */
async function readOfficial(pairing: () => void): Promise<Record<string, any>> {
  const k = await officialInfo();
  if (!k.running) throw new Error("官方 C2 Cloud 没有在运行");
  const unread = () => new Error("没能读到官方 C2 Cloud 的设置，请确认它的窗口开着");
  const { ws } = await openBridge(k, pairing).catch((e) => {
    throw e instanceof BridgeDenied ? e : unread();
  });
  return new Promise((resolve, reject) => {
    const fail = () => {
      clearTimeout(timer);
      reject(unread());
      ws.close();
    };
    const timer = setTimeout(fail, 10_000);
    ws.onclose = fail;
    ws.onmessage = ({ data }) => {
      try {
        const m = JSON.parse(data);
        if (m.t === "reply" && m.id === 1) {
          if (!m.ok) return fail();
          resolve(JSON.parse(m.value["c2ly-prefs"]));
          clearTimeout(timer);
          ws.close();
        }
      } catch {
        fail();
      }
    };
    ws.send(JSON.stringify({ t: "invoke", id: 1, cmd: "__prefs", args: {} }));
  });
}

/** wait：官方刚被打开时，等它的窗口就绪最多这么久；pairing：在等用户到官方窗口里点允许（官方 0.1.48 起） */
export async function importFromOfficial(wait: number, pairing: () => void): Promise<void> {
  const until = Date.now() + wait;
  let official: Record<string, any>;
  for (;;) {
    try {
      official = await readOfficial(pairing);
      break;
    } catch (e) {
      if (e instanceof BridgeDenied || Date.now() >= until) throw e;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  const { prefs, proxy, mcp } = importOfficial(official);
  if (!prefs.active) throw new Error("官方 C2 Cloud 里还没有账号");
  // 密码进系统钥匙串，设置里只留地址
  if (proxy) prefs.proxy = await invoke<string>("core_proxy", { proxy });
  await saveOwnMcp((mcp as McpServerCfg[]).map(normalizeMcp));
  await writeCorePrefs({ ...prefs, importedAt: new Date().toISOString() });
}
