// 选中文字引用到输入框：回答、文件页、改动页里选中，点「引用」，输入框上方多一张卡，发出去是一个 quote 附件块。
import { chat, conv, got, history, list, push, show } from "./mount";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Chat } from "../../src/components/Chat";
import { Composer } from "../../src/components/Composer";
import { RightPanel } from "../../src/components/Panel";
import { SplitPane } from "../../src/components/SplitPane";
import { DecisionDialog } from "../../src/components/ProjectPage";
import { useProject } from "../../src/project/store";
import { useDrafts } from "../../src/drafts";
import { quoteToComposer } from "../../src/quote";
import { useC2 } from "../../src/store";
import { mark, seal, stats, text, user } from "../unit/events";
import { put, useDisk } from "./disk";

const st = () => useC2.getState();
const box = page.getByRole("combobox");
const bar = page.getByRole("toolbar", { name: "选中的文字" });
const btn = (name: string) => bar.getByRole("button", { name, exact: true });
const card = (name: string | RegExp) => page.getByRole("button", { name });
const live = (kind: string, t = "") => chat({ t: "event", session: "a", kind, text: t });

/** 在 el 里选中 from 到 to 这段字（跨元素也行），和拖鼠标选的一样 */
function select(el: Element, from: string, to = from) {
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let n = walk.nextNode(); n; n = walk.nextNode()) nodes.push(n as Text);
  // 高亮会把一行字拆进好几个节点：在连起来的字里找，再换回节点和偏移
  const all = nodes.map((n) => n.data).join("");
  const at = (i: number): [Text, number] => {
    for (const n of nodes) {
      if (i <= n.data.length) return [n, i];
      i -= n.data.length;
    }
    throw new Error("超出范围");
  };
  const start = all.indexOf(from),
    end = all.indexOf(to, start) + to.length;
  if (start < 0 || end < to.length) throw new Error(`找不到「${from}」到「${to}」`);
  const r = document.createRange();
  r.setStart(...at(start));
  r.setEnd(...at(end));
  const sel = getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
  return r;
}
const answer = () => [...document.querySelectorAll(".chat .m.ai .prose")].at(-1)!;

beforeEach(async () => {
  useDisk();
  await list(conv("a", "甲", { folder: "/work", on_computer: true }), conv("b", "乙"));
  st().open("a");
});
afterEach(() => {
  getSelection()?.removeAllRanges();
  useDrafts.setState({ buckets: {} });
  if (st().rewind) st().cancelRewind();
  useC2.setState({ splitSession: null, panelOpen: false });
});

const both = () =>
  show(
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      <Chat />
      <Composer />
    </div>,
  );

test("点引用只聚焦，保留输入框的文字和光标选区", async () => {
  await both();
  await history("a", seal([user("问题"), text("这段要引用"), stats()]));
  await expect.element(page.getByText("这段要引用")).toBeVisible();
  await userEvent.fill(box, "abcdef");
  const textarea = box.element() as HTMLTextAreaElement;
  textarea.setSelectionRange(1, 4);
  textarea.blur();
  select(answer(), "这段要引用");
  await userEvent.click(btn("引用"));
  await expect.element(box).toHaveFocus();
  await expect.element(box).toHaveValue("abcdef");
  expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([1, 4]);
});

