import { fake, push } from "../unit/fake-tauri";
import { expect, test } from "vitest";
import { PRIVACY_VERSION } from "../../src/core/privacy-text";

const asked = () => fake.sent.filter((m) => m.t === "account_get").length;

// 模型版本号在 account 里。登录状态一天只问一次，版本号每次打开都要问：服务器可能已经换了更新的模型
test("今天问过登录状态，重新打开仍会问一次 account，断线重连不再问", async () => {
  localStorage.setItem("c2desk-login-day", new Date().toDateString());
  fake.prefs.privacy = PRIVACY_VERSION;
  const { initCore } = await import("../../src/core/conn");
  const init = initCore(() => {});
  await import("../../src/store");
  await init;
  await push("c2ly-status", "online");
  await expect.poll(asked).toBe(1);
  await push("c2ly-status", "offline");
  fake.sent.length = 0;
  await push("c2ly-status", "online");
  // 重连后照常拉会话列表，说明这次上线已经处理过
  await expect.poll(() => fake.sent.some((m) => m.t === "chat_list")).toBe(true);
  expect(asked()).toBe(0);
});
