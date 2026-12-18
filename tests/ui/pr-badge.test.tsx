import { conv, fake, list, show } from "./mount";
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { useC2 } from "../../src/store";
import { Header } from "../../src/components/Header";

const pr = (number: number) => ({ code: 0, out: JSON.stringify({ number, title: "测试", state: "OPEN" }) });

test("换项目后旧 PR 晚到，刷新仍显示当前项目的新结果", async () => {
  const calls: string[] = [];
  let release!: () => void;
  const first = new Promise<void>((resolve) => {
    release = resolve;
  });
  fake.on.run_shell = async ({ root, command }) => {
    if (!command.startsWith("gh pr view ")) return { code: 1, out: "" };
    calls.push(root);
    if (root === "/one") {
      await first;
      return pr(11);
    }
    return pr(calls.length === 2 ? 22 : 23);
  };
  try {
    await list(conv("one", "one", { folder: "/one" }), conv("two", "two", { folder: "/two" }));
    useC2.getState().open("one");
    await show(<Header sideHidden={false} onToggleSide={() => {}} />);
    await expect.poll(() => calls.slice()).toEqual(["/one"]);
    useC2.getState().open("two");
    const chip = page.getByRole("button", { name: /PR #22/ });
    await expect.element(chip).toBeVisible();
    release();
    await chip.click();
    await page.getByRole("button", { name: /刷新/ }).click();
    await expect.element(page.getByRole("button", { name: /PR #23/ })).toBeVisible();
    expect(calls).toEqual(["/one", "/two", "/two"]);
  } finally {
    release();
    delete fake.on.run_shell;
  }
});
