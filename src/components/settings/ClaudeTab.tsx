import { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useC2 } from "../../store";
import { SettingRow } from "./SettingRow";

// ---- 3. Claude Code 服务器端设置（照 c2-frontend/app.js:2490-2530） ----
interface CCField {
  key: string;
  kind: "toggle" | "choice" | "text";
  title: string;
  detail: string;
  options?: [string, string][];
  unset?: string;
  placeholder?: string;
  toNum?: boolean;
  isList?: boolean;
}

const CC_GROUPS: { name: string; fields: CCField[] }[] = [
  {
    name: "上下文与压缩",
    fields: [
      {
        key: "autoCompactEnabled",
        kind: "toggle",
        title: "自动压缩上下文",
        detail: "快满时自动把较早的对话浓缩成摘要",
      },
      {
        key: "autoCompactWindow",
        kind: "choice",
        title: "自动压缩阈值",
        detail: "到阈值前约 33k 就压缩，选 300k 就是约 267k。按账号分开存",
        unset: "默认（约 150k）",
        toNum: true,
        options: [100000, 200000, 300000, 400000, 500000, 750000, 1000000].map((v) => [String(v), `${v / 1000}k`]),
      },
      {
        key: "precomputeCompactionEnabled",
        kind: "toggle",
        title: "提前准备压缩摘要",
        detail: "后台提前算好摘要，真正压缩时少等",
      },
      { key: "autoMemoryEnabled", kind: "toggle", title: "自动记忆", detail: "允许读写自动记忆目录" },
      { key: "autoDreamEnabled", kind: "toggle", title: "后台整理记忆", detail: "空闲时在后台归并整理记忆" },
    ],
  },
  {
    name: "模型与额度",
    fields: [
      { key: "alwaysThinkingEnabled", kind: "toggle", title: "扩展思考", detail: "关闭后模型不再进行扩展思考" },
      {
        key: "showThinkingSummaries",
        kind: "toggle",
        title: "显示思考过程",
        detail: "在对话里展示思考摘要（默认开启）",
      },
      {
        key: "fallbackModel",
        kind: "text",
        title: "备用模型",
        detail: "主模型过载时依次改用，逗号分隔（最多 5 个）",
        placeholder: "例如 sonnet, haiku",
        isList: true,
      },
      {
        key: "autoContinueAtUsageLimit",
        kind: "toggle",
        title: "额度用尽后自动继续",
        detail: "触顶时等待重置并自动接着做",
      },
      {
        key: "switchModelsOnFlag",
        kind: "toggle",
        title: "触发安全拦截时换模型",
        detail: "消息被拦截时自动换其他模型继续",
      },
      {
        key: "promptCacheTtl",
        kind: "choice",
        title: "提示缓存时长",
        detail: "主对话提示缓存保留时间",
        unset: "默认（自动）",
        options: [
          ["5m", "5 分钟"],
          ["1h", "1 小时"],
        ],
      },
      {
        key: "subagentPromptCacheTtl",
        kind: "choice",
        title: "子任务缓存时长",
        detail: "子任务请求的提示缓存时长",
        unset: "默认（自动）",
        options: [
          ["5m", "5 分钟"],
          ["1h", "1 小时"],
        ],
      },
    ],
  },
  {
    name: "行为与 Git",
    fields: [
      {
        key: "language",
        kind: "text",
        title: "回复语言",
        detail: "例如 chinese、japanese；留空由 Claude Code 决定",
        placeholder: "留空默认",
      },
      {
        key: "bashOutputMaxChars",
        kind: "choice",
        title: "命令输出上限",
        detail: "单条命令传给 Claude 的字符上限",
        unset: "默认（16K）",
        toNum: true,
        options: [10000, 30000, 60000, 100000, 128000].map((v) => [String(v), `${v / 1000}K 字符`]),
      },
      { key: "toolSearch", kind: "toggle", title: "工具搜索", detail: "按需检索工具说明" },
      {
        key: "attribution",
        kind: "choice",
        title: "提交与 PR 署名",
        detail: "Claude Code 默认在 commit 和 PR 里加署名",
        unset: "默认（加署名）",
        options: [["false", "不加署名"]],
      },
      {
        key: "includeGitInstructions",
        kind: "toggle",
        title: "内置 Git 流程说明",
        detail: "系统提示词里附带的提交与开 PR 规范",
      },
    ],
  },
];

export function ClaudeTab() {
  const { ccValues, ccSaving, status } = useC2(
    useShallow((s) => ({ ccValues: s.ccValues, ccSaving: s.ccSaving, status: s.status })),
  );
  const { fetchCCSettings, saveCCSettings } = useC2.getState();
  const [typed, setTyped] = useState<Record<string, string>>({});

  // 每次打开、每次重新连上都重读：值在服务器上，官方客户端或另一台电脑也会改；切账号后要等连上才读得到
  useEffect(() => {
    if (!status || status === "online") fetchCCSettings();
  }, [status, fetchCCSettings]);

  if (status && status !== "online")
    return (
      <div className="set-pane">
        <p className="p-empty">当前未在线，连上服务器后才能读写 Claude Code 设置。</p>
      </div>
    );
  if (!ccValues)
    return (
      <div className="set-pane">
        <p className="p-empty">正在读取服务器上的 Claude Code 设置…</p>
      </div>
    );

  return (
    <div className="set-pane">
      {CC_GROUPS.map((g) => (
        <div key={g.name}>
          <h3>{g.name}</h3>
          {g.fields.map((f) => {
            const v = ccValues[f.key];
            if (f.kind === "text") {
              const display = typed[f.key] ?? (Array.isArray(v) ? v.join(", ") : String(v || ""));
              return (
                <SettingRow key={f.key} title={f.title} desc={f.detail}>
                  <input
                    type="text"
                    className="set-input"
                    disabled={ccSaving}
                    placeholder={f.placeholder || ""}
                    value={display}
                    onChange={(e) => setTyped((m) => ({ ...m, [f.key]: e.target.value }))}
                    onBlur={() => {
                      if (!(f.key in typed)) return;
                      const raw = typed[f.key].trim();
                      setTyped((m) => {
                        const n = { ...m };
                        delete n[f.key];
                        return n;
                      });
                      const val = f.isList
                        ? raw
                          ? raw
                              .split(/[,，\s]+/)
                              .filter(Boolean)
                              .slice(0, 5)
                          : null
                        : raw || null;
                      saveCCSettings({ [f.key]: val });
                    }}
                  />
                </SettingRow>
              );
            }
            const opts: [string, string][] = [
              ["", f.unset || "默认"],
              ...(f.kind === "toggle"
                ? ([
                    ["true", "开启"],
                    ["false", "关闭"],
                  ] as [string, string][])
                : f.options || []),
            ];
            const cur = v === null || v === undefined ? "" : String(v);
            return (
              <SettingRow key={f.key} title={f.title} desc={f.detail}>
                <select
                  className="set-sel"
                  disabled={ccSaving}
                  value={cur}
                  onChange={(e) => {
                    const s = e.target.value;
                    const val =
                      s === ""
                        ? null
                        : f.kind === "toggle"
                          ? s === "true"
                          : f.toNum
                            ? Number(s)
                            : s === "false"
                              ? false
                              : s;
                    saveCCSettings({ [f.key]: val });
                  }}
                >
                  {opts.map(([ov, label]) => (
                    <option key={ov} value={ov}>
                      {label}
                    </option>
                  ))}
                </select>
              </SettingRow>
            );
          })}
        </div>
      ))}
    </div>
  );
}
