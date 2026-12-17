import "../as-windows";
import { chat, fake, got, push } from "./mount";
import { afterEach, expect, test, vi } from "vitest";
import { switchTo } from "../../src/core/conn";
import { useC2 } from "../../src/store";

// Windows 上 PowerShell 5.1 会吃掉引号、把管道里的中文变成 ?，模型却默认用它跑命令。
// Urd 在 Windows 上往长期指令末尾补一段，让模型改用 exec 的 shell: "bash"（决策 0064）。
// 每条测试自己清掉「这台电脑补过哪些账号」的记录、自己连一次，不靠上一条留下的状态。
const MARK = "<!-- urd:windows-bash -->";
const saved = () => got("instructions_set").map((m) => String(m.text));
const asked = () => got("instructions_get").length;
/** 上线时界面发出去的消息都到了：chat_list 和读长期指令在同一批里，chat_list 在后 */
const settled = () => expect.poll(() => got("chat_list").length).toBeGreaterThan(0);
const reconnect = async () => {
  fake.sent.length = 0;
  await push("c2ly-status", "stopped");
  await push("c2ly-status", "online");
  await settled();
};
const useAccount = async (id: string) => {
  if (useC2.getState().prefs.active !== id) await switchTo(id);
  await vi.waitFor(() => expect(useC2.getState().prefs.active).toBe(id));
};
const fresh = async (id = "c1") => {
  await useAccount(id);
  localStorage.removeItem("urd-bash-hint");
  await reconnect();
};

afterEach(() => {
  delete fake.on.control;
});

test("连上后读长期指令，末尾补上用 Git Bash 的那段，原来的字一个不动", async () => {
  await fresh();
  expect(asked()).toBe(1);
  await chat({ t: "instructions", text: "回答用中文\n" });
  await expect.poll(saved).toHaveLength(1);
  const text = saved()[0];
  expect(text.startsWith("回答用中文\n\n" + MARK + "\n")).toBe(true);
  expect(text).toContain('shell: "bash"');
  expect(useC2.getState().instructions).toBe(text);
});

test("用户在设置里删掉那段，重新连上也不再补", async () => {
  await fresh();
  await chat({ t: "instructions", text: "回答用中文" });
  await expect.poll(saved).toHaveLength(1);
  // 用户删掉那段、保存；服务器回来的是删过的
  fake.sent.length = 0;
  useC2.getState().saveInstructions("回答用中文");
  await expect.poll(saved).toEqual(["回答用中文"]);
  await chat({ t: "instructions", text: "回答用中文" });
  await expect.poll(() => useC2.getState().instructions).toBe("回答用中文");
  await reconnect();
  expect(asked()).toBe(0);
  expect(saved()).toHaveLength(0);
});

test("长期指令是空的：补成只有这一段", async () => {
  await fresh("c2");
  await chat({ t: "instructions", text: "" });
  await expect.poll(saved).toHaveLength(1);
  expect(saved()[0].startsWith(MARK + "\n")).toBe(true);
});

test("别的电脑已经补过（长期指令里有这段）：不再补第二遍，也记下了", async () => {
  await fresh();
  const has = `回答用中文\n\n${MARK}\n## Windows 上跑命令\n（别的电脑补的）`;
  await chat({ t: "instructions", text: has });
  await expect.poll(() => useC2.getState().instructions).toBe(has);
  expect(saved()).toHaveLength(0);
  await reconnect();
  expect(asked()).toBe(0);
});

test("读的回包还没到就切了账号：甲的长期指令不会补进乙，乙上线后照常补一次", async () => {
  await fresh("c1");
  expect(asked()).toBe(1);
  await useAccount("c2");
  await chat({ t: "instructions", text: "甲的长期指令" }); // 甲那边迟到的回包
  await expect.poll(() => useC2.getState().instructions).toBe("甲的长期指令");
  expect(saved()).toHaveLength(0);
  await push("c2ly-status", "online");
  await expect.poll(asked).toBe(2);
  await chat({ t: "instructions", text: "乙的长期指令" });
  await expect.poll(saved).toHaveLength(1);
  expect(saved()[0].startsWith("乙的长期指令\n\n" + MARK)).toBe(true);
});

test("存回服务器失败：不算补过，下次连上再试", async () => {
  await fresh();
  fake.on.control = ({ msg }) => {
    if (msg.t === "instructions_set") throw "连接断开了";
    fake.sent.push(msg);
    return null;
  };
  await chat({ t: "instructions", text: "回答用中文" });
  await expect.poll(() => useC2.getState().instructions).toContain(MARK);
  delete fake.on.control;
  await reconnect();
  expect(asked()).toBe(1);
});

test("刷新主窗口时界面还没读完设置（store 里没有账号）：照样按核心记着的账号去补", async () => {
  await useAccount("c1");
  localStorage.removeItem("urd-bash-hint");
  await push("c2ly-status", "stopped");
  fake.sent.length = 0;
  useC2.setState((s) => ({ prefs: { ...s.prefs, active: "" } }));
  await push("c2ly-status", "online");
  await settled();
  expect(asked()).toBe(1);
  await chat({ t: "instructions", text: "回答用中文" });
  await expect.poll(saved).toHaveLength(1);
});