test("回答里选中一段，点「引用」：输入框上方多一张卡，发出去是引用块加我打的字", async () => {
  await both();
  await history("a", seal([user("先问一句"), text("第一段讲缓存。\n\n第二段讲**重试**的次数。"), mark("m1"), stats()]));
  await vi.waitFor(() => expect(answer().textContent).toContain("第二段"));

  select(answer(), "第二段", "次数");
  await expect.element(bar).toBeVisible();
  await expect.element(btn("复制")).toBeVisible();
  await expect.element(btn("记到项目")).toBeVisible();
  await userEvent.click(btn("引用"));

  await expect.element(bar).not.toBeInTheDocument();
  // 卡上第二行是引文的头一行，出处和字数放在悬停提示里
  await vi.waitFor(() => expect(card(/^引用/).element().textContent).toContain("第二段讲重试的次数"));
  expect(card(/^引用/).element().getAttribute("title")).toBe("回答里的 1 行 · 9 字");
  await expect.element(box).toHaveFocus();
  await userEvent.fill(box, "这里为什么是三次？");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(got("chat_send")).toHaveLength(1));
  const q = "第二段讲重试的次数";
  expect(got("chat_send")[0].text).toBe(
    `<c2-attachment name="引用" type="quote" range="回答里的 1 行" chars="${q.length}">\n${q}\n</c2-attachment>\n\n这里为什么是三次？`,
  );
});

test("引一大段没有换行的字：卡上只放头一段，不把整行塞进去", async () => {
  await show(<Composer />);
  quoteToComposer({ text: "开头" + "很长".repeat(100_000) });
  await expect.element(card(/^引用/)).toBeVisible();
  const shown = card(/^引用/).element().textContent!;
  expect(shown).toContain("开头很长很长");
  // 卡片只显示一行，放进去的字也只有一行的量
  expect(shown.length).toBeLessThan(1000);
  // 发出去的还是整段
  expect(useDrafts.getState().buckets[`${st().prefs.active || ""}::a`]?.carried[0]?.body.length).toBe(2 + 200_000);
});

test("工具条上的「记到项目」：草稿是选中的那段，代码块可以附上当样本", async () => {
  // 单独一个对话：同一个对话、同样编号的历史，store 会当成已经加载过
  await list(
    conv("a", "甲", { folder: "/work", on_computer: true }),
    conv("c", "丙", { folder: "/work", on_computer: true }),
  );
  st().open("c");
  await show(
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      <Chat />
      <Composer />
      <DecisionDialog />
    </div>,
  );
  await history("c", seal([user("问"), text("以后都用 pnpm，不用 npm。\n\n```sh\npnpm i\n```"), stats()]));
  await vi.waitFor(() => expect(answer().textContent).toContain("以后都用"));
  select(answer(), "以后都用 pnpm", "不用 npm");
  await userEvent.click(btn("记到项目"));
  await expect
    .element(page.getByRole("dialog", { name: "记到项目" }).getByRole("textbox"))
    .toHaveValue("以后都用 pnpm，不用 npm");
  expect(useProject.getState().draft?.samples).toEqual([{ lang: "sh", code: "pnpm i" }]);
  useProject.getState().setDraft(null);
});

test("工具条在选中的字上面，不挡字，靠窗口边也看得全；Esc 收起，滚动收起", async () => {
  await both();
  await history("a", seal([user("问"), text("开头。" + "很长的一句话，".repeat(30) + "最后一个字在右边"), stats()]));
  await vi.waitFor(() => expect(answer().textContent).toContain("最后"));

  const r = select(answer(), "开头");
  await expect.element(bar).toBeVisible();
  const b = bar.element().getBoundingClientRect(),
    s = r.getBoundingClientRect();
  expect(b.bottom <= s.top || b.top >= s.bottom, "工具条和选中的字重叠了").toBe(true);
  expect(b.left).toBeGreaterThanOrEqual(0);
  expect(b.right).toBeLessThanOrEqual(innerWidth);
  expect(b.top).toBeGreaterThanOrEqual(0);

  await userEvent.keyboard("{Escape}");
  await expect.element(bar).not.toBeInTheDocument();
  expect(getSelection()!.toString()).toBe("开头"); // 选区还在，⌘C 照常

  select(answer(), "最后一个字在右边");
  await expect.element(bar).toBeVisible();
  const e = bar.element().getBoundingClientRect();
  expect(e.right).toBeLessThanOrEqual(innerWidth);
  const chatBox = document.querySelector<HTMLElement>(".chat")!;
  chatBox.dispatchEvent(new Event("scroll")); // 字没动，不收
  await new Promise(requestAnimationFrame);
  await expect.element(bar).toBeVisible();
  chatBox.style.paddingTop = "40px"; // 字往下走了，和滚动一样
  chatBox.dispatchEvent(new Event("scroll"));
  await expect.element(bar).not.toBeInTheDocument();
  chatBox.style.paddingTop = "";
});

