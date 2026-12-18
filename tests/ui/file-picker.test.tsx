import { chat, conv, fake, got, list, show } from "./mount";
import { afterEach, beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { CloudFilesTab } from "../../src/components/CloudPanel";
import { Composer } from "../../src/components/Composer";
import { IS_WIN } from "../../src/paths";
import { useC2 } from "../../src/store";

const b64 = (s: string) => btoa(s);

function interceptFileInput(input: HTMLInputElement, files: File[] = []) {
  let clicks = 0;
  const onClick = (e: MouseEvent) => {
    e.preventDefault();
    clicks++;
    if (files.length) {
      const dt = new DataTransfer();
      for (const f of files) dt.items.add(f);
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }
  };
  input.addEventListener("click", onClick);
  return {
    get clicks() {
      return clicks;
    },
    off() {
      input.removeEventListener("click", onClick);
    },
  };
}

let dlgHandler: (args: Record<string, unknown>) => unknown = () => ({ cancelled: true });
let dlgCalls: Record<string, unknown>[] = [];
let filesOnDisk: Record<string, string> = {};
let seq = 0;

beforeEach(async () => {
  (globalThis as { isTauri?: boolean }).isTauri = true;
  dlgCalls = [];
  dlgHandler = () => ({ cancelled: true });
  filesOnDisk = {
    "/work/note.txt": "native note content",
    "/work/cloud.txt": "native cloud payload",
  };
  fake.on.native = ({ op, args }) => {
    const a = (args ?? {}) as Record<string, unknown>;
    if (op === "hello") {
      return {
        bundleId: "test",
        platform: "mac",
        dataDir: "/data",
        ops: ["dlg.open", "fs.stat", "fs.read"],
        limits: { readMax: 8 << 20 },
      };
    }
    if (op === "dlg.open") {
      dlgCalls.push(a);
      return dlgHandler(a);
    }
    if (op === "fs.stat") {
      const p = String(a.path || "");
      const body = filesOnDisk[p];
      if (body === undefined) return { exists: false, path: p };
      return { exists: true, path: p, type: "file", size: body.length, mtimeMs: 1 };
    }
    if (op === "fs.read") {
      const p = String(a.path || "");
      const body = filesOnDisk[p] ?? "";
      return { b64: b64(body), offset: 0, length: body.length, size: body.length, eof: true, mtimeMs: 1 };
    }
    return {};
  };
  fake.on.control = ({ msg }) => {
    fake.sent.push(msg);
    if (msg.t === "file_list") {
      queueMicrotask(() => {
        void chat({ t: "event", kind: "file_list", text: JSON.stringify({ id: msg.id, entries: [], more: false }) });
      });
    }
    if (msg.t === "file_put") {
      queueMicrotask(() => {
        void chat({
          t: "event",
          kind: "file_done",
          text: JSON.stringify({ id: msg.id, path: msg.name, name: msg.name }),
        });
      });
    }
    return null;
  };
  const id = `fp-${++seq}`;
  await list(conv(id, "选文件测试"));
  useC2.getState().open(id);
});

afterEach(() => {
  (globalThis as { isTauri?: boolean }).isTauri = true;
  delete fake.on.native;
  delete fake.on.control;
  fake.prefs.folders = [];
});

test("输入框加附件：原生能选走原生，取消不做事，无原生通道退回浏览器文件框，真报错提示不退回", async () => {
  await show(<Composer />);
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  const openMenuAndPick = async () => {
    await userEvent.click(page.getByRole("button", { name: "添加附件、技能或工作树" }));
    await userEvent.click(page.getByRole("menuitem", { name: /添加文件/ }));
  };

  // 1. 原生取消：不触发浏览器文件框、不加附件、不报错
  const cancelSpy = interceptFileInput(input);
  try {
    dlgHandler = () => ({ cancelled: true });
    await openMenuAndPick();
    await expect.poll(() => dlgCalls.length).toBe(1);
    expect(dlgCalls[0]).toMatchObject({ multiple: true, title: "选择要附上的文件" });
    expect(cancelSpy.clicks).toBe(0);
    expect(document.querySelectorAll(".att-chip").length).toBe(0);
    expect(useC2.getState().items.filter((i) => i.k === "note")).toEqual([]);
  } finally {
    cancelSpy.off();
  }

  // 2. 原生能选：走原生、不触发浏览器文件框、附件出现在输入框里
  const pickSpy = interceptFileInput(input);
  try {
    dlgHandler = () => ({ paths: ["/work/note.txt"] });
    await openMenuAndPick();
    await expect.element(page.getByText("note.txt")).toBeVisible();
    expect(dlgCalls.length).toBe(2);
    expect(pickSpy.clicks).toBe(0);
  } finally {
    pickSpy.off();
  }

  // 3. 没有原生通道（浏览器模式）：不调 dlg.open，退回浏览器文件框并附上选中的文件
  const fallbackSpy = interceptFileInput(input, [new File(["web file"], "browser-pick.txt", { type: "text/plain" })]);
  try {
    (globalThis as { isTauri?: boolean }).isTauri = false;
    await openMenuAndPick();
    await expect.poll(() => fallbackSpy.clicks).toBe(1);
    await expect.element(page.getByText("browser-pick.txt")).toBeVisible();
    expect(dlgCalls.length).toBe(2);
    expect(useC2.getState().items.filter((i) => i.k === "note")).toEqual([]);
  } finally {
    (globalThis as { isTauri?: boolean }).isTauri = true;
    fallbackSpy.off();
  }

  // 4. 原生真正报错：不退回浏览器文件框，记录错误提示
  const errSpy = interceptFileInput(input);
  try {
    dlgHandler = () => {
      throw "对话框异常";
    };
    await openMenuAndPick();
    await expect
      .poll(() => useC2.getState().items.some((i) => i.k === "note" && i.text.includes("打不开选文件窗口：对话框异常")))
      .toBe(true);
    expect(errSpy.clicks).toBe(0);
  } finally {
    errSpy.off();
  }
});

test("云端面板上传：原生能选走原生，取消不做事，无原生通道退回浏览器文件框，真报错提示不退回", async () => {
  await show(<CloudFilesTab head={<span>云端</span>} />);
  const input = document.querySelector<HTMLInputElement>("input.p-cloud-pick")!;
  const uploadBtn = page.getByRole("button", { name: "上传…" });

  // 1. 原生取消
  const cancelSpy = interceptFileInput(input);
  try {
    dlgHandler = () => ({ cancelled: true });
    await userEvent.click(uploadBtn);
    await expect.poll(() => dlgCalls.length).toBe(1);
    expect(dlgCalls[0]).toMatchObject({ multiple: true, title: "选择要发到云端的文件" });
    expect(cancelSpy.clicks).toBe(0);
    expect(got("file_put")).toEqual([]);
    expect(useC2.getState().items.filter((i) => i.k === "note")).toEqual([]);
  } finally {
    cancelSpy.off();
  }

  // 2. 原生能选：直接走原生读盘并上传
  const pickSpy = interceptFileInput(input);
  try {
    dlgHandler = () => ({ paths: ["/work/cloud.txt"] });
    await userEvent.click(uploadBtn);
    await expect.poll(() => got("file_put").length).toBe(1);
    expect(got("file_put")[0]).toMatchObject({
      t: "file_put",
      name: "cloud.txt",
      data: b64("native cloud payload"),
      last: true,
    });
    expect(pickSpy.clicks).toBe(0);
  } finally {
    pickSpy.off();
  }

  // 3. 没有原生通道：退回浏览器文件框并上传选中的文件
  const fallbackSpy = interceptFileInput(input, [new File(["from browser"], "web-cloud.txt", { type: "text/plain" })]);
  try {
    (globalThis as { isTauri?: boolean }).isTauri = false;
    await userEvent.click(uploadBtn);
    await expect.poll(() => fallbackSpy.clicks).toBe(1);
    await expect.poll(() => got("file_put").length).toBe(2);
    expect(got("file_put")[1]).toMatchObject({
      t: "file_put",
      name: "web-cloud.txt",
      data: b64("from browser"),
      last: true,
    });
    expect(dlgCalls.length).toBe(2);
    expect(useC2.getState().items.filter((i) => i.k === "note")).toEqual([]);
  } finally {
    (globalThis as { isTauri?: boolean }).isTauri = true;
    fallbackSpy.off();
  }

  // 4. 原生真正报错：不退回浏览器文件框，写错误提示
  const errSpy = interceptFileInput(input);
  try {
    dlgHandler = () => {
      throw "对话框异常";
    };
    await userEvent.click(uploadBtn);
    await expect
      .poll(() => useC2.getState().items.some((i) => i.k === "note" && i.text.includes("打不开选文件窗口：对话框异常")))
      .toBe(true);
    expect(errSpy.clicks).toBe(0);
  } finally {
    errSpy.off();
  }
});

test("选择工作区文件夹共用 pickFiles：选中时加入列表，取消时不变", async () => {
  dlgHandler = () => ({ cancelled: true });
  await useC2.getState().pickWorkspace();
  expect(dlgCalls[0]).toMatchObject({ dirsOnly: true, title: "选择工作区文件夹" });
  expect(useC2.getState().prefs.folders).toEqual([]);

  // 原生在各个平台上给的就是那个平台的写法
  const picked = IS_WIN ? "C:\\work\\picked-repo" : "/work/picked-repo";
  dlgHandler = () => ({ paths: [picked] });
  await useC2.getState().pickWorkspace();
  expect(useC2.getState().prefs.folders).toEqual([picked]);
});
