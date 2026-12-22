// 见 vitest.config.ts。加一张图：在 shots 里加一项，名字就是文件名。
import { chat, fake, history, push } from "../ui/mount";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { emit } from "@tauri-apps/api/event";
import App from "../../src/App";
import { saveHomePrefs } from "../../src/components/Home";
import { put, useDisk } from "../ui/disk";
import { docx, png, pptx, textPdf, xlsx } from "../ui/samples";
import { closeAllPopovers } from "../../src/components/ui";
import { useConn } from "../../src/core/conn";
import { writeCorePrefs } from "../../src/core/transport";
import { useAppUpdate } from "../../src/app-update";
import { useC2 } from "../../src/store";
import { useUiPrefs } from "../../src/ui-prefs";
import { applyTheme, loadTheme, updateTheme } from "../../src/theme";
import { projectSnapId } from "../../src/rewind";
import { useDrafts } from "../../src/drafts";
import { setDraft } from "../../src/file-save";
import { fetchAgents, pickNewAgent, pickReply, resetAgents, signIn } from "../../src/cloud/agents";
import { HANDOFF_PROMPT } from "../../src/cloud/handoff";

const now = Math.floor(Date.now() / 1000);
const F = "/Users/me/work/shop",
  G = "/Users/me/work/site";
