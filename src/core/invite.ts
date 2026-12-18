// 激活码 / 短码 / 长邀请 / 席位卡的解析，和服务器拒绝激活码时的说法。
// 规则取自 c2lycloud/c2-cloud-client 162274b apps/desktop/ui/app.js 的 parseInvite / inviteWhy / movedTo（Apache-2.0，Copyright 2026 The C2 Cloud authors）。
// 纯函数，单元测试直接加载；激活码只在参数里过一下，这里不存。
import { translateServerText } from "../cloud/server-text.ts";

export const DEFAULT_PIN = "965a7151640e1f946f33188edd9984801575925cd5dc38d0d2444f2dee38fdc0";
export interface Invite {
  u: string;
  p: string;
  a?: string;
  c: string;
}
/** 主服：短码和席位卡都先到这里，码属于别的服务器时由它指过去 */
export const HOME_SERVER = { u: "wss://37.59.109.180:8443", p: DEFAULT_PIN, a: "wss://c2ly.cloud/link" };
export const altOf = (c: { url: string; alt?: string }) => c.alt || (c.url === HOME_SERVER.u ? HOME_SERVER.a : "");

const bare = (s: string) => s.replace(/\s+/g, "");

/** 16 位激活码（席位卡 / 续期卡密是同一种样子） */
export const isCardKey = (s: string) => !bare(s).startsWith("c2ly1.") && s.replace(/[^A-Za-z0-9]/g, "").length === 16;
/** 8 位短码、c2ly1. 长邀请；都不是返回 null */
export function parseInvite(text: string): Invite | null {
  const s = bare(text);
  const short = /^([A-Za-z0-9]{4})-?([A-Za-z0-9]{4})$/.exec(s);
  if (short) return { ...HOME_SERVER, c: `${short[1]}-${short[2]}`.toUpperCase() };
  if (!s.startsWith("c2ly1.")) return null;
  try {
    const b = atob(s.slice(6).replace(/-/g, "+").replace(/_/g, "/"));
    const v = JSON.parse(new TextDecoder().decode(Uint8Array.from(b, (c) => c.charCodeAt(0))));
    if (typeof v.u !== "string" || typeof v.c !== "string" || !/^wss?:\/\//.test(v.u)) return null;
    return { u: v.u, p: typeof v.p === "string" ? v.p : "", a: typeof v.a === "string" ? v.a : "", c: v.c };
  } catch {
    return null;
  }
}

/** 用户在「激活码」框里填的任何一种；席位卡发给主服原样带上 */
export function parseKey(text: string): (Invite & { card: boolean }) | null {
  const v = parseInvite(text);
  if (v) return { ...v, card: false };
  return isCardKey(text) ? { ...HOME_SERVER, c: bare(text), card: true } : null;
}

/** 服务器说这个码属于另一台服务器，并给了那边的邀请 */
export function movedInvite(detail: string, url: string): Invite | null {
  const m = /another server: (c2ly1\.[A-Za-z0-9_-]+)/.exec(detail || "");
  const v = m && parseInvite(m[1]);
  return v && v.u !== url ? v : null;
}

/** 为什么没接受这个激活码 */
export function inviteWhy(detail = ""): string {
  let m = /already used on (\S+), by employee (.+)$/.exec(detail);
  if (m)
    return `这个激活码 ${m[1]} 已经被 ID「${m[2]}」用过了。这台电脑上已有这个账号的话，在左下角账号菜单里切换就行；没有的话请向管理员要一个新的。`;
  if (/replaced by a newer one/.test(detail))
    return "这个码已经换成新码了，旧码不能再用，请用最新收到的码。找不到的话，联系客服或代理要一个新的。";
  m = /already used on (\S+)/.exec(detail);
  if (m) return `这个激活码 ${m[1]} 已经用过了，不能再用。请向管理员要一个新的。`;
  if (/no such invite/.test(detail))
    return "服务器上没有这个激活码，可能复制错了，或已被管理员撤销。请重新复制，或向管理员要一个新的。";
  m = /this invite expired on .*/.exec(detail);
  if (m) return translateServerText(m[0]);
  const rest = detail.replace(/^.*?unknown device — /, "");
  if (/card key|no free seat|renews an existing account|too many codes/.test(rest)) return translateServerText(rest);
  return "服务器没有接受这个激活码。请向管理员要一个新的。";
}

/** 连不上 / 被拒的原因，给人看的 */
export function whyText(detail = ""): string {
  const d = detail.replace(/^(server rejected the device|server refused login): /, "");
  if (!d) return "";
  if (
    /could not be reached|reach the server|timed out|refused|reset|dns|resolve|connection/i.test(d) &&
    !/device|account|invite|card/.test(d)
  ) {
    return "连不上服务器，请检查网络。会自动重试；公司网络只能走代理的话，在连接设置里填代理。";
  }
  const zh = translateServerText(d);
  if (zh !== d) return zh;
  // 官方的表里没有译文的几句
  if (/moved to another computer/.test(d))
    return "这台电脑的登录已失效，连接已停止。要继续在这台用，到「设置 → 账号与用量」点「重新激活当前账号…」，填这个账号的登录码。";
  if (/signed out/.test(d)) return "这台电脑已被退出登录，连接已停止。要继续用，请点「连接」。";
  if (/could not prove who it is|fingerprint|certificate/i.test(d))
    return "服务器的证书对不上，没有连接。可能是当前网络在中间拦截，换个网络再试；一直这样请联系管理员。";
  return d;
}
