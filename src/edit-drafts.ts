// 编辑框的内存草稿（前端查漏 F2a）：切页签、关设置、切账号回来接着改。纯内存，不写磁盘、不进日志
// （MCP 配置里有密钥，所以不用会写 localStorage 的 useDrafts）。
// 键：账号相关的带账号前缀（`${account}::inst`），项目资料、本机扩展不带（本来就跨账号共用）。
import { useEffect } from "react";
import { create } from "zustand";

interface Entry {
  value: unknown;
  /** 起稿时服务器上的值：服务器后来变了就提示一句 */
  base: unknown;
  /** 发出去还没确认的保存：服务器值追上它才算存好 */
  saving?: unknown;
}
const useEditDrafts = create<Record<string, Entry>>(() => ({}));
const entryOf = (key: string): Entry | undefined => useEditDrafts.getState()[key];

type Equal<T> = (a: T, b: T) => boolean;
const same = (a: unknown, b: unknown) => Object.is(a, b);

/** 新值，或按当前值（有草稿是草稿，没有是服务器上的）算出新值：异步回来再改时不拿旧闭包盖掉刚打的字 */
export type DraftUpdate<T> = T | ((prev: T | null) => T);

/** 写草稿。改得和服务器上一样就不算草稿了；正在保存时留着，等回执再说 */
export function putDraft<T>(key: string, update: DraftUpdate<T>, server: T | null, equal: Equal<T> = same) {
  const old = entryOf(key);
  const v = typeof update === "function" ? (update as (prev: T | null) => T)(old ? (old.value as T) : server) : update;
  if (old?.saving === undefined && server !== null && equal(v, server)) return discardDraft(key);
  useEditDrafts.setState({ [key]: { ...old, value: v, base: old ? old.base : server } });
}

export function discardDraft(key: string) {
  if (!entryOf(key)) return;
  useEditDrafts.setState((s) => Object.fromEntries(Object.entries(s).filter(([k]) => k !== key)), true);
}

/** 发出保存 */
export function savingDraft(key: string, v: unknown) {
  const old = entryOf(key);
  if (old) useEditDrafts.setState({ [key]: { ...old, saving: v } });
}
/** 保存没成：不再等回执 */
export function saveFailed(key: string) {
  const old = entryOf(key);
  if (old?.saving !== undefined) useEditDrafts.setState({ [key]: { ...old, saving: undefined } });
}

/** 服务器确认存进去的是 v：草稿就是 v 就清掉；存完又接着改了的留着，起稿基线换成 v */
export function savedDraft<T>(key: string, v: T, equal: Equal<T> = same) {
  const old = entryOf(key);
  if (!old) return;
  if (equal(old.value as T, v)) discardDraft(key);
  else useEditDrafts.setState({ [key]: { value: old.value, base: v } });
}

/** 服务器上的值到了（回执、重读、别处改的）：追上了正在存的就算存好；没在存、和草稿一样就清掉 */
export function settleDraft<T>(key: string, server: T, equal: Equal<T> = same) {
  const old = entryOf(key);
  if (!old) return;
  if (old.saving !== undefined) {
    if (equal(old.saving as T, server)) savedDraft(key, server, equal);
  } else if (equal(old.value as T, server)) discardDraft(key);
}

/** 删对话时清掉那个对话的草稿（键里带 `::${session}::`） */
export function forgetDraftSession(session: string) {
  const mark = `::${session}::`;
  const s = useEditDrafts.getState();
  if (!Object.keys(s).some((k) => k.includes(mark))) return;
  useEditDrafts.setState(Object.fromEntries(Object.entries(s).filter(([k]) => !k.includes(mark))), true);
}

/** 有没有以 prefix 开头的草稿：设置、项目资料页的页签上加个点 */
export const useHasDraft = (prefix: string | null) =>
  useEditDrafts((s) => prefix !== null && Object.keys(s).some((k) => k.startsWith(prefix)));

/** 当前草稿值（异步回调里看草稿还是不是发起时那份） */
export const draftValue = (key: string) => entryOf(key)?.value;

export interface EditDraft<T> {
  /** 有草稿就是草稿，没有就是服务器上的 */
  value: T | null;
  /** 有草稿，且和服务器上的不同 */
  dirty: boolean;
  /** 有草稿，且服务器上的和起稿时不同 */
  serverChanged: boolean;
  set(v: DraftUpdate<T>): void;
  discard(): void;
  saving(v: T): void;
  saveFailed(): void;
  saved(v: T): void;
}

/** key 是 null 时不读不写（数据还没到） */
export function useEditDraft<T>(key: string | null, server: T | null, equal: Equal<T> = same): EditDraft<T> {
  const entry = useEditDrafts((s) => (key ? s[key] : undefined));
  // 服务器值变了（重读、别处改的、保存落地）：追平草稿就清掉。equal 要传模块级的稳定函数
  useEffect(() => {
    if (key && server !== null) settleDraft(key, server, equal);
  }, [key, server, equal]);
  const value = entry ? (entry.value as T) : server;
  const base = entry?.base as T | null | undefined;
  return {
    value,
    dirty: !!entry && (server === null || !equal(entry.value as T, server)),
    serverChanged: !!entry && server !== null && base != null && !equal(base, server),
    set: (v) => key && putDraft(key, v, server, equal),
    discard: () => key && discardDraft(key),
    saving: (v) => key && savingDraft(key, v),
    saveFailed: () => key && saveFailed(key),
    saved: (v) => key && savedDraft(key, v, equal),
  };
}
