// 连接状态来了以后该做什么：重试、停连、换地址、重新要激活码。
// 规则对照 c2lycloud/c2-cloud-client 162274b apps/desktop/ui/app.js 的 c2ly-status 处理（Apache-2.0，Copyright 2026 The C2 Cloud authors）。
// 纯函数，不碰界面和核心，由 conn.ts 照着结果去做；单元测试在 tests/smoke/core-conn.test.mjs。
import { inviteWhy, movedInvite, whyText, type Invite } from "./invite.ts";
import { translateServerText } from "../cloud/server-text.ts";

/** 一个账号的连接记录，存在 core-prefs.json 里。激活码不在里面。 */
export interface ConnRec {
  id: string;
  name: string;
  url: string;
  pin: string;
  alt?: string;
  root?: string;
  profile?: string;
  /** 在服务器上登记过（上过线） */
  joined?: boolean;
  /** 服务器不认这台电脑了，要新的激活码 */
  needInvite?: boolean;
  /** 服务器换了地址：新地址没连成功之前留着旧的。newFails 有值表示正在试新地址。 */
  prevUrl?: string;
  prevPin?: string;
  newFails?: number;
  /** 重新激活时换了新身份（profile），新身份登记成功之前留着旧的；被拒就换回去 */
  prevProfile?: string;
  /** 刚添加、还没登记成功：从哪个账号加过来的 */
  from?: string;
  /** 席位卡入住时填的名字 */
  joinName?: string;
}

export interface Step {
  /** 写回连接记录；值是 undefined 的键删掉 */
  patch?: Partial<ConnRec>;
  /** stop 停下不再试；again 用改过的记录重连；drop 删掉这个刚加的账号，切回原来的 */
  act?: "stop" | "again" | "drop";
  /** 改用这个激活码重连（码属于另一台服务器） */
  invite?: Invite;
  /** 停着或重试的原因，留在界面上 */
  why?: string;
  /** 要弹出来让人看到的话 */
  tell?: string;
  /** 打开哪里让人处理：激活码框 / 连接设置 */
  open?: "key" | "conn";
  /** 激活码用完了，从内存里丢掉 */
  forget?: boolean;
  /** 被账号的另一台电脑接手：这台仍是登录状态，问要不要回到这台；下次打开照常自动连 */
  back?: boolean;
  proxyFails: number;
}

export const PROXY_WHY = "代理连不上，已停止连接。请检查代理的地址、端口和账号，或清空代理后再连接。";
export const LOST_WHY =
  "服务器已经不认识这台电脑了（登记已失效）。请把这个账号的登录码填在这里（找不到就向管理员要一个新的），电脑上的文件和设置都不受影响。";
export const MOVED_WHY = "这个激活码属于公司的另一台服务器，正在改连过去…";

const UNREACHABLE = /could not be reached|reach the server|timed out|refused|reset|dns|resolve/i;

