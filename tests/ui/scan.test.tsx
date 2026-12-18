// 扫描件：加进来就识别文字，看不清的页附上原页图片。PDF 用真的 pdf.js 打开和渲染，只有系统的文字识别是假的。
import { conv, fake, got, history, list, push, show } from "./mount";
import { scanPdf } from "./pdf";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Composer } from "../../src/components/Composer";
import { useDrafts } from "../../src/drafts";
import { useC2 } from "../../src/store";
import * as native from "../../src/native";

const box = page.getByRole("combobox");
const card = (name: string) => page.getByRole("button", { name, exact: false }).first();
/** 第 n 页的颜色 */
const color = (n: number): [number, number, number] => [n * 12, 200 - n * 8, 90];
const disk: Record<string, Uint8Array> = {};
/** 只看流程的用例用小页面：识别前按原页 2 倍画、编 PNG，A4 原大是 1190×1684。本机 WebKit 上 14 页的识别段从 1.3 秒降到 0.8 秒；
 *  Chromium 上没变（1.28 秒，每页只占 17ms，大头是开始识别前约 560ms、识别完到界面显示约 500ms）。
 *  附图仍按 1568 画，页码颜色照样认；只有第一条看原大的图 */
const SMALL = 1 / 8;
let conf: (n: number) => number; // 第 n 页识别的把握，0 是一个字都没认出来
let gate: Promise<void> | null; // 识别卡住，等放行
let ocrAt: number[] = [];
const pageTimes: number[] = [];
let headGate: Promise<void> | null; // 识别某页之前先读 8 字节文件头，卡在这里时这页已经开始、还没画
let heads = 0; // 开始识别的页数（读文件头的次数）
let dropAt = 0,
  firstHead = 0,
  lastOcr = 0; // 诊断用：放进文件、第一页开始读、最后一次识别返回的时刻

const colorAt = async (img: { media_type: string; data: string }) => {
  const bmp = await createImageBitmap(new Blob([native.b64ToBytes(img.data) as BlobPart], { type: img.media_type }));
  // 普通 canvas：Windows 上的 Playwright WebKit 没有 OffscreenCanvas
  const c = Object.assign(document.createElement("canvas"), { width: bmp.width, height: bmp.height }),
    g = c.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(bmp, 0, 0);
  const px = [...g.getImageData(bmp.width >> 1, bmp.height >> 1, 1, 1).data].slice(0, 3);
  bmp.close();
  // 图上方那条标签里有没有字
  const top = g.getImageData(0, 0, c.width, 30).data;
  let dark = 0;
  for (let i = 0; i < top.length; i += 4) if (top[i] < 100) dark++;
  const pageNo = Array.from({ length: 20 }, (_, i) => i + 1).reduce((a, n) => {
    const d = (k: number) => color(k).reduce((s, v, i) => s + Math.abs(v - px[i]), 0);
    return d(n) < d(a) ? n : a;
  }, 1);
  return { page: pageNo, side: Math.max(c.width, c.height), labelled: dark > 20 && dark < top.length / 8 };
};

beforeEach(async () => {
  pageTimes.length = 0;
  for (const k of Object.keys(disk)) delete disk[k];
  conf = () => 1;
  gate = null;
  ocrAt = [];
  headGate = null;
  heads = 0;
  dropAt = firstHead = lastOcr = 0;
  fake.on.native = async ({ op, args, ...more }: any) => {
    const a = args ?? more;
    if (op === "hello")
      return { bundleId: "test", platform: "mac", dataDir: "/data", ops: [], limits: { readMax: 8 << 20 } };
    const b = disk[a.path];
    if (op === "fs.read" && a.offset === 0 && a.length === 8) {
      heads++;
      firstHead ||= performance.now();
      await headGate;
    }
    if (op === "fs.stat")
      return { path: a.path, exists: !!b, type: "file", size: b?.length ?? 0, mtimeMs: b?.length ?? 0 };
    if (op === "fs.read" && b) {
      const part = b.subarray(a.offset ?? 0, (a.offset ?? 0) + (a.length > 0 ? a.length : b.length));
      return {
        b64: native.bytesToB64(part),
        offset: a.offset ?? 0,
        length: part.length,
        size: b.length,
        eof: (a.offset ?? 0) + part.length >= b.length,
        mtimeMs: b.length,
      };
    }
    if (op === "ocr.image") {
      const n = a.page;
      ocrAt.push(n);
      await gate;
      lastOcr = performance.now();
      pageTimes.push(Math.round(lastOcr - dropAt));
      return {
        text: conf(n) ? `第${n}页认出来的字` : "",
        avgConfidence: conf(n),
        width: 1,
        height: 1,
        page: n,
        ms: 1,
        lines: [],
      };
    }
    throw "没有这个操作";
  };
  await push("c2ly-usage", { me: "m1", cloud: true });
  await list(conv("a", "a", { folder: "/w/app", on_computer: true }));
  useC2.getState().open("a");
  await history("a", []);
  await show(<Composer />);
});
afterEach(() => {
  for (const k of Object.keys(fake.on)) delete fake.on[k];
  useDrafts.setState({ buckets: {} });
});

