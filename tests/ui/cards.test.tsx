import { chat, conv, fake, got, list, noticeBatches, show } from "./mount";
import { afterEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useC2 } from "../../src/store";
import { useUiPrefs } from "../../src/ui-prefs";
import { Chat } from "../../src/components/Chat";

afterEach(() => {
  vi.restoreAllMocks();
  delete fake.on.notify;
  useUiPrefs.getState().setFolderAlias("/work/urd-app", null);
  useUiPrefs.getState().setFolderAlias("/work/tool/", null);
});

test("question answers only mark options in their own question and preserve commas", async () => {
  await list(conv("cards"));
  useC2.getState().open("cards");
  await show(<Chat />);
  const q = (question: string, labels: string[]) => ({ question, options: labels.map((label) => ({ label })) });
  await chat({
    t: "event",
    session: "cards",
    kind: "question",
    text: JSON.stringify({
      id: "q",
      questions: [q("A", ["Yes", "No"]), q("B", ["Yes", "No"]), q("C", ["Hello, world", "Hello"])],
    }),
  });
  await chat({
    t: "event",
    session: "cards",
    kind: "answer",
    text: JSON.stringify({ id: "q", answers: { A: "Yes", B: "No", C: "Hello, world" } }),
  });
  await expect
    .poll(() => [...document.querySelectorAll(".qcard [aria-checked]")].map((x) => x.getAttribute("aria-checked")))
    .toEqual(["true", "false", "false", "true", "true", "false"]);
});

test("single-question custom answer has a submit button", async () => {
  await list(conv("custom"));
  useC2.getState().open("custom");
  await show(<Chat />);
  await chat({
    t: "event",
    session: "custom",
    kind: "question",
    text: JSON.stringify({ id: "q", questions: [{ question: "D", options: [{ label: "Known" }] }] }),
  });
  await userEvent.fill(page.getByPlaceholder("其他回答（可选）"), "custom");
  await userEvent.click(page.getByRole("button", { name: "提交", exact: true }));
  await expect.poll(() => got("chat_answer").at(-1)?.answer).toEqual({ answers: { D: "custom" } });
});

test("窗口在后台时来了提问，系统通知标题写明项目名和对话标题", async () => {
  vi.spyOn(window.parent.document, "hasFocus").mockReturnValue(false);
  const notices: { title: string; body: string }[] = [];
  fake.on.notify = ({ title, body }) => {
    notices.push({ title, body });
  };
  await list(
    conv("q1", "/Users/me/work/方案.md 核对需求", { folder: "/work/urd-app", on_computer: true }),
    conv("q2", "临时对话"),
    conv("q3", "云端跑的", { folder: "/home/claude/repo" }),
    conv("q4", "", { folder: "/work/tool", on_computer: true }),
    conv("q5", "共享的", { project_id: "p1", project: "团队项目", folder: "/srv/p1" }),
  );
  await noticeBatches(async (flush) => {
    await chat({
      t: "event",
      session: "q1",
      kind: "question",
      text: JSON.stringify({ id: "ask1", questions: [{ question: "确认？", options: [{ label: "好" }] }] }),
    });
    flush();
    expect(notices).toEqual([{ title: "urd-app · 方案.md 核对需求", body: "Claude 向你提出了一个问题" }]);

    useUiPrefs.getState().setFolderAlias("/work/urd-app", "桌面端");
    await chat({ t: "event", session: "q1", kind: "plan", text: JSON.stringify({ id: "p1", plan: "步骤 1" }) });
    flush();
    expect(notices).toEqual([
      { title: "urd-app · 方案.md 核对需求", body: "Claude 向你提出了一个问题" },
      { title: "桌面端 · 方案.md 核对需求", body: "Claude 提交了执行计划，等你审批" },
    ]);

    await chat({
      t: "event",
      session: "q2",
      kind: "approve",
      text: JSON.stringify({ id: "a1", tool: "Bash", summary: "ls" }),
    });
    flush();
    expect(notices).toEqual([
      { title: "urd-app · 方案.md 核对需求", body: "Claude 向你提出了一个问题" },
      { title: "桌面端 · 方案.md 核对需求", body: "Claude 提交了执行计划，等你审批" },
      { title: "临时对话", body: "Claude 想执行一个操作，等你允许" },
    ]);

    // 云端对话的目录在容器里，不当项目名；别名存的路径写法不一样（多个结尾斜杠，Windows 上是两种斜杠）也认；没标题的写（无标题）；共享项目用项目名
    useUiPrefs.getState().setFolderAlias("/work/tool/", "工具箱");
    const ask = (session: string, id: string) =>
      chat({
        t: "event",
        session,
        kind: "question",
        text: JSON.stringify({ id, questions: [{ question: "确认？", options: [{ label: "好" }] }] }),
      });
    for (const [session, title] of [
      ["q3", "云端跑的"],
      ["q4", "工具箱 · （无标题）"],
      ["q5", "团队项目 · 共享的"],
      ["nobody", "等你回答"],
    ]) {
      await ask(session, `ask-${session}`);
      flush();
      expect(notices.at(-1)).toEqual({ title, body: "Claude 向你提出了一个问题" });
    }
  });
});

