// 每个 Claude 模型现在是哪一版（"Opus 5.6"），照服务器在 account 里给的 claude_models 显示（官方 0.1.64 的 modelNames）。
// 服务器换了更新的 Claude Code，名字跟着变，不用更新 Urd。记在本机，下次打开服务器还没答时先用着。
import { create } from "zustand";

type Names = Record<string, string>;
const KEY = "c2desk-claude-models";

const load = (): Names => {
  try {
    return JSON.parse(localStorage.getItem(KEY) || "{}");
  } catch {
    return {};
  }
};

/** 键是模型 id（opus、sonnet…）；没给的模型不在里面，显示系列名 */
export const useClaudeModels = create<Names>(load);

/** account 回来了。没带这一项就留着原来的；带了就整份换掉，不掺旧的 */
export function keepClaudeModels(names?: Names) {
  if (!names || !Object.keys(names).length) return;
  useClaudeModels.setState(names, true);
  try {
    localStorage.setItem(KEY, JSON.stringify(names));
  } catch {
    /* */
  }
}