const conv = (id: string, title: string, ago: number, folder: string, more: object = {}) => ({
  id,
  title,
  running: false,
  updated_at: now - ago,
  folder,
  on_computer: true,
  ...more,
});
const sessions = [
  conv("a", "首页加载慢，看看原因", 60, F, { running: true }),
  conv("b", '<c2-attachment name="修改说明-第二版.pptx" type="pptx" path="/Users/me/x.pptx">', 4000, F),
  conv("c", "/Users/me/work/shop/docs/接续提示词.md 你来接着做", 9000, F),
  conv("d", "订单导出功能", 90000, F),
  conv("e", "@电池组二维码标签方案.md 你觉得这个方案怎么样", 190000, G),
  conv("f", "网站改版排期", 390000, G),
];
const talk = [
  { kind: "user", text: "首页加载慢，看看原因" },
  { kind: "thinking", text: "先看入口文件" },
  { kind: "tool_call", text: 'fs_read({"path":"src/main.tsx"})' },
  { kind: "tool_result", text: "ok" },
  { kind: "tool_call", text: 'exec({"command":"pnpm build"})' },
  { kind: "tool_result", text: "ok" },
  {
    kind: "text",
    text: "首屏一次加载了 **2.3 MB** 脚本。\n\n| 文件 | 大小 |\n|---|---|\n| pdf.js | 1.2 MB |\n| xlsx | 0.8 MB |\n\n建议把这两个改成用到时再加载。",
  },
] as never;
const tree: Record<string, [string, boolean][]> = {
  "": [
    ["docs", true],
    ["public", true],
    ["src", true],
    [".gitignore", false],
    ["README.md", false],
    ["index.html", false],
    ["logo.png", false],
    ["package.json", false],
    ["vite.config.ts", false],
  ],
  src: [
    ["App.tsx", false],
    ["main.tsx", false],
    ["styles.css", false],
  ],
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const st = () => useC2.getState();
const usage = (h5: number, d7: number) =>
  push("c2ly-usage", {
    me: "me-a",
    quota: [
      { name: "five_hour", utilization: h5, resets_at: now + 9000 },
      { name: "seven_day", utilization: d7, resets_at: now + 400000 },
    ],
    today: { cost_usd: 3.2, requests: 41, input: 9e4, output: 4e4, cache_read: 4e6, cache_write: 3e5 },
    week: { cost_usd: 21, requests: 260, input: 6e5, output: 3e5, cache_read: 3e7, cache_write: 2e6 },
    month: { cost_usd: 74, requests: 930, input: 2e6, output: 1.1e6, cache_read: 1e8, cache_write: 7e6 },
  });
const talking = async () => {
  st().open("a");
  await history("a", talk);
};
const panel = (tab: string) => async () => {
  await talking();
  st().setPanel(true);
  st().setPanelTab(tab as never);
};
const settings = (tab: string) => () => st().openSettings(tab as never);

const shots: Record<string, () => unknown> = {
  home: () => {},
  search: () => st().openSearch("all"),
  chat: talking,
  "chat-find": async () => {
    await talking();
    await page.getByRole("combobox").click();
    await userEvent.keyboard("{Meta>}f{/Meta}");
    await page.getByRole("searchbox", { name: "在对话里查找" }).fill("首屏");
    await expect.poll(() => CSS.highlights?.has("chat-find-current")).toBe(true);
  },
  "quota-high": () => usage(91, 64),
  rail: () => page.getByRole("button", { name: "收起侧栏" }).first().click(),
  "set-acct-more": async () => {
    settings("account")();
    await page.getByRole("button", { name: "「乙」的更多操作" }).click();
  },
  narrow: async () => {
    await page.viewport(820, 820);
    await panel("files")();
  },
  split: async () => {
    await talking();
    st().openSplit("d");
    await history("d", talk);
  },
  /** 窗口窄，分屏不到 360px：藏目录标签，两个图标按钮不被挤掉 */
  "split-narrow": async () => {
    await page.viewport(820, 820);
    await shots.split();
  },
  "panel-none": async () => {
    await panel("files")();
    useC2.setState({ panelTabs: [] });
  },
  "panel-plus": async () => {
    await panel("files")();
    await page.getByRole("button", { name: "打开其他标签" }).click();
  },
  "panel-find": async () => {
    await panel("files")();
    await page.getByRole("searchbox", { name: "按文件名找" }).fill("a");
  },
  ...Object.fromEntries(
    ["changes", "files", "output", "terminal", "preview", "artifacts", "tasks", "details"].map((t) => [
      `panel-${t}`,
      panel(t),
    ]),
  ),
  ...Object.fromEntries(
    [
      "general",
      "appearance",
      "claude",
      "instructions",
      "mcp",
      "snippets",
      "schedules",
      "cloud",
      "plugins",
      "subscription",
      "account",
    ].map((t) => [`set-${t}`, settings(t)]),
  ),
};

/** 云端对话的预览页：认出两个在跑的端口 */
const cloudPorts = async () => {
  const asked = () => fake.sent.filter((m) => m.t === "shell_run"),
    before = asked().length;
  await chat({ t: "sessions", sessions: [...sessions, conv("cl", "云端网页", 30, "", { on_computer: false })] });
  st().open("cl");
  await history("cl", talk);
  st().setPanel(true);
  useC2.setState({ panelTabs: ["preview"], unseen: { changes: 120, output: 0 } });
  st().setPanelTab("preview");
  await expect.poll(() => asked().length).toBeGreaterThan(before);
  const { id } = asked().at(-1)!;
  await chat({
    t: "event",
    session: "",
    kind: "shell_done",
    text: JSON.stringify({ id, code: 0, out: "3000 200 0\n8123 200 0\n" }),
  });
  await page.getByRole("button", { name: "云端端口", exact: true }).click();
};
Object.assign(shots, {
  "preview-cloud": cloudPorts,
  "preview-cloud-narrow": async () => {
    await page.viewport(820, 820);
    await cloudPorts();
    st().setPanelWidth(300);
  },
});

/** 官方「其他助手」的对话：侧栏、顶栏、分屏标题带助手名，输入框里不给 Claude 的模型和强度 */
const otherAgent = async () => {
  await chat({
    t: "sessions",
    sessions: [
      ...sessions,
      conv("gx", "把结算页的金额对齐改成按小数点对齐，顺便看看移动端", 20, "", { on_computer: false, agent: "codex" }),
    ],
  });
  st().open("gx");
  await history("gx", talk);
  st().openSplit("a");
  await history("a", talk);
};
/** 别的对话交来的任务收在组末「子任务」行；两个做完没读，一个等你回答留在外面 */
const subtasks = async (unfold: boolean) => {
  const handed = (i: number, more: object = {}) =>
    conv(
      `h${i}`,
      i % 3
        ? "(A task handed to you by Claude, from another conversation o"
        : "(A review asked of you by Claude, from another conversation ",
      30 + i,
      F,
      { agent: i % 2 ? "codex" : "gemini", ...more },
    );
  await chat({
    t: "sessions",
    sessions: [
      ...sessions,
      ...Array.from({ length: 8 }, (_, i) => handed(i)),
      handed(9, { running: true, waiting: "question" }),
    ],
  });
  useC2.setState({ unreadSessions: { h1: true, h2: true } });
  if (unfold)
    await page
      .getByRole("button", { name: /^子任务（/ })
      .first()
      .click();
};
Object.assign(shots, {
  subtasks: () => subtasks(false),
  "subtasks-open": () => subtasks(true),
  "subtasks-720": async () => {
    await page.viewport(720, 820);
    await subtasks(true);
  },
});

/** 其他助手第二阶段：新对话选 ChatGPT（模型和强度换成它的）、设置页的登录、ChatGPT 一次性码、Gemini 粘贴授权码 */
const agentsNow = (codexIn: boolean, login?: object) =>
  chat({
    t: "agents",
    state: {
      on: true,
      agents: [
        {
          id: "codex",
          signed_in: codexIn,
          ...(login ? { login } : {}),
          models: {
            current: "gpt-6.2",
            options: [
              { value: "gpt-6.2", name: "GPT-6.2" },
              {
                value: "gpt-6.2-sol",
                name: "GPT-6.2 Sol（很长的模型名字看看会不会挤）",
                description: "适合跨文件的大改动",
              },
            ],
          },
          efforts: {
            current: "medium",
            options: [
              { value: "medium", name: "中等" },
              { value: "high", name: "深入" },
            ],
          },
        },
        { id: "gemini", signed_in: false },
      ],
    },
  });
const agentsCloud = async () => {
  resetAgents();
  await push("c2ly-usage", { me: "me-a", cloud: true });
  fetchAgents();
};
const agentNew = async () => {
  await agentsCloud();
  await agentsNow(true);
  pickNewAgent("codex");
  useC2.setState({ newPlace: "cloud" });
};
const agentLogin = (id: string, login: object) => async () => {
  await agentsCloud();
  settings("cloud")();
  await agentsNow(false);
  signIn(id);
  await agentsNow(false, id === "codex" ? login : undefined);
  if (id === "gemini")
    await chat({
      t: "agents",
      state: {
        on: true,
        agents: [
          { id: "codex", signed_in: false },
          { id: "gemini", signed_in: false, login },
        ],
      },
    });
};
/** 其他助手的额度：ChatGPT 的对话里侧栏换成它自己账号的 5 小时和本周；Gemini 两个模型组 */
const agentQuotaShot = (id: "codex" | "gemini") => async () => {
  await agentsCloud();
  const t = Math.floor(Date.now() / 1000);
  const windows =
    id === "codex"
      ? [
          { name: "five_hour", used_pct: 42, resets_at: t + 7200 },
          { name: "seven_day", used_pct: 88, resets_at: t + 3 * 86400 },
        ]
      : [
          { name: "five_hour", group: "Gemini 3 Pro", used_pct: 60, resets_at: t + 600 },
          { name: "seven_day", group: "Gemini 3 Pro", used_pct: 20, resets_at: t + 86400 },
          { name: "five_hour", group: "Gemini 3 Flash", used_pct: 5, resets_at: t - 60 },
        ];
  await chat({
    t: "agents",
    state: {
      on: true,
      agents: [{ id, signed_in: true, usage: { windows, at: t, ...(id === "codex" ? { plan: "plus" } : {}) } }],
    },
  });
  await chat({
    t: "sessions",
    sessions: [...sessions, conv("gq", "把结算页的金额对齐改成按小数点对齐", 20, "", { on_computer: true, agent: id })],
  });
  st().open("gq");
  await history("gq", talk);
};
Object.assign(shots, {
  "agent-quota-codex": agentQuotaShot("codex"),
  "agent-quota-gemini": agentQuotaShot("gemini"),
  "agent-new": agentNew,
  "agent-new-narrow": async () => {
    await page.viewport(720, 820);
    await agentNew();
  },
  "agent-new-menu": async () => {
    await agentNew();
    await page.getByTitle("新对话用 ChatGPT。点一下换助手。").click();
  },
  "agent-settings": async () => {
    await agentsCloud();
    settings("cloud")();
    await agentsNow(true);
  },
  "agent-login-codex": agentLogin("codex", {
    url: "https://auth.openai.com/codex/device",
    code: "K7QX-29MD",
    expires_at: now + 900,
  }),
  "agent-login-gemini": agentLogin("gemini", {
    url: "https://accounts.google.com/o/oauth2/auth?client_id=antigravity&scope=cloud-platform&redirect_uri=https%3A%2F%2Fcodeassist.google.com%2Fauthcode",
    paste: true,
    code: "",
    expires_at: now + 300,
  }),
});
/** 其他助手第三阶段：本机的 Claude 对话「换个助手接着做」，摘要写好后首页带着摘要、助手菜单已经打开 */
const agentHandoff = async () => {
  await agentsCloud();
  await agentsNow(true);
  st().open("d");
  await history("d", talk);
  await st().startHandoff("d", { pick: true });
  const say = (kind: string, text: string) => chat({ t: "event", session: "d", kind, text });
  await say("user", HANDOFF_PROMPT);
  await say(
    "text",
    "1) 目标：订单导出支持按月份筛选，导出 xlsx。\n2) 已完成：后端接口 `GET /orders/export?month=` 已加，前端按钮还没接。\n3) 文件：src/pages/Orders.tsx、server/routes/orders.ts。\n4) 下一步：接按钮，补一条导出 12 月数据的测试。\n5) 约束：不引入新的 xlsx 依赖。",
  );
  await say("status", "idle");
  await expect.element(page.getByRole("menuitemradio", { name: /^Gemini/ })).toBeVisible();
};
Object.assign(shots, {
  "agent-handoff": agentHandoff,
  "agent-handoff-narrow": async () => {
    await page.viewport(720, 820);
    await agentHandoff();
  },
});
/** 官方 0.1.63：Claude 的对话里 @ 点名 ChatGPT，一张答完、一张正在答，输入框旁选了「回答：Gemini」 */
const mention = async () => {
  await agentsCloud();
  await chat({
    t: "agents",
    state: {
      on: true,
      agents: [
        { id: "codex", signed_in: true },
        { id: "gemini", signed_in: true },
      ],
    },
  });
  st().open("a");
  await history("a", [
    ...talk,
    { kind: "user", text: "@ChatGPT 你也看看，有没有更省事的办法" },
    {
      kind: "guest",
      text: JSON.stringify({
        agent: "codex",
        name: "ChatGPT",
        state: "done",
        child: "g1",
        text: "可以先把 **pdf.js** 换成按需加载，xlsx 只在导出时再引入。改动只在两个文件里。",
      }),
    },
    { kind: "user", text: "@Gemini 你觉得呢" },
    { kind: "guest", text: JSON.stringify({ agent: "gemini", name: "Gemini", state: "running", child: "g2" }) },
  ] as never);
  pickReply("a", "gemini", "claude");
};
/** 官方 0.1.61：5 小时窗口重置时约用到多少、本周用得比时间快 */
const quotaPace = async () => {
  resetAgents();
  await push("c2ly-usage", {
    me: "me-a",
    forecast_pct: 72,
    quota: [
      { name: "five_hour", utilization: 41, resets_at: now + 9000 },
      { name: "seven_day", utilization: 78, resets_at: now + 3 * 86400 },
    ],
  });
  await talking();
};
Object.assign(shots, {
  "agent-mention": mention,
  "agent-mention-narrow": async () => {
    await page.viewport(720, 820);
    await mention();
  },
  "agent-mention-menu": async () => {
    await mention();
    await page.getByRole("button", { name: /^回答：/ }).click();
  },
  "quota-pace": quotaPace,
});
Object.assign(shots, {
  "agent-chat": otherAgent,
  "agent-chat-narrow": async () => {
    await page.viewport(820, 820);
    await otherAgent();
  },
  "agent-split": async () => {
    await otherAgent();
    st().closeSplit();
    await talking();
    st().openSplit("gx");
    await history("gx", talk);
  },
});

/** 定时任务：一条跑完能点开对话，一条出错 */
const runs = async () => {
  const at = Date.now() - 3600_000;
  await writeCorePrefs({
    schedules: [
      {
        id: "s1",
        n: "日报",
        v: "汇总昨天的提交，列出风险",
        folder: F,
        at: "09:00",
        days: "weekdays",
        on: true,
        last: "",
        run: { at, session: "b", state: "done" },
      },
      {
        id: "s2",
        n: "清理分支",
        v: "删掉已经合并的分支",
        at: "18:30",
        days: "daily",
        on: true,
        last: "",
        run: { at: at - 86_400_000, state: "error", note: "额度用完了，5 小时后恢复" },
      },
    ],
  });
  settings("schedules")();
};
Object.assign(shots, {
  "set-schedules-run": runs,
  "set-schedules-narrow": async () => {
    await page.viewport(720, 820);
    await runs();
  },
  "set-schedules-new": async () => {
    settings("schedules")();
    await page.getByRole("button", { name: "新建定时任务" }).click();
  },
});

/** 文件页里打开一个文件 */
const file = (rel: string, data: () => string | Uint8Array | Promise<Uint8Array>) => async () => {
  put(`${F}/${rel}`, await data());
  await talking();
  await st().openPanelFile(rel);
};
Object.assign(shots, {
  "file-pdf": async () => {
    await file("合同.pdf", () => textPdf(["Purchase contract", "Payment terms", "Signatures"]))();
    await vi.waitFor(() => expect(document.querySelector(".fv-page canvas")).toBeTruthy(), { timeout: 10_000 });
  },
  "file-docx": file("合同.docx", () => docx("采购合同", "三万元")),
  "file-xlsx": async () => {
    await file("账目.xlsx", () =>
      xlsx(
        {
          一月: [
            ["日期", "项目", "经手人", "金额"],
            ...Array.from({ length: 60 }, (_, i) => [
              `1月${(i % 31) + 1}日`,
              ["房租", "水电", "差旅，含酒店和高铁票", "打印纸"][i % 4],
              ["小王", "小李"][i % 2],
              120 + i * 37,
            ]),
            ["合计", "", "", 73290],
          ],
          二月: [["空"]],
        },
        { D62: "SUM(D2:D61)" },
      ),
    )();
    await page.getByRole("cell", { name: "73290" }).click();
  },
  "file-pptx": file("汇报.pptx", async () => pptx("季度汇报", "销量涨了两成", "这里停一下", await png(400, 220))),
  "file-img": file("海报.png", () => png(1600, 900)),
  "file-md": file(
    "说明.md",
    () =>
      "# 用法\n\n先装依赖，再启动：\n\n```sh\npnpm install\npnpm dev\n```\n\n- 端口是 **5198**\n- 改完会自动刷新\n\n| 命令 | 做什么 |\n|---|---|\n| `pnpm test` | 跑测试 |\n| `pnpm verify` | 提交前全跑一遍 |\n",
  ),
  "file-code": file(
    "src/cart.ts",
    () =>
      'import { price } from "./price";\n\n// 满 200 减 20\nexport function total(items: Item[]) {\n  const sum = items.reduce((n, i) => n + price(i) * i.count, 0);\n  return sum >= 200 ? sum - 20 : sum;\n}\n',
  ),
  "file-none": file("素材.zip", () => new Uint8Array(3_400_000)),
  /** 面板够宽：目录树在左边，文件在右边 */
  "file-side-wide": async () => {
    st().setPanelWidth(820);
    await shots["file-code"]();
  },
  /** 面板窄：从左边拉出目录树 */
  "file-side-drawer": async () => {
    await shots["file-code"]();
    await page.getByRole("button", { name: "打开文件列表" }).click();
  },
  /** 窄面板里编辑文件：顶栏按钮整组换行，冲突条的文字换行不挤掉按钮 */
  "file-edit-narrow": async () => {
    const code = 'import { price } from "./price";\n';
    setDraft(F, "src/cart.ts", { base: code, text: code + "// 改了一行\n" });
    await file("src/cart.ts", () => code)();
    st().setPanelWidth(300);
    const area = page.getByRole("textbox", { name: "编辑 src/cart.ts" });
    await expect.element(area).toBeVisible();
    put(`${F}/src/cart.ts`, "// 别处也改了\n");
    (page.getByRole("button", { name: "保存", exact: true }).element() as HTMLElement).click();
    await expect.element(page.getByRole("alert")).toBeVisible();
  },
});

/** 一轮改了哪些文件：假快照和假 git，对话 d 里一轮改了四个文件 */
const T = now - 7200;
const turnTalk = [
  { id: 1, at: T, kind: "user", text: "订单导出加上日期筛选" },
  { id: 2, at: T + 2, kind: "tool_call", text: 'fs_edit({"path":"src/export.ts"})' },
  { id: 3, at: T + 2, kind: "tool_result", text: "ok" },
  { id: 4, at: T + 3, kind: "tool_call", text: 'exec({"command":"pnpm test"})' },
  { id: 5, at: T + 3, kind: "tool_result", text: "ok" },
  { id: 6, at: T + 9, kind: "text", text: "加好了：导出前可以选起止日期，默认是最近 30 天。测试也补上了。" },
  { id: 7, at: T + 9, kind: "mark", text: "m1" },
] as never;
const turnGit: Record<string, string> = {
  "--name-status": "M\0src/export.ts\0A\0src/export.test.ts\0R088\0docs/导出.md\0docs/导出说明.md\0D\0src/old-csv.ts\0",
  "--numstat":
    "18\t4\tsrc/export.ts\0" +
    "42\t0\tsrc/export.test.ts\0" +
    "3\t1\t\0docs/导出.md\0docs/导出说明.md\0" +
    "0\t27\tsrc/old-csv.ts\0",
  "T1:src/export.ts": "export function exportOrders(orders: Order[]) {\n  return toCsv(orders);\n}\n",
  "T2:src/export.ts":
    "export function exportOrders(orders: Order[], range = lastDays(30)) {\n  const picked = orders.filter((o) => o.at >= range.from && o.at <= range.to);\n  return toCsv(picked);\n}\n",
};
const turnFiles = async () => {
  const base = fake.on.native;
  fake.on.native = (m: any) => {
    const a = m.args ?? m;
    if (m.op === "fs.stat" && a.path === F) return { path: F, realpath: F, exists: true, type: "dir" };
    if (m.op === "proc.run") {
      const how = a.args.find((x: string) => x in turnGit) ?? a.args.at(-1);
      return {
        code: how in turnGit ? 0 : 128,
        signal: 0,
        stdout: turnGit[how] ?? "",
        stderr: "",
        truncated: false,
        timedOut: false,
        ms: 1,
      };
    }
    return base(m);
  };
  put(
    `/data/snapshots/${projectSnapId(F)}.meta.json`,
    JSON.stringify({
      projectId: "p",
      snapshots: [
        {
          id: "s1",
          projectId: "p",
          folder: F,
          session: "d",
          atMs: T * 1000 - 300,
          kind: "turn",
          tree: "T1",
          commit: "c",
          afterTurnTree: "T2",
          afterTurnAtMs: (T + 10) * 1000,
          fileCount: 9,
          skippedLarge: [],
          skippedIgnoredCount: 0,
          skippedIgnoredSample: [],
          ms: 1,
          maxFileBytes: 1,
          turnMark: null,
        },
      ],
    }),
  );
  useC2.setState({ activities: [] });
  await push("c2ly-activity", {
    id: "e1",
    tool: "fs_edit",
    path: "src/export.ts",
    old: "a\n",
    new: "b\n",
    ok: true,
    at: (T + 2) * 1000,
    root: F,
    conv: "d",
  });
  useC2.setState({ turnRev: st().turnRev + 1 });
  st().open("d");
  await history("d", turnTalk);
  await page.getByRole("button", { name: /^改了 4 个文件/ }).click();
};
shots["turn-files"] = turnFiles;

/** 一轮里有一步失败：收起后的摘要上看得出来 */
const failedTalk = [
  { id: 1, at: T, kind: "user", text: "跑一下测试" },
  { id: 2, at: T + 2, kind: "tool_call", text: 'fs_read({"path":"src/export.ts"})' },
  { id: 3, at: T + 2, kind: "tool_result", text: "ok" },
  { id: 4, at: T + 3, kind: "tool_call", text: 'exec({"command":"pnpm test"})' },
  { id: 5, at: T + 5, kind: "tool_error", text: "exit 1\n2 条断言没过" },
  { id: 6, at: T + 9, kind: "text", text: "测试没过：有两条断言失败，我先看报错。" },
  { id: 7, at: T + 9, kind: "mark", text: "m1" },
] as never;
/** 回答中按了一次 Esc：停止按钮旁的提示 */
shots["stop-confirm"] = async () => {
  await talking();
  await page.getByRole("combobox").click();
  await userEvent.keyboard("{Escape}");
};
shots["steps-failed"] = async () => {
  st().open("d");
  await history("d", failedTalk);
};
/** 权限确认卡：强调色的「允许」挨着红字的「拒绝」 */
shots["consent"] = async () => {
  await talking();
  await push("c2ly-consent", { id: 9001, tool: "exec", summary: "rm -rf node_modules && pnpm install" });
  await expect.element(page.getByRole("button", { name: "允许", exact: true })).toBeVisible();
};
/** Claude 用鼠标键盘：顶上的「正在操控」条，下面一张要打字的确认卡（字里有换行） */
const desktopAsk = async () => {
  await talking();
  await push("c2ly-desktop", {
    tool: "desktop_type",
    what: 'type "请把第三季度的销售数据整理成表格，按华东、华南、华北分列，再加一列环比"',
  });
  await push("c2ly-consent", {
    id: 9002,
    tool: "desktop_type",
    summary: 'type "会议纪要：\n1. 下周三前交初稿\n2. 周五对一下数字"',
  });
  await expect.element(page.getByRole("button", { name: "10 分钟内都允许" })).toBeVisible();
};
shots["desktop-ask"] = desktopAsk;
shots["desktop-ask-narrow"] = async () => {
  await page.viewport(560, 820);
  await desktopAsk();
};
shots["desktop-set"] = async () => {
  settings("general")();
  await expect.element(page.getByRole("switch", { name: "让 Claude 使用鼠标和键盘" })).toBeVisible();
};
shots["desktop-set-win"] = async () => {
  Object.defineProperty(navigator, "platform", { configurable: true, value: "Win32" });
  await shots["desktop-set"]();
};
shots["desktop-set-narrow"] = async () => {
  await page.viewport(560, 820);
  await shots["desktop-set"]();
};
/** 有本机对话在跑时关窗口：退出前问一句 */
shots["exit-confirm"] = async () => {
  await talking();
  await emit("urd-exit-requested", "close");
  await expect.element(page.getByRole("dialog", { name: "退出 Urd？" })).toBeVisible();
};
/** 这一轮改过文件、留有快照：重跑前可以先把文件恢复回去 */
shots["rerun-files"] = async () => {
  const base = fake.on.native;
  fake.on.native = (m: any) => {
    const a = m.args ?? m;
    if (m.op === "fs.stat" && a.path === F) return { path: F, realpath: F, exists: true, type: "dir" };
    if (m.op === "fs.large") return { files: [] };
    if (m.op === "fs.usage") return { freeBytes: 4 * 1024 ** 3 };
    if (m.op === "proc.run")
      return {
        code: 0,
        stdout:
          a.args[0] === "write-tree"
            ? "T9"
            : a.args.includes("--name-status") && a.args.at(-2) === "T1"
              ? turnGit["--name-status"]
              : "",
        stderr: "",
        truncated: false,
      };
    return base(m);
  };
  const pid = projectSnapId(F);
  put(
    `/data/snapshots/${pid}.meta.json`,
    JSON.stringify({
      snapshots: [
        {
          id: "s1",
          projectId: pid,
          folder: F,
          session: "d",
          atMs: T * 1000 - 300,
          kind: "turn",
          tree: "T1",
          commit: "c",
          turnMark: "m0",
          skippedLarge: [],
          skippedIgnoredCount: 0,
          skippedIgnoredSample: [],
        },
      ],
    }),
  );
  useC2.setState({ activities: [] });
  st().open("d");
  await history("d", [{ id: 0, at: T - 100, kind: "mark", text: "m0" }, ...(turnTalk as never[])] as never);
  await page.getByRole("button", { name: "重跑这一轮" }).click();
  await expect.element(page.getByRole("dialog", { name: "重跑这一轮？" })).toBeVisible();
};
/** 选中最后一条回答里的一句：工具条浮在上面 */
const selectAnswer = async () => {
  await talking();
  await vi.waitFor(() =>
    expect([...document.querySelectorAll(".chat .m.ai .prose p")].at(-1)?.textContent).toContain("建议"),
  );
  const p = [...document.querySelectorAll(".chat .m.ai .prose p")].at(-1)!.firstChild as Text;
  const r = document.createRange();
  r.setStart(p, 0);
  r.setEnd(p, p.data.indexOf("用到时"));
  getSelection()!.removeAllRanges();
  getSelection()!.addRange(r);
  await expect.element(page.getByRole("toolbar", { name: "选中的文字" })).toBeVisible();
};
shots["select-bar"] = selectAnswer;
shots["quote-card"] = async () => {
  await selectAnswer();
  await page.getByRole("toolbar", { name: "选中的文字" }).getByRole("button", { name: "引用" }).click();
};
shots["panel-turn"] = async () => {
  await turnFiles();
  await page.getByRole("button", { name: /^src\/export.ts/ }).click();
  await vi.waitFor(() => expect(document.querySelector(".rpanel .p-diff")?.textContent).toContain("const picked"));
};

for (const [k, label] of [
  ["type", "文字"],
  ["home", "首页与动效"],
  ["side", "侧栏与品牌"],
  ["chat", "对话与输入"],
])
  shots[`set-look-${k}`] = async () => {
    settings("appearance")();
    await page.getByRole("radio", { name: label, exact: true }).click();
  };

shots["home-classic"] = () => {
  saveHomePrefs({ layout: "classic" });
};
shots["search-hit"] = async () => {
  st().openSearch("all");
  await page.getByPlaceholder("搜索", { exact: true }).fill("首页");
  await vi.waitFor(() => expect(st().filter).toBe("首页"));
  await chat({
    t: "chat_search_hits",
    q: "首页",
    hits: [{ session: sessions[0].id, snippet: "…把首页的输入框换成和对话页一样的细条…" }],
  });
};
shots["set-update"] = async () => {
  useAppUpdate.setState({ version: "0.5.0", skipped: "", busy: "", got: 0, total: 0, note: "", bad: false });
  st().openSettings("general", { title: "Urd 版本" });
  await expect
    .element(page.getByRole("dialog", { name: "设置中心" }).getByRole("button", { name: "更新并重启" }))
    .toBeVisible();
};
shots["set-snippets-edit"] = async () => {
  useC2.setState((s) => ({
    prefs: {
      ...s.prefs,
      snippets: [
        { n: "code-review", v: "请逐行审查这段改动，重点关注边界条件、错误处理与并发安全。" },
        { n: "release-notes", v: "按新功能、问题修复、注意事项整理本次发布说明。" },
      ],
    },
  }));
  settings("snippets")();
  const edit = page.getByRole("button", { name: "编辑", exact: true }).first();
  await edit.click();
  await userEvent.unhover(edit);
  await expect.element(page.getByRole("button", { name: "保存修改", exact: true })).toBeVisible();
};
shots["panel-changes-wrap"] = async () => {
  await panel("changes")();
  await push("c2ly-activity", {
    id: "wrap-1",
    tool: "fs_edit",
    path: "src/checkout.ts",
    ok: true,
    at: now * 1000,
    root: F,
    conv: "a",
    old: "const total = calc(items);",
    new: "const total = calculateDiscountedOrderTotalWithShippingAndTax(items, couponCode, shippingRegion, memberTier);",
  });
  const toggle = page.getByRole("button", { name: "自动换行", exact: true });
  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => !!document.querySelector(".p-diff.is-wrap")).toBe(true);
  await userEvent.unhover(toggle);
};
shots["search-settings"] = async () => {
  st().openSearch("all");
  await page.getByPlaceholder("搜索", { exact: true }).fill("天鹅");
  await expect.element(page.getByRole("option", { name: /天鹅位置/ })).toBeVisible();
};
shots["home-no-account"] = async () => {
  await writeCorePrefs({ active: "", connections: [], connected: false });
  useConn.setState({ running: false, why: "", busy: "", official: false });
  useC2.setState((s) => ({
    usage: null,
    status: "",
    member: "",
    prefs: { ...s.prefs, active: "", name: "", accounts: [] },
  }));
  await expect.element(page.getByRole("region", { name: "连接状态" }).getByText("还没有账号。")).toBeVisible();
};
for (const id of ["claude", "urd", "deepseek", "parchment", "forest", "dusk", "rose"]) {
  shots[`pal-${id}-home`] = () => {
    updateTheme({ palette: id });
  };
  shots[`pal-${id}-chat`] = async () => {
    updateTheme({ palette: id });
    await talking();
  };
}
for (const [tag, scale] of [
  ["min", 0.9],
  ["max", 1.2],
] as const) {
  shots[`scale-${tag}-home`] = () => {
    updateTheme({ fontScale: scale });
  };
  shots[`scale-${tag}-chat`] = async () => {
    updateTheme({ fontScale: scale });
    await talking();
  };
  shots[`scale-${tag}-set`] = () => {
    updateTheme({ fontScale: scale });
    settings("general")();
  };
  shots[`scale-${tag}-search`] = () => {
    updateTheme({ fontScale: scale });
    st().openSearch("all");
  };
  shots[`scale-${tag}-panel`] = async () => {
    updateTheme({ fontScale: scale });
    await panel("files")();
  };
}

