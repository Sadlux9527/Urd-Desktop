// 发起时的对话、项目和回来时不一样：晚到的结果只落在发起的地方
import { conv, got, history, list, show } from "./mount";
import { afterEach, expect, test } from "vitest";
import { page } from "vitest/browser";
import { Composer } from "../../src/components/Composer";
import { CrossSessionModal } from "../../src/components/DevFlowModals";
import { PreviewTab } from "../../src/components/Preview";
import { closeTerminal } from "../../src/terminal";
import { devServerSnapshot } from "../../src/devserver";
import { clearPickedCards, pickedCardsSnapshot, pickScopeKey } from "../../src/pick";
import { closePreview, openPreview, previewSnapshot } from "../../src/preview";
import { useC2 } from "../../src/store";
import { folderOf } from "../../src/store/selectors";
import { user } from "../unit/events";
import { put, useDisk } from "./disk";

const st = useC2.getState;
const composer = page.getByRole("combobox");
const button = (name: string) => page.getByRole("button", { name, exact: true });

// 本文件第一次问原生有没有终端的答案会一直用下去，所以每个用例都带上终端操作
const opened: { cwd?: string }[] = [];
const pty = {
  "pty.list": () => [],
  "pty.attach": () => ({}),
  "pty.open": (a: { cwd?: string }) => {
    opened.push(a);
    return { id: 90 + opened.length, pid: 90 };
  },
  "pty.resize": () => ({}),
  "pty.write": () => ({}),
  "pty.kill": () => ({}),
};

function Host() {
  const root = useC2(folderOf);
  return <PreviewTab root={root} outputs={[]} />;
}

afterEach(() => {
  opened.length = 0;
  st().setCrossOpen(null);
  for (const s of devServerSnapshot()) closeTerminal(s.term);
  for (const t of previewSnapshot().tabs) closePreview(t.id);
  clearPickedCards();
  localStorage.removeItem("c2-refresh-devservers");
  localStorage.removeItem("c2-refresh-terminals");
});

const crossSetup = async () => {
  useDisk(pty);
  await list(conv("a", "甲对话"), conv("b", "乙对话"), conv("c", "丙对话"));
  for (const id of ["a", "c"]) await history(id, [user(`${id} 里的话`)]);
  st().open("a");
  await show(
    <>
      <Composer />
      <CrossSessionModal />
    </>,
  );
};

test("引用摘要等待中关弹窗切对话，摘要回来后不进新对话", async () => {
  await crossSetup();
  st().setCrossOpen("ref");
  await page.getByRole("option", { name: /乙对话/ }).click();
  await button("附入当前输入框").click();
  await expect.poll(() => got("chat_export").at(-1)).toMatchObject({ session: "b" });
  await button("取消").click();
  st().open("c");
  await expect.element(composer).toHaveValue("");
  // 重新打开弹窗只为看到读取何时结束
  st().setCrossOpen("ref");
  await expect.element(button("读取记录中…")).toBeVisible();
  await history("b", [user("乙里的秘密")]);
  await expect.poll(() => page.getByText("读取记录中…").query()).toBeNull();
  await expect.element(composer).toHaveValue("");
  expect(page.getByText(/摘要附入输入框/).query()).toBeNull();
});

test("发消息写一半，切到引用再切回来，消息还在", async () => {
  await crossSetup();
  st().setCrossOpen("send");
  const box = page.getByPlaceholder(/的消息内容/);
  await box.fill("写了一半的话");
  await page.getByRole("radio", { name: "引用其他对话到输入框" }).click();
  await expect.element(box).not.toBeInTheDocument();
  await page.getByRole("radio", { name: "向其他对话发消息" }).click();
  await expect.element(box).toHaveValue("写了一半的话");
});

test("A 项目查端口时切到 B，端口被占的提示只在 A；仍然启动在 A 的文件夹里跑", async () => {
  let release!: (v: unknown) => void;
  let asked = false;
  useDisk({
    ...pty,
    "proc.run": (a) => {
      if (!JSON.stringify(a).includes("5173")) return { code: 1, stdout: "", stderr: "", timedOut: false };
      asked = true;
      return new Promise((r) => (release = r));
    },
  });
  const launch = (name: string) =>
    JSON.stringify({
      configurations: [{ name, runtimeExecutable: "npm", runtimeArgs: ["run", "dev"], port: 5173 }],
    });
  put("/pa/.claude/launch.json", launch("甲服务"));
  put("/pb/.claude/launch.json", launch("乙服务"));
  await list(
    conv("pa", "甲", { folder: "/pa", on_computer: true }),
    conv("pb", "乙", { folder: "/pb", on_computer: true }),
  );
  st().open("pa");
  await show(<Host />);
  await button("启动 甲服务").click();
  await expect.poll(() => asked).toBe(true);
  st().open("pb");
  await expect.element(button("查端口…")).toBeVisible();
  release({ code: 0, stdout: "PID=4242\nCMD=node vite\nCWD=/elsewhere\n", stderr: "", timedOut: false });
  await expect.element(button("启动 乙服务")).toBeVisible();
  expect(button("仍然启动").query()).toBeNull();
  st().open("pa");
  await button("仍然启动").click();
  await expect.element(page.getByText("启动中…")).toBeVisible();
  await expect.poll(() => opened.map((a) => a.cwd)).toEqual(["/pa"]);
});

test("两个不同文件夹的新对话之间切换，点选结果和提示只留在发起的那个", async () => {
  useDisk(pty);
  st().newChat();
  st().setPick({ folder: "/na" });
  await show(
    <>
      <Host />
      <Composer />
    </>,
  );
  const url = "http://localhost:9/";
  openPreview("/na", url);
  await button("点选").click();
  const mask = page.getByRole("button", { name: "点选页面元素" });
  await expect.element(mask).toBeVisible();
  // 同一拍里点下去就切走，免得等页面回话的 700ms 里来不及
  mask.element().dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 20, clientY: 20 }));
  st().setPick({ folder: "/nb" });
  await expect.element(button("点选")).toBeDisabled();
  // 在 B 里看不到点选何时结束，只好等 A 的草稿里有了这张卡片
  await expect.poll(() => pickedCardsSnapshot(pickScopeKey("c1", "/na", null)).length).toBe(1);
  expect(document.querySelector(".pick-card")).toBeNull();
  expect(page.getByText(/已保存到原对话草稿|加入输入框/).query()).toBeNull();
  st().setPick({ folder: "/na" });
  await expect.poll(() => document.querySelector(".pick-card .att-main")?.getAttribute("title")).toBe(url);
  await expect.element(page.getByText(/已保存到原对话草稿/)).toBeVisible();
});
