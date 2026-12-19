// C2 Cloud：设置里「云端」那一页的状态（对应原版 app.js 的 cloudSection / cloudSignIn / memorySection / pluginsTab）。
// 回答走 c2ly-chat：{t:"memory"} {t:"plugins"} {t:"cloud"} {t:"account"}；出错是没有会话的 error 事件。
// 原版前端在下面照常运行、收到同样的消息：登录码被拒后重新开始登录（app.js:3128）由原版做，这里不重复发，
// 新的登录链接到了会照常显示出来。
import { create } from "zustand";
import { control, transport } from "../bridge";
import { translateServerText } from "./server-text";
import { saveFailed, savingDraft, settleDraft } from "../edit-drafts";

export interface MemFile {
  project: string;
  name: string;
  text: string;
  modified: number;
}
export interface Plugin {
  id: string;
  name: string;
  version?: string;
  description?: string;
  official?: boolean;
  installed?: boolean;
}
export interface PluginsState {
  installed: Plugin[];
  recommended?: Plugin[];
  found: Plugin[];
  total?: number;
  notice?: string;
}

interface CloudSet {
  memory: { files: MemFile[] } | null;
  /** "get" 是在读；文件名是在存或删那一条 */
  memBusy: string;
  plugins: PluginsState | null;
  /** "list" 是在查；插件 id 是在装或移除那一个 */
  plugBusy: string;
  plugQ: string;
  cloudBusy: boolean;
  acctBusy: boolean;
  /** 登录页给的代码（输入框里的） */
  code: string;
  /** 这一页的出错（服务器的原话，能翻就翻） */
  error: string;
}

export const useCloudSet = create<CloudSet>(() => ({
  memory: null,
  memBusy: "",
  plugins: null,
  plugBusy: "",
  plugQ: "",
  cloudBusy: false,
  acctBusy: false,
  code: "",
  error: "",
}));

const set = useCloudSet.setState;
const get = useCloudSet.getState;

/** 服务器的英文原话翻成中文（server-text.ts）。老的 iframe 里能拿到原版自己的表，它认得的就用它的 */
export function serverText(t: string): string {
  try {
    const f = (window.parent as any)?.serverText;
    if (typeof f === "function" && window.parent !== window) {
      const v = String(f(t));
      if (v !== t) return v;
    }
  } catch {
    /* */
  }
  return translateServerText(t);
}

function send(msg: Record<string, unknown>) {
  control(msg).catch((e) => fail(e instanceof Error ? e.message : String(e)));
}

function fail(text: string) {
  failPendingMemorySave();
  set((s) => ({
    error: text,
    cloudBusy: false,
    acctBusy: false,
    plugBusy: "",
    memBusy: "",
    memory: s.memBusy && !s.memory ? { files: [] } : s.memory,
  }));
}

// ---- 容器 ----
export function getCloud() {
  set({ cloudBusy: true, error: "" });
  send({ t: "cloud_get" });
}

// ---- Claude 登录 ----
/** 开始登录（新链接会替换旧的：旧链接的代码会被拒） */
export function startLogin(clearLink: () => void) {
  clearLink();
  set({ acctBusy: true, error: "", code: "" });
  send({ t: "account_login" });
}
export function submitCode(code: string) {
  const c = code.trim();
  if (!c) return;
  set({ acctBusy: true, error: "", code: "" });
  send({ t: "account_code", code: c });
}
export const TOKEN_RE = /^sk-ant-oat\d\d-[A-Za-z0-9_-]{20,480}$/;
/** 密钥只在点击时从输入框读一次，发出去就不留 */
export function submitToken(raw: string): boolean {
  const v = raw.trim();
  if (!TOKEN_RE.test(v)) {
    set({ error: "这不像是登录密钥（应以 sk-ant-oat 开头）。" });
    return false;
  }
  set({ acctBusy: true, error: "" });
  send({ t: "account_token", token: v });
  return true;
}
export function logout() {
  set({ acctBusy: true, error: "" });
  send({ t: "account_logout" });
}

// 等登录时回到窗口：剪贴板里是登录页「复制代码」复制的代码，就直接交上去（原版 app.js:719）。
let codeTaken = "";
let focusOn = false;
export function watchClipboardCode(account: () => any) {
  if (focusOn) return;
  focusOn = true;
  window.addEventListener("focus", async () => {
    const a = account();
    if (!a?.login_url || get().acctBusy) return;
    const c = await transport.invoke<string | null>("clipboard_code").catch(() => null);
    if (!c || c === codeTaken || !account()?.login_url) return;
    codeTaken = c;
    set({ acctBusy: true, error: "", code: "" });
    send({ t: "account_code", code: c });
  });
}