// 对话宽度四档：宽表格、长代码、用户长消息
const wideTalk = [
  {
    kind: "user",
    text: "把订单导出改成按月份分文件，表头要和财务那边的模板一致，金额保留两位小数，导出完在页面上提示一下导出了几个文件。",
  },
  {
    kind: "text",
    text:
      "改好了。导出按月份拆成多个文件，每个文件的表头如下：\n\n| 订单号 | 下单时间 | 客户名称 | 商品名称 | 数量 | 单价 | 金额 | 支付方式 | 状态 | 备注 |\n|---|---|---|---|---|---|---|---|---|---|\n| 20261201001 | 2026-12-01 09:12 | 上海某某贸易有限公司 | 电池组 A 型 | 12 | 199.00 | 2388.00 | 对公转账 | 已发货 | 加急 |\n\n```ts\nexport async function exportByMonth(orders: Order[], dir: string): Promise<number> { const groups = groupBy(orders, (o) => o.createdAt.slice(0, 7)); for (const [month, list] of groups) await writeSheet(`${dir}/订单-${month}.xlsx`, list.map(toRow)); return groups.size; }\n```\n\n" +
      "导出完成后右上角会提示导出了几个文件，点提示可以打开所在文件夹。".repeat(4),
  },
] as never;
const widthTalk = async (w: "narrow" | "default" | "wide" | "full") => {
  useUiPrefs.getState().setChatWidth(w);
  st().open("f");
  await history("f", wideTalk);
};
for (const w of ["narrow", "default", "wide", "full"] as const) shots[`cw-${w}`] = () => widthTalk(w);
shots["cw-full-720"] = async () => {
  await page.viewport(720, 820);
  await widthTalk("full");
};
shots["cw-wide-720"] = async () => {
  await page.viewport(720, 820);
  await widthTalk("wide");
};
shots["cw-full-panel"] = async () => {
  await widthTalk("full");
  st().setPanel(true);
  st().setPanelTab("files");
};
shots["cw-full-split"] = async () => {
  await widthTalk("full");
  st().openSplit("d");
  await history("d", wideTalk);
};
shots["cw-wide-z85"] = async () => {
  updateTheme({ zoom: 0.85 });
  await widthTalk("wide");
};
shots["cw-full-z125"] = async () => {
  updateTheme({ zoom: 1.25 });
  await widthTalk("full");
};

