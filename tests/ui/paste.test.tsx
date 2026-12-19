// 在输入框里粘贴图片和访达里复制的文件。
import { conv, fake, got, history, list, push, show } from "./mount";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Composer } from "../../src/components/Composer";
import { useDrafts } from "../../src/drafts";
import { resetUploads, useUploads } from "../../src/cloud/upload";
import { useC2 } from "../../src/store";
import * as native from "../../src/native";

const box = page.getByRole("combobox");
const notes = () =>
  useC2
    .getState()
    .items.flatMap((x) => (x.k === "note" ? [x.text] : []))
    .join("\n");
const thumbs = () => [...document.querySelectorAll<HTMLImageElement>(".composer .thumb img")];
const disk: Record<string, Uint8Array> = {}; // 这台电脑上的文件；以 / 结尾的是文件夹
let copied: string[] = []; // 访达里复制了哪些
const bytes = (s: string) => new TextEncoder().encode(s);
/** 浏览器给的粘贴事件：有文件名和内容，没有路径 */
const paste = (at: Element, ...files: File[]) => {
  const d = new DataTransfer();
  for (const f of files) d.items.add(f);
  const e = new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true });
  at.dispatchEvent(e);
  return e;
};
/** 表格软件复制几格：制表符文字、HTML 表格，外加一张预览图 */
const sheet = (at: Element, preview: Blob) => {
  const d = new DataTransfer();
  d.setData("text/plain", "名字\t数量\n苹果\t3");
  d.setData("text/html", "<table><tr><td>名字</td><td>数量</td></tr><tr><td>苹果</td><td>3</td></tr></table>");
  d.items.add(new File([preview], "image.png", { type: "image/png" }));
  const e = new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true });
  at.dispatchEvent(e);
  return e;
};
const smallPng = async () => (await fetch(document.createElement("canvas").toDataURL())).blob();
/** 每收一次粘贴的文件都会先问一次原生剪贴板里的路径 */
const countNative = (op: string) => {
  const original = fake.on.native;
  const calls = { n: 0 };
  fake.on.native = (args) => {
    if (args.op === op) calls.n++;
    return original(args);
  };
  return calls;
};
const finder = (...paths: string[]) => {
  copied = paths;
  return paths.map((p) => new File([(disk[p] as BlobPart) ?? ""], p.replace(/\/$/, "").split("/").pop()!));
};

let big: Blob; // 一张超过 5 MB 的截图
beforeAll(async () => {
  // 普通 canvas：Windows 上的 Playwright WebKit 没有 OffscreenCanvas
  // 保留超过 5 MB 和长边超过 2000 两个条件，不让拖入用例为多余的像素做跨桥编码。
  const c = Object.assign(document.createElement("canvas"), { width: 2600, height: 720 }),
    g = c.getContext("2d")!,
    d = g.createImageData(c.width, c.height);
  for (let i = 0; i < d.data.length; i += 65536)
    crypto.getRandomValues(new Uint8Array(d.data.buffer, i, Math.min(65536, d.data.length - i)));
  for (let i = 3; i < d.data.length; i += 4) d.data[i] = 255;
  g.putImageData(d, 0, 0);
  big = await new Promise<Blob>((ok, bad) =>
    c.toBlob((b) => (b ? ok(b) : bad(new Error("toBlob 没出图"))), "image/png"),
  );
  expect(big.size).toBeGreaterThan(5 * 1024 * 1024);
});

beforeEach(async () => {
  for (const k of Object.keys(disk)) delete disk[k];
  Object.assign(disk, {
    "/u/说明.txt": bytes("你好"),
    "/u/表.csv": bytes("a,b\n1,2"),
    "/u/a.zip": bytes("zip"),
    "/u/资料夹/": bytes(""),
  });
  copied = [];
  fake.on.native = ({ op, args, ...more }: any) => {
    const a = args ?? more;
    if (op === "hello")
      return { bundleId: "test", platform: "mac", dataDir: "/data", ops: ["clip.files"], limits: { readMax: 8 << 20 } };
    if (op === "clip.files")
      return { files: copied.map((p) => ({ path: p.replace(/\/$/, ""), dir: p.endsWith("/"), size: disk[p].length })) };
    const dir = a.path + "/" in disk,
      b = disk[a.path];
    if (op === "fs.stat")
      return { path: a.path, exists: dir || !!b, type: dir ? "dir" : "file", size: b?.length ?? 0, mtimeMs: 1 };
    if (op === "fs.read" && b) {
      const part = b.subarray(a.offset ?? 0, (a.offset ?? 0) + (a.length > 0 ? a.length : b.length));
      return {
        b64: native.bytesToB64(part),
        offset: a.offset ?? 0,
        length: part.length,
        size: b.length,
        eof: (a.offset ?? 0) + part.length >= b.length,
        mtimeMs: 1,
      };
    }
    throw "没有这个操作";
  };
  fake.on.read_attachment = () => {
    throw "larger than 5 MB";
  };
  await push("c2ly-usage", { me: "m1", cloud: true });
  await list(conv("a", "a", { folder: "/w/app", on_computer: true }), conv("b", "云端"));
  useC2.getState().open("a");
  await history("a", []);
  await show(
    <>
      <p>旁边的字</p>
      <input aria-label="别的输入框" />
      <Composer />
    </>,
  );
});
afterEach(() => {
  resetUploads();
  for (const k of Object.keys(fake.on)) delete fake.on[k];
  useDrafts.setState({ buckets: {} });
});

