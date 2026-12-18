import { expect, onTestFinished, test } from "vitest";
import { page } from "vitest/browser";
import type { BillingWindow } from "./window-billing-fixture";

// 和夹具里的 READY 一样。不从夹具导入：导入会在测试页里也跑一遍夹具
const READY = "billing-window-ready";

async function openBillingWindow(query = "") {
  const popup: { win?: BillingWindow | null } = {};
  let on!: (e: MessageEvent) => void;
  // 新窗口要加载整个应用，慢机器上超过 expect.poll 的一秒；它准备好了会发消息，等这条消息
  const ready = new Promise<void>((resolve) => {
    on = (e) => {
      if (e.data !== READY || e.source !== popup.win) return;
      window.removeEventListener("message", on);
      resolve();
    };
    window.addEventListener("message", on);
  });
  // 点不开、窗口没开、等不到准备好，哪条路结束都把监听撤掉
  onTestFinished(() => window.removeEventListener("message", on));
  const button = document.body.appendChild(document.createElement("button"));
  button.textContent = "打开测试窗口";
  button.onclick = () => {
    popup.win = window.open(`/tests/ui/window-billing.html${query}`, "_blank");
  };
  try {
    await page.getByRole("button", { name: "打开测试窗口" }).click();
  } finally {
    button.remove();
  }
  const win = popup.win;
  if (!win) throw new Error("浏览器未打开测试窗口");
  onTestFinished(async () => {
    win.close();
    await expect.poll(() => win.closed).toBe(true);
  });
  await ready;
  expect(win.billingTest?.ready()).toBe(true);
  return { win, app: win.billingTest! };
}

test("弹出窗口镜像从离线变在线，不向主窗口发订阅和工单查询", async () => {
  const { win, app } = await openBillingWindow("?popout=details");
  const folder = () => win.document.querySelector(".popout-root")?.textContent;
  await app.status("offline");
  await expect.poll(folder).toBe("offline");
  await app.status("online");
  await expect.poll(folder).toBe("online");
  expect(app.requests()).toEqual([]);
});

test("主窗口每次从离线变在线只查一次订阅和工单", async () => {
  const { app } = await openBillingWindow();
  await app.status("offline");
  expect(app.requests()).toEqual([]);
  await app.status("online");
  await app.status("online");
  await expect.poll(() => app.requests()).toEqual(["sub_get", "ticket_list"]);
  await app.status("offline");
  await app.status("online");
  await expect.poll(() => app.requests()).toEqual(["sub_get", "ticket_list", "sub_get", "ticket_list"]);
});
