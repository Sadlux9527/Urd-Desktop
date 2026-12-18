// 右侧成品页：文件在假硬盘上，表格成品的页面真的跑在 iframe 里。
import { fake, show } from "./mount";
import { emit } from "@tauri-apps/api/event";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useArtifacts } from "../../src/artifacts/store";
import { ArtifactsTab, previewCodeBlock } from "../../src/components/ArtifactView";
import { popOut, startChildMirror } from "../../src/popout";
import { encode } from "../../src/popout-link";
import { disk, put, textOf, useDisk } from "./disk";

const dir = "/data/artifacts/a1234567";
const meta = (id: string) =>
  JSON.stringify({
    id,
    title: id,
    kind: "sheet",
    session: null,
    current: 1,
    versions: [{ n: 1, kind: "sheet", at: 1, chars: 1 }],
    created: 1,
    updated: 1,
  });
const posted: any[] = [];
/** 只有成品数据（data.json）写不进去 */
let writeFails = false;
/** 界面写的是数据目录里的相对路径 */
function artDisk() {
  posted.length = 0;
  writeFails = false;
  useDisk({
    "fs.write": ({ path, text }: any) => {
      if (writeFails && path.endsWith("data.json")) throw new Error(`写不进去：${path}`);
      put("/data/" + path, text);
      return { path, length: text.length };
    },
    "fs.list": () => ({
      entries: [
        ...new Set([...disk.keys()].filter((p) => p.startsWith("/data/artifacts/")).map((p) => p.split("/")[3])),
      ].map((name) => ({ name, type: "dir" })),
    }),
    "fs.remove": () => null,
    hello: () => ({
      bundleId: "test",
      platform: "mac",
      dataDir: "/data",
      win: 0,
      ops: ["fs.stat", "fs.read", "fs.write", "fs.list", "fs.remove", "win.open", "win.post"],
      limits: { readMax: 8 << 20 },
    }),
    "win.hello": () => ({ win: 21 }),
    "win.open": () => ({ id: 21 }),
    "win.post": ({ to, msg }: any) => {
      posted.push({ to, msg: JSON.parse(msg.j) });
      return null;
    },
  });
  useArtifacts.setState({ list: [], openId: null, loaded: false });
}

test("表格刚改完一格就点「存成新版本」：改的也在里面", async () => {
  artDisk();
  put(`${dir}/meta.json`, meta("a1234567"));
  put(`${dir}/v1/source.csv`, "名字,数量\r\n苹果,3\r\n");
  await show(<ArtifactsTab />);
  const frame = page.frameLocator(page.getByTitle("成品：a1234567"));
  await userEvent.dblClick(frame.getByText("苹果"));
  await userEvent.keyboard("梨子");
  await userEvent.click(page.getByRole("button", { name: "存成新版本" }));
  await expect.element(page.getByText(/编辑存成了 v2/)).toBeVisible();
  expect(textOf(`${dir}/v2/source.csv`)).toContain("梨子");
});

test("表格改的没存上（写盘失败）就点「存成新版本」：说没存上，不拿盘上的旧编辑建新版", async () => {
  artDisk();
  put(`${dir}/meta.json`, meta("a1234567"));
  put(`${dir}/v1/source.csv`, "名字,数量\r\n苹果,3\r\n");
  await show(<ArtifactsTab />);
  const frame = page.frameLocator(page.getByTitle("成品：a1234567"));
  // 先改一格、存上：盘上有一份旧编辑
  await userEvent.dblClick(frame.getByText("苹果"));
  await userEvent.keyboard("梨子{Enter}");
  await expect.poll(() => disk.has(`${dir}/data.json`) && textOf(`${dir}/data.json`).includes("梨子")).toBe(true);
  writeFails = true;
  await userEvent.dblClick(frame.getByText("苹果梨子"));
  await userEvent.keyboard("桃子");
  await userEvent.click(page.getByRole("button", { name: "存成新版本" }));
  await expect.element(page.getByText(/没存上/)).toBeVisible();
  expect(disk.has(`${dir}/v2/source.csv`)).toBe(false);
});

test("成品页弹出去以后点「预览成品」：那个窗口打开新存的成品", async () => {
  artDisk();
  await popOut("artifacts");
  await emit("c2native", { type: "win.message", from: 21, msg: encode({ t: "ready" }) });
  await show(
    <div className="code" data-art="svg">
      <code>{"<svg/>"}</code>
      <button type="button">预览成品</button>
    </div>,
  );
  await previewCodeBlock(page.getByRole("button").element() as HTMLElement, null);
  const id = useArtifacts.getState().openId;
  await expect
    .poll(() => posted.filter((m) => m.msg.t === "artifact"))
    .toEqual([{ to: 21, msg: { t: "artifact", id } }]);

  // 弹出窗口那一侧：列表里原来没有它
  useArtifacts.setState({ list: [], openId: null, loaded: true });
  startChildMirror();
  await emit("c2native", { type: "win.message", from: 0, msg: encode({ t: "artifact", id: id! }) });
  await expect.poll(() => useArtifacts.getState().openId).toBe(id);
  expect(useArtifacts.getState().list.map((m) => m.id)).toEqual([id]);
  delete fake.on.native;
});
