// 回答里写 [说明.md](docs/说明.md)：点了在右侧打开项目里的这个文件（官方 0.1.58 的 fileLink）。
import { conv, history, list, show } from "./mount";
import { put, useDisk } from "./disk";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Chat } from "../../src/components/Chat";
import { useC2 } from "../../src/store";
import { seal, stats, text, user } from "../unit/events";

test("回答里的项目文件链接：点了在右侧打开这个文件", async () => {
  useDisk();
  put("/work/docs/说明.md", "# 说明\n");
  await list(conv("fl", "文件链接", { folder: "/work" }));
  useC2.getState().open("fl");
  await show(<Chat />);
  await history(
    "fl",
    seal([
      user("写在哪了"),
      text("写在 [说明.md](docs/%E8%AF%B4%E6%98%8E.md) 里，网页版见 [官网](https://example.com)。"),
      stats(),
    ]),
  );
  const link = page.getByRole("link", { name: "说明.md", exact: true });
  await expect.element(link).toBeVisible();
  await userEvent.click(link);
  await expect.poll(() => useC2.getState().panelFile).toBe("docs/说明.md");
});
