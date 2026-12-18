import { conv, fake, got, hide, list, push, show } from "./mount";
import { afterEach, beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { emit } from "@tauri-apps/api/event";
import App from "../../src/App";
import { IMAGE_LIMIT } from "../../src/attach/image";
import { useC2 } from "../../src/store";
import { useDrafts } from "../../src/drafts";
import { IS_WIN } from "../../src/paths";

const box = page.getByRole("combobox");
const folder = IS_WIN ? "C:\\proj\\示例" : "/proj/示例";
const intent = { folder, prompt: "帮我看看" };
async function showReady(queue: object[] = []) {
  let taken = false;
  fake.on.take_open_intents = () => {
    taken = true;
    return queue;
  };
  await show(<App />, false);
  await expect.poll(() => taken).toBe(true);
}
const open = (payload: object) => emit("urd-open-intent", payload);
let initial: ReturnType<typeof useC2.getState>;

beforeEach(() => {
  initial = useC2.getState();
  useDrafts.getState().setText("c1::__new__", "");
});
afterEach(async () => {
  hide();
  useC2.getState().closeSettings();
  delete fake.on.take_open_intents;
  delete fake.on.quick_entry_read;
  delete fake.on.quick_entry_delete;
  useDrafts.getState().setImgs("c1::__new__", []);
  delete fake.on.set_folders;
  fake.prefs.folders = initial.prefs.folders;
  useC2.setState({
    prefs: initial.prefs,
    prefsLoaded: initial.prefsLoaded,
    folder: initial.folder,
    error: initial.error,
  });
  await push("c2ly-status", "online");
});

async function checkDraft(text = intent.prompt) {
  await expect.element(box).toHaveValue(text);
  await expect.element(page.getByRole("main").getByRole("button", { name: "示例", exact: true })).toBeVisible();
  await expect.element(box).toHaveFocus();
  await expect.poll(() => (box.element() as HTMLTextAreaElement).selectionStart).toBe(text.length);
  expect(got("chat_send")).toEqual([]);
}

test("冷启动取出原生队列，选中并保存工作区，只填草稿", async () => {
  await showReady([intent]);
  await checkDraft();
  expect(fake.prefs.folders).toEqual([folder]);
});

test("截图读完即删，缩小后追加到已有草稿，文字照填不发送", async () => {
  const canvas = document.createElement("canvas");
  canvas.width = 2400;
  const original = canvas.toDataURL();
  const deleted: string[] = [];
  fake.on.quick_entry_read = async ({ path }) => {
    expect(path).toBe("shot.png");
    return (await fetch(original)).arrayBuffer();
  };
  fake.on.quick_entry_delete = ({ path }) => deleted.push(path);
  useDrafts
    .getState()
    .setImgs("c1::__new__", [{ url: original, media_type: "image/png", data: original.split(",")[1] }]);
  await showReady([{ ...intent, images: ["shot.png"] }]);
  await expect.poll(() => document.querySelectorAll(".thumb img").length).toBe(2);
  const [old, shot] = document.querySelectorAll<HTMLImageElement>(".thumb img");
  expect(old.src).toBe(original);
  await shot.decode();
  expect(shot.naturalWidth).toBeLessThan(canvas.width);
  expect(deleted).toEqual(["shot.png"]);
  await checkDraft();
});

test("临时图片消失只提示一次，不尝试删除，文字照填", async () => {
  fake.on.quick_entry_read = () => {
    throw new Error("not found");
  };
  const deleted: string[] = [];
  fake.on.quick_entry_delete = ({ path }) => {
    deleted.push(path);
    throw new Error("not found");
  };
  await showReady([{ ...intent, images: ["gone.png", "missing.png"] }]);
  await checkDraft();
  expect(deleted).toEqual([]);
  await expect.element(page.getByText("有图片无法读取，未附上（点击关闭）")).toBeVisible();
  expect(page.getByText(/临时图片未能清理/).query()).toBeNull();
});

test("已有草稿图只补到上限，提示超出并清理所有读过的图", async () => {
  const canvas = document.createElement("canvas");
  const old = canvas.toDataURL();
  canvas.getContext("2d")!.fillRect(0, 0, 10, 10);
  const first = canvas.toDataURL();
  useDrafts.getState().setImgs(
    "c1::__new__",
    Array.from({ length: IMAGE_LIMIT - 1 }, () => ({ url: old, media_type: "image/png", data: old.split(",")[1] })),
  );
  fake.on.quick_entry_read = async ({ path }) => (await fetch(path === "first.png" ? first : old)).arrayBuffer();
  const deleted: string[] = [];
  fake.on.quick_entry_delete = ({ path }) => deleted.push(path);
  await showReady([{ ...intent, images: ["first.png", "extra.png"] }]);
  await checkDraft();
  expect(Array.from(document.querySelectorAll<HTMLImageElement>(".thumb img"), (img) => img.src)).toEqual([
    ...Array(IMAGE_LIMIT - 1).fill(old),
    first,
  ]);
  expect(deleted).toEqual(["first.png", "extra.png"]);
  await expect
    .element(page.getByText(`一条消息最多带 ${IMAGE_LIMIT} 张图，超出的图片未附上（点击关闭）`))
    .toBeVisible();
});

test("从已有对话和设置页切回新对话", async () => {
  await list(conv("s1"));
  useC2.getState().open("s1");
  useC2.getState().openSettings("general");
  await showReady();
  const settings = page.getByRole("switch", { name: "允许联网" });
  await expect.element(settings).toBeVisible();
  await open(intent);
  await expect.element(settings).not.toBeInTheDocument();
  await checkDraft();
});

test("离线时也能切换工作区和填草稿", async () => {
  await push("c2ly-status", "stopped");
  await showReady();
  await open(intent);
  await checkDraft();
});

test("文件夹不存在时显示提示并保留提示词", async () => {
  await showReady();
  await open({ warning: "找不到指定的文件夹", prompt: intent.prompt });
  await expect.element(box).toHaveValue(intent.prompt);
  await expect.element(page.getByText(/找不到指定的文件夹/)).toBeVisible();
  expect(got("chat_send")).toEqual([]);
});

test("添加工作区失败时保留原选择，在新对话显示错误和提示词", async () => {
  const old = IS_WIN ? "C:\\old" : "/old";
  fake.prefs.folders = [old];
  useC2.setState({ prefs: { ...initial.prefs, folders: [old] }, folder: old });
  await list(conv("s1"));
  useC2.getState().open("s1");
  await showReady();
  fake.on.set_folders = () => {
    throw new Error("内核未收到");
  };
  await open(intent);
  await expect.element(box).toHaveValue(intent.prompt);
  await expect.element(page.getByRole("main").getByRole("button", { name: "old", exact: true })).toBeVisible();
  await expect.element(page.getByText(/添加工作区失败：内核未收到/)).toBeVisible();
  expect(fake.prefs.folders).toEqual([old]);
  expect(got("chat_send")).toEqual([]);
});

test("偏好读回来之前不覆盖磁盘上的工作区", async () => {
  const folders = ["/old"];
  fake.prefs.folders = folders;
  useC2.setState({ prefsLoaded: false, prefs: { ...initial.prefs, folders: [] } });
  await showReady([intent]);
  await userEvent.fill(box, "等待期间");
  expect(fake.prefs.folders).toEqual(folders);
  useC2.setState({ prefsLoaded: true, prefs: { ...initial.prefs, folders } });
  await checkDraft("等待期间\n\n帮我看看");
  expect(fake.prefs.folders).toEqual([folder, ...folders]);
});

test("保留已有草稿，按顺序追加，重复点同一链接不重复填", async () => {
  await showReady();
  await userEvent.fill(box, "原稿");
  await open(intent);
  await open(intent);
  await open({ prompt: "下一条" });
  await checkDraft("原稿\n\n帮我看看\n\n下一条");
});