const drop = async (path: string, pages: Parameters<typeof scanPdf>[0], scale = 1) => {
  disk[path] = scanPdf(pages, scale);
  dropAt = performance.now();
  const { emit } = await import("@tauri-apps/api/event");
  await emit("tauri://drag-drop", { paths: [path] });
  await expect.element(page.getByText(path.split("/").pop()!.replace(".pdf", "")).first()).toBeVisible();
};
const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
/** 等卡片写出「已识别 n 页」。12-12、12-13 发版机上停在 12/14、13/14 过：挂了带出卡在哪一段 */
const recognized = async (n: number, options?: { timeout: number }) => {
  try {
    await expect.element(page.getByText(new RegExp(`已识别 ${n} 页`)), options).toBeVisible();
  } catch (e) {
    const ms = (t: number) => (t ? `${Math.round(t - dropAt)}ms` : "没有");
    const status =
      [...document.querySelectorAll("button")].map((b) => b.textContent ?? "").find((t) => t.includes("扫描件")) ??
      "找不到卡片";
    throw Object.assign(e as Error, {
      message: `${(e as Error).message}\n放进文件后：第一页开始读 ${ms(firstHead)}，最后一次识别返回 ${ms(lastOcr)}，现在 ${ms(performance.now())}；开始读 ${heads} 页，识别过 ${ocrAt.length} 页，各页返回(ms) ${pageTimes.join(",")}；卡片：${status}`,
    });
  }
};
const send = async () => {
  await userEvent.click(box);
  await userEvent.keyboard("{Enter}");
};
const sent = async () => {
  await vi.waitFor(() => expect(got("chat_send")).toHaveLength(1), { timeout: 10_000 });
  const m = got("chat_send")[0];
  return {
    text: m.text as string,
    pics: (await Promise.all((m.images ?? []).map(colorAt))) as Awaited<ReturnType<typeof colorAt>>[],
  };
};

test("三页的扫描件：不用点，自动识别；三页的图都附上，图上写着页码", async () => {
  await drop("/u/合同.pdf", range(3).map(color));
  await expect.element(page.getByText(/已识别 3 页/)).toBeVisible();
  await expect.element(page.getByText(/自动附图：第 1–3 页/)).toBeVisible();
  await send();
  const m = await sent();
  expect(m.pics.map((p) => p.page)).toEqual([1, 2, 3]);
  for (const p of m.pics) {
    expect(p.side).toBe(1568);
    expect(p.labelled).toBe(true);
  }
  expect(m.text).toContain("第2页认出来的字");
  expect(m.text.match(/附了这页的图/g)).toHaveLength(3);
  expect(m.text).toContain("以图为准");
});

test("12 页的扫描件：只给看不清的第 9 页附图", async () => {
  conf = (n) => (n === 9 ? 0.3 : 1);
  await drop("/u/长.pdf", range(12).map(color), SMALL);
  await recognized(12, { timeout: 15_000 });
  await send();
  const m = await sent();
  expect(m.pics.map((p) => p.page)).toEqual([9]);
  expect(m.text).toMatch(/--- 第 9 页（.*附了这页的图）/);
  expect(m.text).not.toMatch(/--- 第 8 页（.*附了这页的图）/);
}, 30_000);

test("自动附的图可以取消", async () => {
  await drop("/u/合同.pdf", range(2).map(color), SMALL);
  await recognized(2);
  await userEvent.click(card("合同"));
  await userEvent.click(page.getByRole("checkbox", { name: /自动附图/ }));
  await userEvent.click(page.getByRole("button", { name: "完成" }));
  await send();
  const m = await sent();
  expect(m.pics).toHaveLength(0);
  expect(m.text).not.toContain("附了这页的图");
});

