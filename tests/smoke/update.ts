// 更新测试的页面部分，由 update.mjs 打包并启动。
// 旧版里：自己查到新版 → 点更新，第一次给的是坏包，要被签名核对拦下 → 再点，装好重启。新版里：确认版本、没有再提示。
// 结果在数据目录的 test/update.json，截图是 test/update-*.png。
import "../../src/main";
import { getVersion } from "@tauri-apps/api/app";
import * as native from "../../src/native";
import { checkAppUpdate, useAppUpdate } from "../../src/app-update";
import { useC2 } from "../../src/store";

const FILE = "test/update.json";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, f: () => unknown, ms = 60_000) {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(100)) if (await f()) return;
  throw new Error(`等不到：${what}`);
}
const out = (r: unknown) => native.writeData(FILE, JSON.stringify(r, null, 2));
const shot = async (n: string) => {
  await sleep(400);
  const s = await native.snapshot({});
  await native.call("fs.write", { path: `test/update-${n}.png`, b64: s.png });
};
const bar = () => document.querySelector<HTMLElement>('[aria-label="Urd 更新"]');
const click = (root: ParentNode, text: string) => {
  const b = [...root.querySelectorAll("button")].find((x) => x.textContent === text);
  if (!b) throw new Error(`没有按钮：${text}`);
  b.click();
};
const update = async () => {
  click(bar()!, "更新并重启");
  await until("确认框", () => document.querySelector(".dlg"));
  click(document.querySelector(".dlg")!, "更新");
};

async function main() {
  const version = await getVersion();
  if (version !== "0.0.1") {
    const R = JSON.parse(await native.readText(`${(await native.hello())!.dataDir}/${FILE}`, 65536));
    await checkAppUpdate(true);
    useC2.getState().openSettings("general");
    await shot("new");
    await out({ ...R, after: version, bar: !!bar(), note: useAppUpdate.getState().note, done: true });
    return;
  }
  await until("更新横条", bar);
  await shot("bar");
  const found = useAppUpdate.getState().version;
  await update();
  await until("坏包被拦下", () => useAppUpdate.getState().bad);
  const refused = useAppUpdate.getState().note;
  await shot("refused");
  await out({ before: version, found, refused });
  await update();
  await until("下载进度", () => useAppUpdate.getState().got > 0);
  await shot("progress");
}
main().catch((e) => out({ crash: String(e) }));