/** 所有草稿里的文字和附件名：异步处理落地了没有 */
const drafted = () =>
  Object.values(useDrafts.getState().buckets)
    .flatMap((b) => [b.text, ...b.atts.map((a) => a.name)])
    .join("\n");
/** 切过去，等输入框换成那个对话的运行位置（a 在本机，b 在云端） */
const switchTo = async (id: "a" | "b") => {
  useC2.getState().open(id);
  await history(id, []);
  await expect
    .poll(() => document.querySelector<HTMLElement>(".placechip")?.dataset.place)
    .toBe(id === "a" ? "computer" : "cloud");
};

function holdNative(op: string) {
  const original = fake.on.native;
  let release!: (result: unknown) => void;
  const pending = new Promise((ok) => {
    release = ok;
  });
  const calls: string[] = [];
  fake.on.native = (args) => {
    calls.push(args.op);
    return args.op === op ? pending : original(args);
  };
  return { release, calls };
}

test("本机粘贴后切到云端：有路径和没路径的文件都留在本机草稿做附件", async () => {
  const clip = holdNative("clip.files");
  const path = "/u/说明.txt";
  paste(box.element(), ...finder(path), new File(["正文"], "另一份.txt"));
  await expect.poll(() => clip.calls).toContain("clip.files");
  await switchTo("b");
  clip.release({ files: [{ path, size: disk[path].length, dir: false }] });
  await expect.poll(drafted).toMatch(/说明.txt[^]*另一份.txt|另一份.txt[^]*说明.txt/);
  await switchTo("a");
  for (const name of ["说明.txt", "另一份.txt"]) {
    await expect.element(page.getByRole("button", { name: `移除 ${name}` })).toBeVisible();
  }
  await switchTo("b");
  await expect.element(page.getByText(/说明.txt|另一份.txt/)).not.toBeInTheDocument();
});

test("本机粘贴后切走：写成 @路径时按发起那个对话的文件夹算相对路径", async () => {
  disk["/w/app/a.zip"] = bytes("zip");
  const clip = holdNative("clip.files");
  paste(box.element(), ...finder("/w/app/a.zip"));
  await expect.poll(() => clip.calls).toContain("clip.files");
  await switchTo("b");
  clip.release({ files: [{ path: "/w/app/a.zip", size: 3, dir: false }] });
  await expect.poll(drafted).toContain("a.zip");
  await switchTo("a");
  await expect.element(box).toHaveValue("@a.zip ");
});

test("云端选文件时切到本机：文件只在云端草稿显示上传卡", async () => {
  await switchTo("b");
  const dialog = holdNative("dlg.open");
  await userEvent.click(page.getByTitle("添加附件、技能或工作树"));
  await userEvent.click(page.getByRole("menuitem", { name: /添加文件/ }));
  await expect.poll(() => dialog.calls).toContain("dlg.open");
  await switchTo("a");
  dialog.release({ paths: ["/u/说明.txt"] });
  await expect.poll(() => useUploads.getState().list.length > 0 || drafted().includes("说明.txt")).toBe(true);
  await switchTo("b");
  await expect.element(page.getByRole("progressbar", { name: "说明.txt 上传进度" })).toBeVisible();
  await switchTo("a");
  await expect.element(page.getByText("说明.txt")).not.toBeInTheDocument();
});