test("双面扫描的空白背面不占附图的名额", async () => {
  conf = (n) => (n % 2 ? (n === 7 ? 0.3 : 1) : 0);
  await drop(
    "/u/双面.pdf",
    range(14).map((n) => (n % 2 ? color(n) : null)),
    SMALL,
  );
  await recognized(14, { timeout: 15_000 });
  await send();
  expect((await sent()).pics.map((p) => p.page)).toEqual([7]);
}, 30_000);

test("还没识别完就发：图都附得上的照常发", async () => {
  gate = new Promise(() => {});
  await drop("/u/合同.pdf", range(2).map(color), SMALL);
  await expect.element(page.getByText(/识别中/)).toBeVisible();
  await send();
  const m = await sent();
  expect(m.pics.map((p) => p.page)).toEqual([1, 2]);
});

test("还没识别完就发，有的页又没附图：先问；选等识别完，好了自动发", async () => {
  let open!: () => void;
  gate = new Promise((ok) => {
    open = ok;
  });
  await drop("/u/长.pdf", range(8).map(color), SMALL);
  await expect.element(page.getByText(/识别中/)).toBeVisible();
  await send();
  await userEvent.click(page.getByRole("button", { name: "识别完再发" }));
  expect(got("chat_send")).toHaveLength(0);
  open();
  const m = await sent();
  expect(m.text).toContain("第8页认出来的字");
}, 30_000);

test("窗口最小化或被挡住时照样识别、照样画页面图", async () => {
  // 看不见的窗口里浏览器不再回调 requestAnimationFrame
  const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 0);
  try {
    disk["/u/后台.pdf"] = scanPdf(range(2).map(color));
    expect((await native.ocr("/u/后台.pdf", 2)).text).toBe("第2页认出来的字");
    expect(
      (await colorAt({ media_type: "image/png", data: (await native.renderPage("/u/后台.pdf", 2)).png })).page,
    ).toBe(2);
  } finally {
    raf.mockRestore();
  }
});

test("点停止：不再识别后面的页", async () => {
  let open!: () => void;
  headGate = new Promise((ok) => {
    open = ok;
  });
  // 文件名在 PDF 解析前就有。等卡片确认是扫描件，再检查第 1 页的读请求。
  try {
    await drop("/u/长.pdf", range(8).map(color), 1 / 8);
    await expect.element(card("长").getByText(/扫描件 · 识别中 0\/8/)).toBeVisible();
    await userEvent.click(card("长"));
    await expect.poll(() => heads).toBe(1);
    await userEvent.click(page.getByRole("button", { name: "停止" }));
    open();
    // 在途的第 1 页照常识别完，剩下 7 页没动
    await expect.element(page.getByRole("button", { name: "识别文字（7 页）" })).toBeVisible();
    await expect
      .poll(() => useDrafts.getState().buckets["c1::a"]?.atts.find((x) => x.path === "/u/长.pdf")?.ocrBusy)
      .toBe(false);
    expect(heads).toBe(1);
    expect(ocrAt).toEqual([1]);
  } finally {
    open();
  } // 中途挂了也放掉卡住的读请求，不留给下一条
});

test("附件太长：改成只给路径，让 Claude 自己打开", async () => {
  disk["/u/日志.txt"] = new TextEncoder().encode("很长的一行\n".repeat(20_000));
  const { emit } = await import("@tauri-apps/api/event");
  await emit("tauri://drag-drop", { paths: ["/u/日志.txt"] });
  await expect.element(page.getByText(/超过一次 10 万字的上限/)).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "改成只给路径" }));
  await expect.element(box).toHaveValue("@/u/日志.txt ");
  await expect.element(page.getByText(/超过一次 10 万字的上限/)).not.toBeInTheDocument();
});

test("表格选区太大也能改成只给路径", async () => {
  disk["/u/大表.csv"] = new TextEncoder().encode((Array(100).fill("1").join(",") + "\n").repeat(5200));
  const { emit } = await import("@tauri-apps/api/event");
  await emit("tauri://drag-drop", { paths: ["/u/大表.csv"] });
  await userEvent.click(card("大表"));
  await userEvent.click(page.getByRole("button", { name: "整张表" }));
  await expect.element(page.getByText(/选区太大/)).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "改成只给路径" }));
  await expect.element(box).toHaveValue("@/u/大表.csv ");
});
