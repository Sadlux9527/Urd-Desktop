import { conv, fake, got, history, list, push, show } from "./mount";
import { afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Composer } from "../../src/components/Composer";
import { writeCorePrefs } from "../../src/core/transport";
import { useC2 } from "../../src/store";

const A = "/proj/甲";
const B = "/proj/乙";
const picker = (name: string) => page.getByRole("button", { name, exact: true });
const disk = () => JSON.parse(localStorage.getItem("c2-refresh") || "{}");
const state = () => useC2.getState();

/** 断线再上线：会重新读一遍设置，等读完（prefs 换了一份）再看 */
async function reconnect() {
  const before = state().prefs;
  await push("c2ly-status", "offline");
  await push("c2ly-status", "online");
  await expect.poll(() => state().prefs).not.toBe(before);
}

let base: { folders: string[]; folder: string };
beforeAll(() => {
  base = { folders: [...state().prefs.folders], folder: state().folder };
});
beforeEach(async () => {
  await state().addAllowedFolder(B, true);
  await state().addAllowedFolder(A);
});
afterEach(async () => {
  delete fake.on.set_folders;
  fake.prefs.folders = base.folders;
  await writeCorePrefs({ folders: base.folders });
  state().setPick({ folder: base.folder });
  useC2.setState({ sessions: [] });
  if (state().prefs.active !== "c1") await state().switchAccount("c1");
  await reconnect();
});

async function chooseNoFolder() {
  await userEvent.click(picker("甲"));
  await userEvent.click(page.getByRole("menuitemradio", { name: "不选文件夹" }));
  await expect.element(picker("不选文件夹")).toBeVisible();
}

test("选了「不选文件夹」：发出去不带文件夹，存了盘，断线重连也不被填回第一个工作区", async () => {
  await show(<Composer home />);
  await chooseNoFolder();
  expect(disk().noFolder).toBe(true);

  await reconnect();
  await expect.element(picker("不选文件夹")).toBeVisible();

  await userEvent.fill(page.getByRole("combobox"), "随便聊聊");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => got("chat_send").at(-1)?.text).toBe("随便聊聊");
  expect(got("chat_send").at(-1)?.folder ?? null).toBeNull();
});

test("切到另一个账号再切回来，还是「不选文件夹」", async () => {
  await show(<Composer home />);
  await chooseNoFolder();
  await state().switchAccount("c2");
  await expect.poll(() => state().prefs.active).toBe("c2");
  await push("c2ly-status", "online");
  await expect.element(picker("不选文件夹")).toBeVisible();
  await state().switchAccount("c1");
  await expect.poll(() => state().prefs.active).toBe("c1");
  await push("c2ly-status", "online");
  await expect.element(picker("不选文件夹")).toBeVisible();
});

test("菜单里打勾的是「不选文件夹」；再选一个工作区就回到带文件夹，重连后从存盘恢复的是它", async () => {
  await show(<Composer home />);
  await chooseNoFolder();
  await userEvent.click(picker("不选文件夹"));
  await expect.element(page.getByRole("menuitemradio", { name: "不选文件夹" })).toHaveAttribute("aria-checked", "true");
  await userEvent.click(page.getByRole("menuitemradio", { name: "乙" }));
  await expect.element(picker("乙")).toBeVisible();
  expect(disk()).toMatchObject({ folder: B, noFolder: false });

  // 内存里清掉，逼重连时从存盘读
  useC2.setState({ folder: "" });
  await reconnect();
  await expect.element(picker("乙")).toBeVisible();
});

test("不选文件夹时「+」菜单里没有「引用项目文件 @」，选回工作区又有", async () => {
  await show(<Composer home />);
  const plus = page.getByRole("button", { name: "添加附件、技能或工作树" });
  const atRef = page.getByRole("menuitem", { name: /引用项目文件/ });
  await chooseNoFolder();
  await userEvent.click(plus);
  await expect.element(page.getByRole("menuitem", { name: /插入命令/ })).toBeVisible();
  await expect.element(atRef).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  state().setPick({ folder: A });
  await userEvent.click(plus);
  await expect.element(atRef).toBeVisible();
});

test("「不选文件夹」后添加工作区：选中新加的那个", async () => {
  await show(<Composer home />);
  await chooseNoFolder();
  await state().addAllowedFolder("/proj/丙");
  await expect.element(picker("丙")).toBeVisible();
  expect(disk().noFolder).toBe(false);
});

test("移除最后一个工作区：按钮回到「选择工作区」，不算选了「不选文件夹」", async () => {
  await writeCorePrefs({ folders: [A] });
  fake.prefs.folders = [A];
  useC2.setState(({ prefs }) => ({ prefs: { ...prefs, folders: [A] } }));
  state().setPick({ folder: A });
  await show(<Composer home />);
  await state().removeAllowedFolder(A);
  await expect.element(picker("选择工作区")).toBeVisible();
  expect(state().noFolder).toBe(false);
});

test("「不选文件夹」后在带文件夹的对话里 /btw：旁路提问带那个文件夹，之后的新对话也回到它", async () => {
  await show(<Composer home />);
  await chooseNoFolder();
  await list(conv("b", "乙的对话", { on_computer: true, folder: B }));
  state().open("b");
  await history("b", []);
  await state().startBtw("顺便问一句");
  await expect.poll(() => got("chat_send").at(-1)?.folder).toBe(B);
  expect(disk().noFolder).toBe(false);
  state().newChat();
  await expect.element(picker("乙")).toBeVisible();
});

test("在没有文件夹的本机对话里 /btw：旁路提问也不带文件夹，不借新对话选着的工作区", async () => {
  await show(<Composer home />);
  await list(conv("n", "只聊天", { on_computer: true, folder: null }));
  state().open("n");
  await history("n", []);
  await state().startBtw("顺便问一句");
  await expect.poll(() => got("chat_send").at(-1)?.text).toContain("顺便问一句");
  expect(got("chat_send").at(-1)?.folder ?? null).toBeNull();
});