// ---- 记忆 ----
export function getMemory() {
  if (get().memBusy === "get") return;
  set({ memBusy: "get" });
  send({ t: "memory_get" });
}
/** 发出去还没回执的记忆保存：回执到了（设置页关着也算）就清草稿，失败、断线、换账号就不再等 */
let pendingMemorySave: { key: string; project: string; name: string } | null = null;
function failPendingMemorySave() {
  if (pendingMemorySave) saveFailed(pendingMemorySave.key);
  pendingMemorySave = null;
}
export function saveMemory(f: MemFile, text: string, account: string) {
  failPendingMemorySave();
  const key = `${account}::mem::${f.project}/${f.name}`;
  savingDraft(key, text);
  pendingMemorySave = { key, project: f.project, name: f.name };
  set({ memBusy: f.name, error: "" });
  send({ t: "memory_set", project: f.project, name: f.name, text });
}
export function deleteMemory(f: MemFile) {
  set({ memBusy: f.name, error: "" });
  send({ t: "memory_set", project: f.project, name: f.name, text: null });
}
/** 记忆在哪个项目：Claude Code 把路径里的 / 换成了 - */
export const memProject = (p: string) => p.replace(/^-/, "/").replace(/-/g, "/");

// ---- 插件 ----
export function getPlugins(q = get().plugQ) {
  set((s) => ({
    plugQ: q,
    plugBusy: "list",
    error: "",
    plugins: s.plugins ? { ...s.plugins, notice: "" } : s.plugins,
  }));
  send({ t: "plugins_get", q });
}
export function changePlugin(kind: "plugin_install" | "plugin_remove", id: string) {
  set((s) => ({ plugBusy: id, error: "", plugins: s.plugins ? { ...s.plugins, notice: "" } : s.plugins }));
  send({ t: kind, id });
}

// ---- 收消息（store.ts 的 onChat 调） ----
/** memory / plugins 由这里收下（返回 true）；cloud / account 只放开忙碌状态，store 照常存 */
function onMemoryMsg(v: any) {
  const next = v.state || { files: [] };
  const p = pendingMemorySave;
  const matched = p && next.files?.find((file: MemFile) => file.project === p.project && file.name === p.name);
  if (p && matched) {
    settleDraft(p.key, matched.text);
    pendingMemorySave = null;
  }
  set({ memory: next, memBusy: "" });
}

export function onSettingsMsg(v: any): boolean {
  if (v.t === "memory") {
    onMemoryMsg(v);
    return true;
  }
  if (v.t === "plugins") {
    const p = v.state || {};
    set({
      plugins: {
        installed: p.installed || [],
        recommended: p.recommended || [],
        found: p.found || [],
        total: p.total,
        notice: p.notice || "",
      },
      plugBusy: "",
    });
    return true;
  }
  if (v.t === "cloud") {
    if (get().cloudBusy) set({ cloudBusy: false });
    return false;
  }
  if (v.t === "account") {
    if (get().acctBusy) set({ acctBusy: false });
    return false;
  }
  return false;
}

const SIGN_IN_OVER =
  /did not accept this code|no sign-in is waiting|sign-in ended without a token|did not show a link|could not read it|sign-in failed|did not finish|does not say it is signed in/;

/**
 * 没有会话的出错。返回：handled 这一页显示了（不再弹到对话里）；clearLink 登录链接作废了。
 * 不管显示在哪，各个按钮都放开（原版 app.js:3131）。
 */
export function onSettingsError(text: string, account: any, here: boolean): { handled: boolean; clearLink: boolean } {
  if (account?.login_url && SIGN_IN_OVER.test(text)) {
    set({ error: serverText(text), code: "", acctBusy: false });
    return { handled: true, clearLink: true };
  }
  const s = get();
  const busy = s.cloudBusy || s.acctBusy || !!s.plugBusy || !!s.memBusy;
  fail(here || busy ? serverText(text) : s.error);
  return { handled: here, clearLink: false };
}

/** 断线：发出去的不会再有回答了，按钮都放开 */
export function offlineCloudSet() {
  failPendingMemorySave();
  set({ cloudBusy: false, acctBusy: false, plugBusy: "", memBusy: "" });
}

/** 换账号：这些都是上一个账号的 */
export function resetCloudSet() {
  failPendingMemorySave();
  set({
    memory: null,
    memBusy: "",
    plugins: null,
    plugBusy: "",
    plugQ: "",
    cloudBusy: false,
    acctBusy: false,
    code: "",
    error: "",
  });
}
