import { isEmbedded, isShell } from "../bridge";
import type { Session, MascotMood, C2State } from "./types";

/** 当前对话的项目文件夹；新对话用底栏选的那个。 */
export function folderOf(s: Pick<C2State, "current" | "sessions" | "folder">): string {
  if (!s.current) return s.folder;
  return s.sessions.find((c) => c.id === s.current)?.folder || "";
}
export interface QuotaWindow {
  name: string;
  utilization: number;
  resets_at: number;
  reset?: boolean;
}
/** 额度窗口：已经过了重置时间的按 0% 算，标 reset。 */
export function liveQuota(usage: any, now = Date.now()): QuotaWindow[] {
  const q: QuotaWindow[] = Array.isArray(usage?.quota) ? usage.quota : [];
  return q.map((w) => (w.resets_at && w.resets_at * 1000 <= now ? { ...w, utilization: 0, reset: true } : w));
}

/** 当前账号是不是 C2 Cloud（桌面客户端固定使用 Cloud）。 */
export const cloudOn = (s: Pick<C2State, "usage" | "accountInfo">) =>
  !!(s.usage?.cloud || s.accountInfo?.cloud || isShell || isEmbedded);

type PlaceS = Pick<C2State, "usage" | "accountInfo" | "current" | "sessions" | "newPlace">;
export const sessionOnComputer = (s: Pick<PlaceS, "usage" | "accountInfo">, c?: Session) =>
  cloudOn(s) && !!c?.on_computer;
/** C2 Cloud：当前对话（新对话看底栏选的）在这台电脑上跑。 */
export function onComputer(s: PlaceS): boolean {
  if (!s.current) return cloudOn(s) && s.newPlace !== "cloud";
  return sessionOnComputer(
    s,
    s.sessions.find((c) => c.id === s.current),
  );
}
/** 当前对话在云端容器里跑：文件要上传，改动和输出从步骤里来。 */
export const convCloud = (s: PlaceS) => cloudOn(s) && !onComputer(s);
export const cloudFiles = (s: PlaceS & Pick<C2State, "prefs">) =>
  cloudOn(s) && (s.prefs.filesPlace ? s.prefs.filesPlace === "cloud" : convCloud(s));
/** 侧栏分组：云端对话（不是搬到本机的、也不是在本机跑的）。 */
export const sessionInCloud = (s: Pick<C2State, "usage" | "accountInfo">, c: Session) =>
  cloudOn(s) && !c.local && !c.on_computer;
/** 吉祥物现在该是什么样：临时状态（完成 / 出错）优先，其次权限和提问，再看最近的事件。 */
export function mascotMood(s: C2State, now: number): MascotMood {
  if (s.flash) return s.flash;
  if (s.consents.length || s.items.some((i) => i.k === "card" && !i.answer && !i.expired)) return "notification";
  const cur = s.sessions.find((c) => c.id === s.current);
  if (cur?.running) {
    if (s.items.some((i) => i.k === "steps" && !i.closed && i.steps.some((st) => st.k === "agent" && st.running)))
      return "conducting";
    if (s.lastKind === "thinking_delta") return "thinking";
    return "typing";
  }
  return now - s.lastActivity > 10 * 60 * 1000 ? "sleeping" : "idle";
}