test("ChatGPT、Gemini 的对话：系统通知写它们的名字，不写 Claude", async () => {
  vi.spyOn(window.parent.document, "hasFocus").mockReturnValue(false);
  const notices: string[] = [];
  fake.on.notify = ({ body }) => {
    notices.push(body);
  };
  await list(conv("n-cx", "交给 ChatGPT", { agent: "codex" }), conv("n-gm", "交给 Gemini", { agent: "gemini" }));
  await noticeBatches(async (flush) => {
    await chat({
      t: "event",
      session: "n-cx",
      kind: "question",
      text: JSON.stringify({ id: "nq", questions: [{ question: "确认？", options: [{ label: "好" }] }] }),
    });
    flush();
    expect(notices.at(-1)).toBe("ChatGPT 向你提出了一个问题");
    await chat({
      t: "event",
      session: "n-gm",
      kind: "approve",
      text: JSON.stringify({ id: "na", tool: "Bash", summary: "ls" }),
    });
    flush();
    expect(notices.at(-1)).toBe("Gemini 想执行一个操作，等你允许");
    await chat({ t: "event", session: "n-gm", kind: "plan", text: JSON.stringify({ id: "np", plan: "步骤 1" }) });
    flush();
    expect(notices.at(-1)).toBe("Gemini 提交了执行计划，等你审批");
    const titles: string[] = [];
    fake.on.notify = ({ title }) => {
      titles.push(title);
    };
    await list(
      conv("n-cx", "交给 ChatGPT", { agent: "codex", running: true }),
      conv("n-gm", "交给 Gemini", { agent: "gemini" }),
    );
    await chat({ t: "event", session: "n-cx", kind: "status", text: "idle" });
    flush();
    expect(titles.at(-1)).toBe("ChatGPT 已完成");
  });
});

