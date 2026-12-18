// 页面报的错交给 Rust 写日志；上次意外退出的话，启动时提示一次，能打开记录所在的文件夹。
import { fake, show } from "./mount";
import { expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { noticeLastCrash, reportError, watchErrors } from "../../src/error-report";

const logged: string[] = [];
fake.on.log_error = (a) => {
  logged.push(a.text);
  return null;
};

test("未处理的错误和 Promise 拒绝写进日志，同一个错只写一次", async () => {
  watchErrors();
  const quiet = (e: Event) => e.preventDefault(); // 别让测试框架把这两个当成真的未处理错误
  addEventListener("error", quiet);
  addEventListener("unhandledrejection", quiet);
  try {
    dispatchEvent(new ErrorEvent("error", { error: new Error("测试用的错"), message: "测试用的错", cancelable: true }));
    dispatchEvent(
      new PromiseRejectionEvent("unhandledrejection", {
        promise: Promise.resolve(),
        reason: new Error("测试用的拒绝"),
        cancelable: true,
      }),
    );
    reportError("render", new Error("测试用的错"));
  } finally {
    removeEventListener("error", quiet);
    removeEventListener("unhandledrejection", quiet);
  }
  await vi.waitFor(() => expect(logged.some((t) => t.includes("测试用的拒绝"))).toBe(true));
  expect(logged.filter((t) => t.includes("测试用的错"))).toHaveLength(1);
  expect(logged.find((t) => t.includes("测试用的错"))).toMatch(/^\[error\] Error: 测试用的错/);
});

test("上次意外退出：提示一次，点了打开记录所在的文件夹", async () => {
  const file = "C:/logs/crash-1.txt";
  let pending: string | null = file;
  fake.on.last_crash = () => {
    const f = pending;
    pending = null;
    return f;
  };
  const reveal: string[] = [];
  fake.on.native = (a) => {
    if (a.op === "ws.reveal") reveal.push(a.args.path);
    return {};
  };
  try {
    await show(<div />);
    void noticeLastCrash();
    await expect.element(page.getByText("上次 Urd 意外退出了")).toBeVisible();
    await expect.element(page.getByText(file, { exact: false })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "打开所在文件夹" }));
    await vi.waitFor(() => expect(reveal).toEqual([file]));
    await noticeLastCrash(); // 第二次没有报告，不再问
    await vi.waitFor(() => expect(document.body.textContent).not.toContain("意外退出"));
  } finally {
    delete fake.on.last_crash;
    delete fake.on.native;
  }
});