export function onStatus(raw: string, c: ConnRec, proxyFails: number, hasInvite = false): Step {
  const cut = raw.indexOf("|");
  const state = cut < 0 ? raw : raw.slice(0, cut),
    detail = cut < 0 ? "" : raw.slice(cut + 1);

  if (state === "online") {
    const patch: Partial<ConnRec> = {};
    if (!c.joined) patch.joined = true;
    if (c.needInvite) patch.needInvite = undefined;
    if (c.prevProfile !== undefined) patch.prevProfile = undefined;
    if (c.from !== undefined) patch.from = undefined;
    if (c.joinName !== undefined) patch.joinName = undefined;
    // 还没拿新地址连过（核心自己用旧地址重连上的）就不动，旧地址要留到新地址成功一次
    if (c.newFails !== undefined) {
      patch.prevUrl = undefined;
      patch.prevPin = undefined;
      patch.newFails = undefined;
    }
    return { patch, why: "", forget: true, proxyFails: 0 };
  }
  if (state !== "error") return { proxyFails };

  if (c.newFails !== undefined && c.prevUrl && UNREACHABLE.test(detail)) {
    const n = c.newFails + 1;
    if (n >= 3) {
      return {
        patch: { url: c.prevUrl, pin: c.prevPin || c.pin, prevUrl: undefined, prevPin: undefined, newFails: undefined },
        act: "again",
        why: "新地址连不上，已换回原来的地址。",
        proxyFails,
      };
    }
    return { patch: { newFails: n }, why: whyText(detail), proxyFails };
  }
  if (/the proxy|proxy's port/.test(detail)) {
    if (proxyFails + 1 < 3) return { why: PROXY_WHY.replace("，已停止连接", ""), proxyFails: proxyFails + 1 };
    return { act: "stop", why: PROXY_WHY, tell: PROXY_WHY, open: "conn", proxyFails: 0 };
  }
  const why = whyText(detail);
  // 上游 0.1.52：一个账号两台电脑轮流在线，被接手的这台不算登出。停下（再试会抢回来），
  // 亲手连接（takeover）就能回到这台，不要激活码。对照官方 b389cc6 apps/desktop/ui/app.js:397
  if (/signed in on another computer/.test(detail))
    return { act: "stop", back: true, why: why || translateServerText(detail), proxyFails };
  // 再试也没用的几种
  if (
    /device is disabled|has been blocked|computer was blocked|moved to another computer|signed out|protocol mismatch/.test(
      detail,
    )
  ) {
    return {
      act: "stop",
      why: why || translateServerText(detail),
      tell: why || translateServerText(detail),
      proxyFails,
    };
  }
  if (/unknown device/.test(detail)) {
    const moved = /this invite is for another server/.test(detail) && movedInvite(detail, c.url);
    if (moved)
      return {
        patch: { url: moved.u, pin: moved.p, alt: moved.a || undefined },
        invite: moved,
        act: "again",
        why: MOVED_WHY,
        proxyFails,
      };
    // 重新激活的新身份没登记上：换回这台原来的身份，码框再打开
    if (c.prevProfile !== undefined) {
      const why = `${inviteWhy(detail)}已换回这台电脑原来的身份。`;
      return {
        patch: { profile: c.prevProfile, prevProfile: undefined },
        act: "stop",
        why,
        tell: why,
        open: "key",
        forget: true,
        proxyFails,
      };
    }
    if (hasInvite && c.joined)
      return { act: "stop", why: inviteWhy(detail), tell: inviteWhy(detail), open: "key", forget: true, proxyFails };
    if (c.from !== undefined)
      return { act: "drop", forget: true, tell: `${inviteWhy(detail)}已切回原来的账号。`, proxyFails };
  }
  const asks = /invite is required to register/.test(detail);
  if (asks && c.joined)
    return { patch: { needInvite: true }, act: "stop", why: LOST_WHY, open: "key", forget: true, proxyFails };
  if (/unknown device/.test(detail) && (!c.joined || c.needInvite)) {
    return {
      act: "stop",
      why: /invite is required/.test(detail) ? "" : inviteWhy(detail),
      open: "key",
      forget: true,
      proxyFails,
    };
  }
  return { why, proxyFails };
}

/** 服务器给了新地址：下次连接起用，旧的先留着 */
export function onEndpoint(v: { url?: unknown; pin?: unknown; alt?: unknown }, c: ConnRec): Partial<ConnRec> | null {
  if (typeof v?.url !== "string" || !/^wss?:\/\//.test(v.url)) return null;
  const patch: Partial<ConnRec> = {};
  if (typeof v.alt === "string" && /^wss:\/\//.test(v.alt) && v.alt !== c.alt) patch.alt = v.alt;
  if (v.url !== c.url) {
    if (!c.prevUrl) {
      patch.prevUrl = c.url;
      patch.prevPin = c.pin;
    }
    patch.url = v.url;
    if (typeof v.pin === "string" && v.pin) patch.pin = v.pin;
  }
  return Object.keys(patch).length ? patch : null;
}