test("单选题点选项只选中不直接发，点提交或已选中项按 Enter 才发", async () => {
  await list(conv("single"));
  useC2.getState().open("single");
  await show(<Chat />);
  await chat({
    t: "event",
    session: "single",
    kind: "question",
    text: JSON.stringify({
      id: "q1",
      questions: [{ question: "选哪个", options: [{ label: "甲" }, { label: "乙" }] }],
    }),
  });

  const optA = page.getByRole("radio", { name: "甲" });
  const submit = page.getByRole("button", { name: "提交", exact: true });
  await expect.element(submit).toBeDisabled();

  // 点击只选中，不发出去
  await userEvent.click(optA);
  await expect.element(optA).toHaveAttribute("aria-checked", "true");
  await expect.element(submit).toBeEnabled();
  expect(got("chat_answer")).toEqual([]);

  // 点提交才发
  await userEvent.click(submit);
  await expect
    .poll(() => got("chat_answer").map((m) => [m.id, m.answer]))
    .toEqual([["q1", { answers: { 选哪个: "甲" } }]]);

  // 键盘：未选中项按 Enter 先选中不发；已在选中项上按 Enter 才发
  await chat({
    t: "event",
    session: "single",
    kind: "question",
    text: JSON.stringify({
      id: "q2",
      questions: [{ question: "再选一个", options: [{ label: "丙" }, { label: "丁" }] }],
    }),
  });
  const optC = page.getByRole("radio", { name: "丙" });
  await expect.element(optC).toBeVisible();
  (optC.element() as HTMLButtonElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(optC).toHaveAttribute("aria-checked", "true");
  expect(got("chat_answer")).toHaveLength(1);

  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => got("chat_answer").map((m) => [m.id, m.answer]))
    .toEqual([
      ["q1", { answers: { 选哪个: "甲" } }],
      ["q2", { answers: { 再选一个: "丙" } }],
    ]);
});

test("计划卡标题用图标，意见框按 Cmd/Ctrl+Enter 发回修改，输入法组合中不发", async () => {
  await list(conv("plan"));
  useC2.getState().open("plan");
  await show(<Chat />);
  await chat({ t: "event", session: "plan", kind: "plan", text: JSON.stringify({ id: "p1", plan: "步骤 1" }) });

  const heading = page.getByRole("heading", { name: "Claude 的计划", exact: true });
  await expect.element(heading).toBeVisible();
  expect(heading.element().textContent).not.toContain("📋");
  expect(heading.element().closest(".qhead")?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();

  await userEvent.click(page.getByRole("button", { name: "提修改意见", exact: true }));
  const box = page.getByPlaceholder(/哪里要改/);
  await userEvent.fill(box, "改一下第二步");

  // 输入法组合中按 Cmd+Enter 不发送
  for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
    box
      .element()
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true, ...ime }),
      );
  }
  expect(got("chat_answer")).toEqual([]);

  await userEvent.click(box);
  await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
  await expect
    .poll(() => got("chat_answer").map((m) => [m.id, m.answer]))
    .toEqual([["p1", { approve: false, feedback: "改一下第二步" }]]);

  // Ctrl+Enter 同样生效
  await chat({ t: "event", session: "plan", kind: "plan", text: JSON.stringify({ id: "p2", plan: "步骤 2" }) });
  await userEvent.click(page.getByRole("button", { name: "提修改意见", exact: true }));
  const box2 = page.getByPlaceholder(/哪里要改/);
  await userEvent.fill(box2, "换个方案");
  await userEvent.click(box2);
  await userEvent.keyboard("{Control>}{Enter}{/Control}");
  await expect
    .poll(() => got("chat_answer").map((m) => [m.id, m.answer]))
    .toEqual([
      ["p1", { approve: false, feedback: "改一下第二步" }],
      ["p2", { approve: false, feedback: "换个方案" }],
    ]);
});

test("单选题：在没选中的选项上按住 Enter 不放，只选中、不提交", async () => {
  await list(conv("hold"));
  useC2.getState().open("hold");
  await show(<Chat />);
  await chat({
    t: "event",
    session: "hold",
    kind: "question",
    text: JSON.stringify({
      id: "q1",
      questions: [{ question: "选哪个", options: [{ label: "甲" }, { label: "乙" }] }],
    }),
  });
  const opt = page.getByRole("radio", { name: "乙" });
  await expect.element(opt).toBeVisible();
  const button = opt.element() as HTMLButtonElement;
  button.focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(opt).toHaveAttribute("aria-checked", "true");
  button.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true }));
  await expect.element(page.getByRole("button", { name: "提交", exact: true })).toBeEnabled();
  expect(got("chat_answer")).toEqual([]);
});