test("正在输出的回答里选中不出工具条，输出完再选就有", async () => {
  await both();
  await history("a", seal([user("问")]));
  await live("status", "running");
  await live("delta", "正在写的第一句话");
  await vi.waitFor(() => expect(document.querySelector(".chat .m.ai.streaming")?.textContent).toContain("第一句"));
  select(document.querySelector(".chat .m.ai.streaming .prose")!, "第一句");
  document.dispatchEvent(new Event("selectionchange"));
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
  expect(bar.query()).toBeNull();

  await live("text", "正在写的第一句话");
  await live("mark", "m2");
  await live("status", "idle");
  await vi.waitFor(() => expect(document.querySelector(".chat .m.ai.streaming")).toBeNull());
  select(answer(), "第一句");
  await expect.element(bar).toBeVisible();
});

test("引用的卡片切到别的对话再回来还在，点 × 能去掉", async () => {
  await both();
  await history("a", seal([user("问"), text("要记住的这一句"), stats()]));
  await vi.waitFor(() => expect(answer().textContent).toContain("这一句"));
  select(answer(), "要记住的这一句");
  await userEvent.click(btn("引用"));
  await expect.element(card(/^引用/)).toBeVisible();

  st().open("b");
  await history("b", []);
  await expect.element(card(/^引用/)).not.toBeInTheDocument();
  st().open("a");
  await history("a", seal([user("问"), text("要记住的这一句"), stats()]));
  await expect.element(card(/^引用/)).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "移除 引用" }));
  await expect.element(card(/^引用/)).not.toBeInTheDocument();
});

test("从这里重来：发过的引用卡带回来；重来前后新引用的不被清掉，取消只去掉带回来的", async () => {
  await both();
  const sent =
    '<c2-attachment name="引用" type="quote" range="回答里的 1 行" chars="4">\n旧的引用\n</c2-attachment>\n\n照这个改';
  await history("a", seal([user(sent), mark("m1"), text("新的回答里有一句话"), mark("m2"), stats()]));
  /** 输入框上方的卡（不算历史里那条消息的） */
  const names = () => [...document.querySelectorAll(".composer .att-tray .att-open")].map((x) => x.textContent!);
  await vi.waitFor(() => expect(answer().textContent).toContain("一句话"));

  select(answer(), "一句话");
  await userEvent.click(btn("引用"));
  await vi.waitFor(() => expect(names()).toEqual([expect.stringContaining("一句话")]));

  const userMsg = document.querySelector(".chat .m.user")!;
  const at = Number(userMsg.getAttribute("data-turn"));
  const item = st().items.find((x) => x.id === at) as { text: string; at: number; mark?: string };
  st().startRewind("a", item.mark ?? "m1", item.text, item.at * 1000);
  await expect.element(box).toHaveValue("照这个改");
  await vi.waitFor(() => expect(names()).toHaveLength(2));
  expect(names().join("|")).toContain("旧的引用");

  select(answer(), "新的回答里有");
  await userEvent.click(btn("引用"));
  await vi.waitFor(() => expect(names()).toHaveLength(3));

  await userEvent.click(page.getByRole("button", { name: "取消", exact: true }));
  await vi.waitFor(() => expect(names()).toHaveLength(2));
  expect(names()).toEqual([expect.stringContaining("一句话"), expect.stringContaining("新的回答里有")]);
});

