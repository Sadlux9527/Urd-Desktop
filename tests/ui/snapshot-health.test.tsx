import { fake, show } from "./mount";
import { expect, onTestFinished, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { put, useDisk } from "./disk";
import { SettingsModal } from "../../src/components/Settings";
import { useC2 } from "../../src/store";

async function open() {
  useC2.getState().openSettings("general");
  await show(<SettingsModal />);
  const tab = page.getByRole("button", { name: "工作区快照" });
  await expect.element(tab).toBeVisible();
  await userEvent.click(tab);
}

test("问题工作区在前，仓库大小逐步显示，刷新重新量", async () => {
  let release!: () => void,
    mb = 3;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  useDisk({
    "fs.list": () => ({
      entries: ["good.git", "good.meta.json", "bad.git", "bad.meta.json", "orphan.git"].map((name) => ({
        name,
        type: name.endsWith(".git") ? "dir" : "file",
      })),
    }),
    "fs.usage": async ({ sizeOf }) => {
      if (!sizeOf) return { freeBytes: 12 * 1024 ** 3, totalBytes: 64 * 1024 ** 3 };
      if (sizeOf.endsWith("orphan.git")) await waiting;
      return { sizeBytes: mb * 1024 ** 2, tempPackCount: sizeOf.endsWith("bad.git") ? 2 : 0, tempPackBytes: 1024 };
    },
  });
  put(
    "/data/snapshots/good.meta.json",
    JSON.stringify({ folder: "/good", snapshots: [{ kind: "turn", session: "s", atMs: Date.now() }] }),
  );
  put(
    "/data/snapshots/bad.meta.json",
    JSON.stringify({
      folder: `/bad/${"long".repeat(24)}`,
      snapshots: [],
      lastAttempt: { ok: false, atMs: Date.now(), streak: 3, reason: "存文件超时，请用 .gitignore 排除资料" },
    }),
  );
  try {
    await open();
    await expect.element(page.getByText(/剩余 12 GB/)).toBeVisible();
    const first = page.getByRole("article").first();
    await expect.element(first.getByText(/连续 3 轮未拍到/)).toBeVisible();
    await expect.element(first.getByText(/存文件超时，请用 \.gitignore 排除资料/)).toBeVisible();
    await expect.element(page.getByText(/临时打包文件/)).toBeVisible();
    await expect.element(page.getByText(/可还原 1 轮/)).toBeVisible();
    await expect.element(page.getByRole("article", { name: "orphan" }).getByText("仓库 计算中…")).toBeVisible();
    await expect.element(page.getByText(/孤儿仓库/)).toBeVisible();
  } finally {
    release();
  }
  await expect.element(page.getByText(/总占用 9 MB/)).toBeVisible();
  mb = 4;
  await userEvent.click(page.getByRole("button", { name: "刷新" }));
  await expect.element(page.getByText(/总占用 12 MB/)).toBeVisible();
});

test("原生通道不可用时给出说明", async () => {
  const native = fake.on.native;
  onTestFinished(() => {
    fake.on.native = native;
  });
  fake.on.native = () => {
    throw new Error("原生通道不可用");
  };
  await open();
  await expect.element(page.getByText(/这个窗口连不上本机/)).toBeVisible();
});