/** 发出去，看服务器收到的图有多大 */
const sentImage = async () => {
  await userEvent.click(box);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(got("chat_send")).toHaveLength(1), { timeout: 8000 });
  const [img] = got("chat_send")[0].images,
    raw = native.b64ToBytes(img.data);
  const bmp = await createImageBitmap(new Blob([raw as BlobPart], { type: img.media_type }));
  const side = Math.max(bmp.width, bmp.height);
  bmp.close();
  return { size: raw.length, side };
};

test("粘贴超过 5 MB 的截图：缩小以后附上，注明缩小过", async () => {
  paste(box.element(), new File([big], "image.png", { type: "image/png" }));
  await vi.waitFor(() => expect(thumbs()).toHaveLength(1), { timeout: 8000 });
  await expect.element(page.getByText("已缩小")).toBeVisible();
  const img = await sentImage();
  expect(img.size).toBeLessThanOrEqual(5 * 1024 * 1024);
  expect(img.side).toBe(2000);
});

test("拖进来的大图也缩小附上，不再写成路径", async () => {
  disk["/u/大图.png"] = new Uint8Array(await big.arrayBuffer());
  const { emit } = await import("@tauri-apps/api/event");
  await emit("tauri://drag-drop", { paths: ["/u/大图.png"] });
  await vi.waitFor(() => expect(thumbs()).toHaveLength(1), { timeout: 8000 });
  await expect.element(box).toHaveValue("");
  expect((await sentImage()).side).toBe(2000);
});

test("粘贴的图打不开：说明原因，不是没反应", async () => {
  paste(box.element(), new File([new Uint8Array(6 << 20)], "坏图.png", { type: "image/png" }));
  await vi.waitFor(() => expect(notes()).toContain("坏图.png"));
  expect(thumbs()).toHaveLength(0);
});

test("从表格复制：文字交给输入框自己插，预览图不收；之后截图照旧成附件", async () => {
  const clip = countNative("clip.files");
  const png = await smallPng();
  expect(sheet(box.element(), png).defaultPrevented).toBe(false);
  paste(box.element(), new File([png], "截图.png", { type: "image/png" }));
  await vi.waitFor(() => expect(thumbs()).toHaveLength(1));
  expect(clip.n).toBe(1);
});

test("焦点不在输入框时粘贴表格：照旧不管，不收预览图也不抢焦点", async () => {
  const clip = countNative("clip.files");
  (document.activeElement as HTMLElement)?.blur();
  const aside = page.getByText("旁边的字").element();
  expect(sheet(aside, await smallPng()).defaultPrevented).toBe(false);
  paste(aside, ...finder("/u/说明.txt"));
  await expect.element(page.getByText("说明.txt")).toBeVisible();
  expect(clip.n).toBe(1);
  expect(thumbs()).toHaveLength(0);
});

test("访达里复制几个文件再粘贴：和拖进来一样，按原路径处理", async () => {
  paste(box.element(), ...finder("/u/说明.txt", "/u/表.csv", "/u/a.zip", "/u/资料夹/"));
  await expect.element(box).toHaveValue("@/u/a.zip @/u/资料夹/ ");
  await expect.element(page.getByText("说明.txt")).toBeVisible();
  await expect.element(page.getByText("表.csv")).toBeVisible();
  expect(Object.values(useDrafts.getState().buckets).flatMap((b) => b.atts.map((a) => a.path))).toEqual([
    "/u/说明.txt",
    "/u/表.csv",
  ]);
});

test("剪贴板里的路径和粘贴的不是同一份：不乱认", async () => {
  copied = ["/u/a.zip"];
  paste(box.element(), new File(["别的内容"], "别的.txt"));
  await expect.element(page.getByText("别的.txt")).toBeVisible();
  await expect.element(box).toHaveValue("");
});

test("没点输入框也能粘贴文件；光标在别的输入框里就不管", async () => {
  (document.activeElement as HTMLElement)?.blur();
  const before = new Event("beforepaste", { bubbles: true, cancelable: true });
  page.getByText("旁边的字").element().dispatchEvent(before);
  expect(before.defaultPrevented).toBe(true); // 不拦这个，WebKit 的「粘贴」菜单是灰的
  paste(page.getByText("旁边的字").element(), ...finder("/u/说明.txt"));
  await expect.element(page.getByText("说明.txt")).toBeVisible();
  await expect.element(box).toHaveFocus();

  const other = page.getByLabelText("别的输入框").element();
  expect(paste(other, ...finder("/u/表.csv")).defaultPrevented).toBe(false);
  await new Promise((ok) => setTimeout(ok, 100));
  expect(document.body.textContent).not.toContain("表.csv");
});