test("文件页选中几行：卡片写着路径和行号，发出去是那几行原样", async () => {
  put("/work/src/a.ts", "const a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;\n");
  st().setPanel(true);
  st().setPanelTab("files");
  await show(
    <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
      <div className="main" style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
        <Chat />
        <Composer />
      </div>
      <RightPanel />
    </div>,
  );
  await history("a", seal([user("问"), text("答"), stats()]));
  await st().openPanelFile("src/a.ts");
  const code = page.getByRole("complementary", { name: "工作区侧栏" }).element();
  await vi.waitFor(() => expect(code.querySelector(".p-code")?.textContent).toContain("const c"));

  select(code.querySelector(".p-code")!, "b = 2", "const c");
  await expect.element(btn("引用")).toBeVisible();
  expect(btn("记到项目").query()).toBeNull();
  await userEvent.click(btn("引用"));
  await vi.waitFor(() => expect(card(/^src\/a ?\.ts:2-3/).element().textContent).toContain("const b = 2;"));
  expect(
    card(/^src\/a ?\.ts:2-3/)
      .element()
      .getAttribute("title"),
  ).toMatch(/^第 2-3 行 · /);
  await userEvent.fill(box, "看看");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(got("chat_send")).toHaveLength(1));
  expect(got("chat_send")[0].text).toContain('name="src/a.ts:2-3" type="quote" path="src/a.ts" range="第 2-3 行"');
  expect(got("chat_send")[0].text).toContain("\nconst b = 2;\nconst c = 3;\n</c2-attachment>");
});

test("改动页选中几行：带改后的行号；拖着选不会打开评论框", async () => {
  st().setPanel(true);
  st().setPanelTab("changes");
  useC2.setState({ activities: [], panelTabs: ["changes", "files"] });
  await show(
    <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
      <div className="main" style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
        <Chat />
        <Composer />
      </div>
      <RightPanel />
    </div>,
  );
  await history("a", seal([user("问"), text("答"), stats()]));
  await push("c2ly-activity", {
    id: "e1",
    tool: "fs_edit",
    path: "src/b.ts",
    old: "一\n二\n",
    new: "一\n新二\n新三\n",
    ok: true,
    at: Date.now(),
    root: "/work",
    conv: "a",
  });
  const panel = page.getByRole("complementary", { name: "工作区侧栏" });
  await vi.waitFor(async () => {
    if (!panel.element().querySelector(".p-diff"))
      await userEvent.click(panel.getByRole("button", { name: /src\/b\.ts/ }).first());
    expect(panel.element().querySelector(".p-diff")?.textContent).toContain("新三");
  });
  const diff = panel.element().querySelector(".p-diff")!;
  select(diff, "新二", "新三");
  // 拖着选完松手，浏览器会在行上补一次 click
  diff.querySelector(".p-diff-row.add")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await expect.element(btn("引用")).toBeVisible();
  expect(panel.element().querySelector(".p-cmt-box")).toBeNull();
  await userEvent.click(btn("引用"));
  await expect.element(card(/^src\/b ?\.ts:2-3/)).toBeVisible();
  expect(panel.element().querySelector(".p-cmt-box")).toBeNull();
});

test("分屏右侧的回答选中引用：右边输入框里插入 > 开头的几行", async () => {
  await list(conv("a", "甲"), conv("b", "乙"));
  st().openSplit("b");
  await show(<SplitPane />);
  await history("b", seal([user("问"), text("右边的回答\n\n第二行"), stats()]));
  await vi.waitFor(() => expect(document.querySelector(".split-chat .m.ai")?.textContent).toContain("第二行"));
  const right = page.getByPlaceholder(/发消息给/);
  await userEvent.fill(right, "前面打的字");
  select(document.querySelector(".split-chat .m.ai .prose")!, "右边的回答", "第二行");
  await userEvent.click(btn("引用"));
  await expect.element(right).toHaveValue("前面打的字\n\n> 右边的回答\n>\n> 第二行\n\n");
});
