// C2 Cloud：给一个对话开只读链接（对应原版 app.js 的 onShare）。
// control {t:"chat_share", session, on} → event kind:"share"，text 是链接，空串表示已经结束。
// 链接拿到的人就能看：不存、不写日志，只在对话框里显示一次（再点一次菜单，服务器会再给）。
// 谁来做：原版在下面收到同一个 share 事件会自己弹一个框（被这边盖住、还抢走焦点）。这边发起的这一次，先让它的 onShare 不动，答完还给它。
import { control, isEmbedded } from "../bridge";

const WAIT = 20_000;
/** 这边问过、还没答的对话；没回应过了时限也留着，迟到的链接照样要让用户看到（它已经开了） */
const asked = new Map<string, number>();
let show: (session: string, url: string) => void = () => {};
let fail: (why: string) => void = () => {};
/** 界面告诉这里怎么显示（避免 cloud/ 依赖组件）。 */
export function setShareUi(ui: { show: typeof show; fail: typeof fail }) {
  show = ui.show;
  fail = ui.fail;
}

// ---- 让原版这一次别弹框 ----
let unmuteTimer = 0;
function mute() {
  if (!isEmbedded) return;
  try {
    const pw = window.parent as any;
    clearTimeout(unmuteTimer);
    if (typeof pw.onShare !== "function" || pw.__c2uiOnShare) return;
    pw.__c2uiOnShare = pw.onShare; // 放在父页面上：iframe 中途刷新了也还能还回去
    pw.onShare = () => {};
  } catch {
    /* 不是同源父页面 */
  }
}
function unmute() {
  if (!isEmbedded) return;
  clearTimeout(unmuteTimer);
  // 同一条消息原版可能还没处理到，晚一点再还
  unmuteTimer = window.setTimeout(() => {
    try {
      const pw = window.parent as any;
      if (asked.size || !pw.__c2uiOnShare) return;
      pw.onShare = pw.__c2uiOnShare;
      delete pw.__c2uiOnShare;
    } catch {
      /* */
    }
  }, 1000);
}
unmute(); // 上次没来得及还的

const done = (session: string) => {
  clearTimeout(asked.get(session));
  asked.delete(session);
  unmute();
};

/** 开链接（已经开着就把原来的给回来）或结束它；答案走 setShareUi 的 show。 */
export function requestShare(session: string, on: boolean) {
  clearTimeout(asked.get(session));
  asked.set(
    session,
    window.setTimeout(() => fail("服务器没有回应，请再试一次。"), WAIT),
  );
  mute();
  control({ t: "chat_share", session, on }).catch((e) => {
    done(session);
    fail(e instanceof Error ? e.message : String(e));
  });
}

export const isShare = (kind: unknown) => kind === "share";
export function onShare(session: string, url: string) {
  if (!asked.has(session)) return; // 在原版里点的，那边自己会弹
  done(session);
  show(session, url);
}
export function resetShare() {
  for (const x of asked.values()) clearTimeout(x);
  asked.clear();
  unmute();
}
