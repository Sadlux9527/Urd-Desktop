import { show } from "./mount";
import { emit } from "@tauri-apps/api/event";
import { expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { StandaloneArtifact } from "../../src/components/StandaloneArtifact";
import { put, reads, textOf, useDisk } from "./disk";

const id = "a1_B-9";
const dir = `/data/artifacts/${id}`;
function version(current: number, at = 1) {
  put(
    `${dir}/meta.json`,
    JSON.stringify({
      id,
      title: "小记",
      current,
      versions: [1, 2].map((n) => ({ n, at, kind: "html" })),
    }),
  );
}

test("独立成品在沙箱里存取共享数据，重新聚焦跟随当前版", async () => {
  useDisk({
    "fs.write": ({ path, text }) => {
      put("/data/" + path, text);
      return { path, length: text.length };
    },
  });
  version(1);
  put(
    `${dir}/v1/source.html`,
    `<p>第一版</p><script>
    c2.storage.set("note", "苹果").then(() => document.querySelector("p").textContent = "已保存")
  </script>`,
  );
  put(
    `${dir}/v2/source.html`,
    `<p>第二版</p><script>
    c2.storage.get("note").then(note => document.querySelector("p").textContent = "读到" + note)
  </script>`,
  );
  await show(<StandaloneArtifact id={id} />);
  const iframe = page.getByTitle("成品：小记");
  const frame = page.frameLocator(iframe);
  await expect.element(iframe).toHaveAttribute("sandbox", "allow-scripts");
  // 沙箱跨源，和成品面板测试一样让浏览器在 frame 内实际点击。
  await userEvent.click(frame.getByText("已保存"));
  expect(JSON.parse(textOf(`${dir}/data.json`))).toEqual({ note: "苹果" });
  version(2);
  window.dispatchEvent(new Event("focus"));
  await userEvent.click(frame.getByText("读到苹果"));
});

test("原生聚焦保留未改版的输入，撤掉再加同号版本则刷新", async () => {
  useDisk();
  version(2);
  const source = `${dir}/v2/source.html`;
  put(source, `<button onclick="this.textContent='已编辑'">编辑</button>`);
  await show(<StandaloneArtifact id={id} />);
  const frame = page.frameLocator(page.getByTitle("成品：小记"));
  await userEvent.click(frame.getByText("编辑"));
  reads.length = 0;
  await emit("tauri://focus");
  await expect.poll(() => reads).toContain(`${dir}/meta.json`);
  await userEvent.click(frame.getByText("已编辑"));
  expect(reads).not.toContain(source);
  version(2, 2);
  put(source, "<p>替换后的第二版</p>");
  await emit("tauri://focus");
  await userEvent.click(frame.getByText("替换后的第二版"));
});

test("独立成品不存在时提示删除并提供关闭按钮", async () => {
  const close = vi.fn();
  useDisk({ "win.close": close });
  await show(<StandaloneArtifact id={id} />);
  await expect.element(page.getByText("这个成品已经删除了")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "关闭" }));
  expect(close).toHaveBeenCalledOnce();
});
