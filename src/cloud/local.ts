import { readParentPrefs, writeParentPrefs } from "../bridge";

/** 原版的自动移动现在开着没有（autoMove 不是 false 就算开）。拿不到原版 prefs 时返回 null。 */
export function autoMoveOn(): boolean | null {
  const p = readParentPrefs();
  return p ? p.autoMove !== false : null;
}

/** 搬对话的是原版窗口，只认它自己存的设置，写不进去（返回 false）就只能到它的窗口里改。 */
export const setAutoMove = (on: boolean): Promise<boolean> => writeParentPrefs({ autoMove: on });

/** 最近用过的几个对话一直留在云端，不自动移走（内置核心才有，官方窗口不认这一项） */
export const KEEP_RECENT = 20,
  KEEP_MAX = 100;
const clampKeep = (n: unknown) => {
  const v = Math.round(Number(n));
  return Number.isFinite(v) && n !== null && n !== "" ? Math.max(0, Math.min(KEEP_MAX, v)) : KEEP_RECENT;
};
export const keepRecent = (): number => clampKeep(readParentPrefs()?.keepRecent);
export const setKeepRecent = (n: unknown): Promise<boolean> => writeParentPrefs({ keepRecent: clampKeep(n) });
