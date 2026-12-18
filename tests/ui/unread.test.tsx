// 侧栏的未读蓝点
import "./unread-seed";
import { chat, conv, list, show } from "./mount";
import { beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Sidebar } from "../../src/components/Sidebar";
import { SidebarRail } from "../../src/components/SidebarRail";
import { useC2 } from "../../src/store";

const row = (t: string) => page.getByText(t, { exact: true });
const dots = () =>
  [...document.querySelectorAll(".conv")]
    .filter((c) => c.querySelector(".st-unread"))
    .map((c) => c.querySelector(".t")!.textContent);
const onDisk = () => Object.keys(JSON.parse(localStorage.getItem("c2-refresh")!).unread);
const mark = async (t: string) => {
  await userEvent.click(row(t), { button: "right" });
  await userEvent.click(page.getByText("标为未读"));
};

beforeEach(async () => {
  await list(
    conv("old", "昨天的", { folder: "/w" }),
    conv("a", "周报", { folder: "/w" }),
    conv("b", "账本", { folder: "/w" }),
  );
  await show(
    <>
      <Sidebar width={268} onResize={() => {}} />
      <SidebarRail onExpand={() => {}} />
    </>,
  );
});

test("重启以后蓝点还在，打开才消掉", async () => {
  await expect.poll(dots).toEqual(["昨天的"]);
  await userEvent.click(row("昨天的"));
  await expect.poll(dots).toEqual([]);
  expect(onDisk()).toEqual(["别的账号的"]);
});

test("标为未读：存在本机，删掉对话就不再记着", async () => {
  await mark("周报");
  await expect.poll(dots).toEqual(["周报"]);
  expect(onDisk()).toContain("a");
  useC2.getState().remove("a");
  await expect.poll(onDisk).not.toContain("a");
});

test("标当前打开的对话：离开以后才显示，再打开才消掉", async () => {
  await userEvent.click(row("账本"));
  await mark("账本");
  await expect.element(page.getByText("标为未读")).not.toBeVisible();
  expect(dots()).toEqual([]);
  await userEvent.click(row("周报"));
  await expect.poll(dots).toEqual(["账本"]);
  await userEvent.click(row("账本"));
  await expect.poll(dots).toEqual([]);
});

test("后台跑完的对话照旧标蓝点", async () => {
  await userEvent.click(row("周报"));
  await chat({ t: "event", session: "b", kind: "status", text: "running" });
  await chat({ t: "event", session: "b", kind: "status", text: "idle" });
  await expect.poll(dots).toEqual(["账本"]);
});