// 分叉：按钮、输入框上方的提示条、新对话里的说明
const markedTalk = [
  { kind: "user", text: "首页加载慢，看看原因" },
  { kind: "text", text: "首屏一次加载了 2.3 MB 脚本，建议把 pdf.js 和 xlsx 改成用到时再加载。" },
  { kind: "mark", text: "m1" },
  { kind: "user", text: "先改 pdf.js" },
  { kind: "text", text: "改好了，首屏脚本降到 1.1 MB。" },
  { kind: "mark", text: "m2" },
] as never;
shots["fork-bar"] = async () => {
  st().open("d");
  await history("d", markedTalk);
  await page.getByRole("button", { name: "分叉", exact: true }).first().click();
  await page.getByRole("combobox").fill("那 xlsx 也一起改");
};
shots["fork-note"] = async () => {
  st().open("d");
  await history("d", markedTalk);
  await page.getByRole("button", { name: "分叉", exact: true }).first().click();
  await page.getByRole("combobox").fill("那 xlsx 也一起改");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => fake.sent.some((m) => m.t === "chat_rewind")).toBe(true);
  await chat({ t: "event", session: `fork-${Date.now()}`, kind: "created", text: "" });
};

/** 文件夹名很长：输入框上面那排按钮写全名字，窄了换行 */
const longFolder = async () => {
  await st().addAllowedFolder("/Users/me/work/customer-portal-frontend-v2");
};
shots["bar-long"] = longFolder;
shots["bar-long-narrow"] = async () => {
  await page.viewport(720, 820);
  await longFolder();
};
/** 分屏最窄时输入框下面那排 */
shots["bar-split-narrow"] = async () => {
  await page.viewport(720, 820);
  await shots.split();
};

