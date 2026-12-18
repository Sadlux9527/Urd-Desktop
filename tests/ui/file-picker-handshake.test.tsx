// 原生通道在、但握手（hello）没成的窗口：选文件照样直接问原生，不因为握手没成就当成「没有原生选文件」。
import { conv, fake, list, show } from "./mount";
import { afterEach, beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Composer } from "../../src/components/Composer";
import { IS_WIN } from "../../src/paths";
import { useC2 } from "../../src/store";

let dlg: () => unknown = () => ({ cancelled: true });
let dlgCalls = 0,
  browserClicks = 0,
  seq = 0;
const onBrowserPick = (e: Event) => {
  if (e.target instanceof HTMLInputElement && e.target.type === "file") {
    e.preventDefault();
    browserClicks++;
  }
};

beforeEach(async () => {
  dlgCalls = browserClicks = 0;
  fake.on.native = ({ op }) => {
    if (op === "hello") throw "握手没成";
    if (op === "dlg.open") {
      dlgCalls++;
      return dlg();
    }
    return {};
  };
  document.addEventListener("click", onBrowserPick, true);
  const id = `hs-${++seq}`;
  await list(conv(id, "选文件测试"));
  useC2.getState().open(id);
});

afterEach(() => {
  document.removeEventListener("click", onBrowserPick, true);
  delete fake.on.native;
  fake.prefs.folders = [];
  useC2.setState((s) => ({ prefs: { ...s.prefs, folders: [] } }));
});

const notes = () => useC2.getState().items.flatMap((i) => (i.k === "note" ? [i.text] : []));
const pickInComposer = async () => {
  await userEvent.click(page.getByRole("button", { name: "添加附件、技能或工作树" }));
  await userEvent.click(page.getByRole("menuitem", { name: /添加文件/ }));
};

test("握手没成但选文件可用：选工作区文件夹照样走原生，选中的加进列表", async () => {
  const picked = IS_WIN ? "C:\\work\\picked-repo" : "/work/picked-repo";
  dlg = () => ({ paths: [picked] });
  await useC2.getState().pickWorkspace();
  expect(dlgCalls).toBe(1);
  expect(useC2.getState().prefs.folders).toEqual([picked]);
});

test("有通道但没有选文件这个操作：照旧提示实际的错误，不退回浏览器文件框", async () => {
  dlg = () => {
    throw "unknown op dlg.open";
  };
  await show(<Composer />);
  await pickInComposer();
  await expect.poll(notes).toEqual(["打不开选文件窗口：unknown op dlg.open"]);
  expect([dlgCalls, browserClicks]).toEqual([1, 0]);
});
