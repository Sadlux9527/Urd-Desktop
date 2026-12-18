// 会话导出格式化（照 c2-frontend/export.js）：Markdown、独立 HTML、完整 JSONL 转 Markdown。
import type { Session } from "./store";
import { said } from "./timeline";
import { serverText } from "./cloud/settings";

export interface RawEvent {
  id?: number;
  at?: number;
  kind: string;
  text: string;
}

const escHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function safeFileName(title: string) {
  return (
    title
      .replace(/[\\/:*?"<>|\n\r\t]+/g, " ")
      .trim()
      .slice(0, 80) || "conversation"
  );
}

function toolOneLine(raw: string): string {
  try {
    const v = JSON.parse(raw);
    const name = v.name || "tool";
    const inp = v.input || {};
    const arg =
      inp.command || inp.file_path || inp.path || inp.pattern || inp.query || inp.url || inp.description || "";
    return arg ? `${name} ${String(arg).replace(/\s+/g, " ").slice(0, 120)}` : name;
  } catch {
    return raw.slice(0, 120);
  }
}

const jsonOf = (text: string): any => {
  try {
    return JSON.parse(text) || {};
  } catch {
    return {};
  }
};

export function exportToMarkdown(title: string, conv: Partial<Session>, events: RawEvent[]): string {
  const when = (s: number) => new Date(s * 1000).toLocaleString();
  const code = (s: string) => {
    const t = s.replace(/\s+/g, " ");
    return t.includes("`") ? `\`\` ${t} \`\`` : `\`${t}\``;
  };
  const out = [`# ${title}`, ""];
  const meta = [conv.folder ? `项目：${conv.folder}` : "", `导出时间：${when(Date.now() / 1000)}`].filter(Boolean);
  out.push(`> ${meta.join(" · ")}`, "");

  // 谁在说：user、claude，或者在对话里 @ 点名的其他助手的名字
  let who: string | null = null;
  const head = (w: string, at?: number) => {
    if (who === w) return;
    who = w;
    out.push(`## ${w === "user" ? "你" : w === "claude" ? "Claude" : w}${at ? ` · ${when(at)}` : ""}`, "");
  };

  for (const r of events) {
    switch (r.kind) {
      case "user":
        head("user", r.at);
        out.push(r.text, "");
        break;
      case "attach":
        head("user", r.at);
        out.push(`_（附带 ${r.text}）_`, "");
        break;
      case "text":
      case "delta":
        head("claude", r.at);
        out.push(r.text, "");
        break;
      case "tool_call":
        head("claude", r.at);
        out.push(`- 工具：${code(toolOneLine(r.text))}`, "");
        break;
      case "step": {
        // C2 Cloud：云端容器里的一步，标题就是一行说明
        const v = jsonOf(r.text);
        head("claude", r.at);
        out.push(`- 工具：${code(String(v.title || v.name || "tool").slice(0, 200))}`, "");
        break;
      }
      case "step_done": {
        const v = jsonOf(r.text);
        if (v.error) out.push(`  - 错误：${code(String(v.summary || v.text || "失败").slice(0, 300))}`, "");
        break;
      }
      case "file": {
        const v = jsonOf(r.text);
        head("claude", r.at);
        out.push(`_（交付文件：${v.name || v.path || ""}${v.note ? `，${v.note}` : ""}）_`, "");
        break;
      }
      case "tool_error":
        out.push(`  - 错误：${code(r.text.slice(0, 300))}`, "");
        break;
      case "guest": {
        // @ 点名的其他助手：只导出它的回答，「正在回答」不写
        const v = jsonOf(r.text);
        const name = String(v.name || v.agent || "其他助手");
        if (v.state === "done") {
          head(name, r.at);
          out.push(String(v.text || ""), "");
        } else if (v.state === "failed") {
          head(name, r.at);
          out.push(`_（${name} 没能回答：${serverText(v.error) || "原因不明"}）_`, "");
        }
        break;
      }
      case "question": {
        try {
          const v = JSON.parse(r.text);
          head("claude", r.at);
          for (const q of v.questions || []) {
            out.push(`**提问：** ${q.question}`, "");
            for (const o of q.options || []) out.push(`- ${o.label}${o.description ? ` — ${o.description}` : ""}`);
            out.push("");
          }
        } catch {
          /* ignore */
        }
        break;
      }
      case "plan": {
        try {
          const v = JSON.parse(r.text);
          head("claude", r.at);
          if (v.plan) out.push("### 计划", "", String(v.plan), "");
        } catch {
          /* ignore */
        }
        break;
      }
      case "approve": {
        const v = jsonOf(r.text);
        head("claude", r.at);
        out.push(`**想执行：** ${code(String(v.title || v.command || "一个操作").slice(0, 300))}`, "");
        break;
      }
      case "answer":
        head("user", r.at);
        out.push(said(jsonOf(r.text)), "");
        break;
      case "compaction":
        out.push("---", "_上下文已压缩_", "");
        break;
      case "error":
      case "budget":
      case "locked":
        out.push(`> ⚠️ ${r.text}`, "");
        break;
      default:
        break;
    }
  }
  return out.join("\n");
}

export function exportToHtml(title: string, conv: Partial<Session>, events: RawEvent[]): string {
  const when = (s: number) => new Date(s * 1000).toLocaleString();
  const meta = [conv.folder ? `项目：${conv.folder}` : "", `导出时间：${when(Date.now() / 1000)}`].filter(Boolean);
  const blocks: string[] = [];
  for (const r of events) {
    if (r.kind === "user") {
      blocks.push(`<div class="m user">${escHtml(r.text)}${r.at ? `<time>${escHtml(when(r.at))}</time>` : ""}</div>`);
    } else if (r.kind === "text" || r.kind === "delta") {
      blocks.push(`<div class="m ai"><div class="prose">${escHtml(r.text)}</div></div>`);
    } else if (r.kind === "tool_call") {
      blocks.push(`<div class="step">🔧 ${escHtml(toolOneLine(r.text))}</div>`);
    } else if (r.kind === "step") {
      const v = jsonOf(r.text);
      blocks.push(`<div class="step">🔧 ${escHtml(String(v.title || v.name || "tool").slice(0, 200))}</div>`);
    } else if (r.kind === "file") {
      const v = jsonOf(r.text);
      blocks.push(`<div class="step">📄 ${escHtml([v.name || v.path, v.note].filter(Boolean).join(" · "))}</div>`);
    } else if (r.kind === "question") {
      for (const q of jsonOf(r.text).questions || []) {
        blocks.push(
          `<div class="m ai">${escHtml([`提问：${q.question}`, ...(q.options || []).map((o: any) => `- ${o.label}`)].join("\n"))}</div>`,
        );
      }
    } else if (r.kind === "plan") {
      blocks.push(`<div class="m ai">${escHtml(`计划\n${jsonOf(r.text).plan || ""}`)}</div>`);
    } else if (r.kind === "approve") {
      const v = jsonOf(r.text);
      blocks.push(
        `<div class="step">想执行：${escHtml(String(v.title || v.command || "一个操作").slice(0, 300))}</div>`,
      );
    } else if (r.kind === "answer") {
      blocks.push(`<div class="m user">${escHtml(said(jsonOf(r.text)))}</div>`);
    } else if (r.kind === "guest") {
      // @ 点名的助手：只导出回答和没答成，「正在回答」不写
      const v = jsonOf(r.text),
        name = String(v.name || v.agent || "其他助手");
      if (v.state === "done")
        blocks.push(
          `<div class="m ai"><b>${escHtml(name)}</b><div class="prose">${escHtml(String(v.text || ""))}</div></div>`,
        );
      else if (v.state === "failed")
        blocks.push(`<p class="sys err">⚠️ ${escHtml(`${name} 没能回答：${serverText(v.error) || "原因不明"}`)}</p>`);
    } else if (r.kind === "error" || r.kind === "budget") {
      blocks.push(`<p class="sys err">⚠️ ${escHtml(r.text)}</p>`);
    }
  }
  const css = `body{margin:0;background:#f8f7f4;color:#161616;font:15px/1.65 -apple-system,"PingFang SC","Segoe UI",sans-serif}
main{max-width:780px;margin:0 auto;padding:32px 24px 64px}h1{font-size:22px;margin:0 0 6px}.meta{color:#70686a;font-size:13px;margin:0 0 24px}
.m{margin:14px 0;white-space:pre-wrap;word-break:break-word}.m.user{background:#efede8;border-radius:16px;padding:10px 16px;margin-left:16%}
.m.user time{display:block;font-size:11px;color:#8a8284;margin-top:4px}.step{font-size:12.5px;color:#70686a;font-family:ui-monospace,Menlo,monospace;margin:4px 0}
.sys.err{color:#af514d;font-size:13px}@media(prefers-color-scheme:dark){body{background:#191919;color:#fdfdfd}.m.user{background:#2a2926}.meta,.step{color:#9a9591}}`;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escHtml(title)}</title><style>${css}</style></head><body><main><h1>${escHtml(title)}</h1><p class="meta">${escHtml(meta.join(" · "))}</p>${blocks.join("\n")}</main></body></html>`;
}

export function fullTranscriptToMarkdown(title: string, conv: Partial<Session>, jsonl: string): string {
  const when = (s: number) => new Date(s * 1000).toLocaleString();
  const fence = (s: string, lang = "") => {
    let f = "```";
    while (s.includes(f)) f += "`";
    return `${f}${lang}\n${s}\n${f}`;
  };
  const meta = [
    conv.folder ? `项目：${conv.folder}` : "",
    `导出时间：${when(Date.now() / 1000)}`,
    "完整记录（含思考与工具详情）",
  ].filter(Boolean);
  const out = [`# ${title}`, "", `> ${meta.join(" · ")}`, ""];
  for (const line of jsonl.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let rec: any;
    try {
      rec = JSON.parse(trimmed);
    } catch {
      continue;
    }
    const role = rec.type || rec.message?.role;
    const content = rec.message?.content;
    if (role === "user") {
      if (typeof content === "string") out.push("## 你", "", content, "");
      else if (Array.isArray(content)) {
        for (const b of content) {
          if (b.type === "text" && b.text) out.push("## 你", "", b.text, "");
          else if (b.type === "tool_result") {
            const body = typeof b.content === "string" ? b.content : JSON.stringify(b.content, null, 2);
            out.push(
              `<details><summary>工具结果${b.is_error ? "（错误）" : ""}</summary>\n\n${fence(body.slice(0, 6000))}\n\n</details>`,
              "",
            );
          }
        }
      }
    } else if (role === "assistant" && Array.isArray(content)) {
      for (const b of content) {
        if (b.type === "thinking" && b.thinking) {
          out.push(`<details><summary>思考过程</summary>\n\n${b.thinking}\n\n</details>`, "");
        } else if (b.type === "text" && b.text) {
          out.push("## Claude", "", b.text, "");
        } else if (b.type === "tool_use") {
          out.push(
            `<details><summary>工具调用：${escHtml(b.name || "tool")}</summary>\n\n${fence(JSON.stringify(b.input || {}, null, 2), "json")}\n\n</details>`,
            "",
          );
        }
      }
    }
  }
  return out.join("\n");
}
