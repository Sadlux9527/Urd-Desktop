// 聊天列里的本机图片：每行自己填，流式每批不扫整列；内容没变的旧行在来新内容时按复查间隔跟上磁盘
import { chat, conv, fake, history, list, show } from "./mount";
import { afterEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Chat } from "../../src/components/Chat";
import { useC2 } from "../../src/store";
import { disk, put, useDisk } from "./disk";

afterEach(() => {
  vi.useRealTimers();
  delete fake.on.native;
});

/** 1×1 的纯色 PNG：浏览器真能解出来，颜色也读得回来 */
function png(color: string) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  return Uint8Array.from(atob(canvas.toDataURL().split(",")[1]), (c) => c.charCodeAt(0));
}
const red = png("red");
const blue = png("blue");

/** 真画出来了的本机图片：读出了字节、浏览器也解码成功 */
const images = () =>
  [...document.querySelectorAll<HTMLImageElement>(".chat img.local-img-el")].filter(
    (img) => img.src.startsWith("blob:") && img.complete && img.naturalWidth > 0,
  );
const shown = () => images().map((img) => img.alt);

function colorName(r: number, g: number, b: number) {
  if (r === 255 && !g && !b) return "红";
  if (b === 255 && !r && !g) return "蓝";
  return "其他";
}
/** 同一路径先后写红、蓝两张图时，核对屏幕上画的是哪张 */
function colors() {
  const ctx = document.createElement("canvas").getContext("2d")!;
  return images().map((img) => {
    ctx.drawImage(img, 0, 0);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return [img.alt, colorName(r, g, b)];
  });
}

/** 打开一个在本机 /proj 下的对话（created：新对话刚建好，文件夹还没随列表到） */
async function openChat(session: string, created = false) {
  useDisk();
  vi.useFakeTimers({ toFake: ["Date"] });
  const event = (kind: string, text: string | object) =>
    chat({ t: "event", session, kind, text: typeof text === "string" ? text : JSON.stringify(text) });
  if (created) {
    await list();
    useC2.getState().newChat();
    await event("created", "核对截图");
  } else {
    await list(conv(session, session, { folder: "/proj", on_computer: true }), conv("other"));
    useC2.getState().open(session);
    await history(session, []);
  }
  await show(<Chat />);
  await event("user", "核对截图");
  return event;
}

/** 过了复查间隔 */
const later = () => vi.setSystemTime(Date.now() + 60_000);
const missing = () => page.getByText("文件不存在", { exact: true });
const agentButton = () => page.getByRole("button", { name: "子任务：看截图", exact: true }).last();

test("计划卡片里的本机图片画出来；切走再从历史切回来还在", async () => {
  const event = await openChat("plan-img");
  put("/proj/plan.png", blue);
  const plan = { id: "p1", plan: "照这张图改：\n\n![草图](/proj/plan.png)" };
  await event("plan", plan);
  await expect.poll(shown).toEqual(["草图"]);

  useC2.getState().open("other");
  await history("other", []);
  await expect.poll(shown).toEqual([]);
  useC2.getState().open("plan-img");
  await history("plan-img", [{ kind: "plan", text: JSON.stringify(plan) }]);
  await expect.poll(shown).toEqual(["草图"]);
});

test("子任务日志里的本机图片：展开就画，日志写完新加的图也画", async () => {
  const event = await openChat("agent-img");
  put("/proj/a.png", red);
  put("/proj/b.png", blue);
  await event("agent", { id: "a", description: "看截图" });
  await event("agent_text", { id: "a", text: "第一张\n\n![第一张](/proj/a.png)" });
  await userEvent.click(agentButton());
  await expect.poll(shown).toEqual(["第一张"]);
  await event("agent_done", { id: "a", text: "对过了\n\n![第二张](/proj/b.png)" });
  await expect.poll(shown).toEqual(["第一张", "第二张"]);
});

test("点名其他助手的回答里的本机图片画出来", async () => {
  const event = await openChat("guest-img");
  put("/proj/guest.png", blue);
  await event("guest", { agent: "codex", name: "ChatGPT", state: "running", child: "gx" });
  await event("guest", { agent: "codex", name: "ChatGPT", state: "done", text: "![它的图](guest.png)", child: "gx" });
  await expect.poll(shown).toEqual(["它的图"]);
});

test("计划先到、图片后写入，继续对话后计划里能看到图", async () => {
  const event = await openChat("late-plan");
  await event("plan", { id: "p", plan: "![草图](/proj/late-plan.png)" });
  await expect.element(missing()).toBeVisible();
  await event("answer", { id: "p", approve: true });
  put("/proj/late-plan.png", blue);
  later();
  await event("delta", "已生成草图");
  await expect.element(page.getByText("已生成草图")).toBeVisible();
  await expect.poll(shown).toEqual(["草图"]);
});

test("子任务覆盖同名截图，展开中的过程和结果都显示新图", async () => {
  const event = await openChat("overwrite-agent");
  put("/proj/agent.png", red);
  await event("agent", { id: "a", description: "看截图" });
  await event("agent_text", { id: "a", text: "![过程](agent.png)" });
  await userEvent.click(agentButton());
  await expect.poll(colors).toEqual([["过程", "红"]]);
  put("/proj/agent.png", blue);
  later();
  await event("agent_done", { id: "a", text: "![结果](agent.png)" });
  await expect.poll(colors).toEqual([
    ["过程", "蓝"],
    ["结果", "蓝"],
  ]);
});

test("长回答开头的图晚到，尾段再吐字时补上图片", async () => {
  const event = await openChat("late-prefix");
  await event("delta", "![首图](prefix.png)\n\n" + "检查画面细节。".repeat(30));
  await expect.element(missing()).toBeVisible();
  put("/proj/prefix.png", red);
  later();
  await event("delta", "检查完毕");
  await expect.element(page.getByText(/检查完毕/)).toBeVisible();
  await expect.poll(shown).toEqual(["首图"]);
});

test("项目文件夹晚到，下一批回复能补出相对路径的图", async () => {
  const event = await openChat("late-folder", true);
  put("/proj/folder.png", blue);
  await event("text", "![先前](folder.png)");
  await expect.element(missing()).toBeVisible();
  await list(conv("late-folder", "late-folder", { folder: "/proj", on_computer: true }));
  await event("text", "![稍后](folder.png)");
  await expect.poll(shown).toEqual(["先前", "稍后"]);
});

test("已完成回答的图片被删除，后续回复到达时撤下旧图", async () => {
  const event = await openChat("removed-file");
  put("/proj/removed.png", red);
  await event("text", "![旧图](removed.png)");
  await expect.poll(shown).toEqual(["旧图"]);
  disk.delete("/proj/removed.png");
  later();
  await event("text", "已删除文件");
  await expect.element(page.getByText("已删除文件")).toBeVisible();
  await expect.poll(shown).toEqual([]);
  await expect.element(missing()).toBeVisible();
});