const only = new RegExp(import.meta.env.SHOTS_ONLY || ".");

test("拍图", { timeout: 300_000 }, async () => {
  const platform = Object.getOwnPropertyDescriptor(navigator, "platform");
  const initConns = [...fake.prefs.connections];
  const initAccounts = initConns.map((c: any) => ({ id: c.id, name: c.name }));
  fake.prefs = { ...fake.prefs, folders: [F, G] };
  for (const c of ["mcp_status", "mcp_reconnect", "conv_list"]) fake.on[c] = () => [];
  useDisk();
  const native = fake.on.native;
  fake.on.list_dir = ({ rel }) => tree[rel] ?? [];
  const host = document.createElement("div");
  host.id = "root";
  document.body.append(host);
  applyTheme(loadTheme(), false, false);
  createRoot(host).render(<App />);
  await vi.waitFor(() => expect(host.childElementCount).toBeGreaterThan(0));
  await push("c2ly-status", "online");
  useConn.setState({ running: true });
  await chat({ t: "sessions", sessions });
  for (const mode of ["light", "dark"] as const) {
    updateTheme({ appearance: mode });
    for (const [name, go] of Object.entries(shots)) {
      if (!only.test(`${mode}-${name}`)) continue;
      await page.viewport(1280, 820);
      if (platform) Object.defineProperty(navigator, "platform", platform);
      else delete (navigator as { platform?: string }).platform; // desktop-set-win 盖上的要拿掉
      st().setPanelWidth(400);
      fake.on.native = native;
      closeAllPopovers();
      document.querySelector<HTMLElement>(".dlg-host:not([data-leaving]) .dlg-actions .ghost")?.click();
      getSelection()?.removeAllRanges();
      useDrafts.setState({ buckets: {} });
      document.querySelector<HTMLElement>('[aria-label="展开侧栏"]')?.click();
      updateTheme({ palette: "claude", fontScale: 1, zoom: 1 });
      saveHomePrefs({ layout: "studio" });
      useUiPrefs.getState().setChatWidth("default");
      st().closeSettings();
      st().closeSearch();
      st().setPanel(false);
      st().closeSplit();
      st().newChat();
      useAppUpdate.setState({ version: "", skipped: "", busy: "", got: 0, total: 0, note: "", bad: false });
      useUiPrefs.getState().setDiffWrap(false);
      await writeCorePrefs({ active: "c1", connections: initConns, connected: true, folders: [F, G], schedules: [] });
      useConn.setState({ running: true, why: "", busy: "", official: false });
      useC2.setState((s) => ({
        panelTabs: ["changes", "files"],
        consents: [],
        desktopActing: null,
        activities: [],
        status: "online",
        member: "甲",
        prefs: { ...s.prefs, active: "c1", name: "甲", accounts: initAccounts, folders: [F, G], snippets: [] },
      }));
      await usage(11, 7);
      await go();
      await wait(900); // 等动画停下来
      await page.screenshot({ path: `../../tmp/shots/${import.meta.env.SHOTS}/${mode}-${name}.png` });
      expect(host.childElementCount, `${name} 把整个界面弄没了`).toBeGreaterThan(0);
    }
  }
});
