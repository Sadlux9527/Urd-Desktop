// 官方 0.1.61 的额度改动：5 小时窗口重置时的预估百分比、每周用得太快的提醒、用量表的 5 小时一列、额度 80%/95% 的系统通知。
import { chat, fake, push, show } from "./mount";
import { afterEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { fetchAgents } from "../../src/cloud/agents";
import { saveAttentionPrefs } from "../../src/attention";
import { SidebarFooter } from "../../src/components/SidebarFooter";
import { AccountTab } from "../../src/components/settings/AccountTab";
import { useC2 } from "../../src/store";

const now = () => Math.floor(Date.now() / 1000);
const H = 3600,
  D = 86400;
const sum = (cost_usd: number) => ({ input: 100, output: 50, cache_write: 0, cache_read: 300, cost_usd, requests: 2 });

afterEach(() => {
  vi.restoreAllMocks();
  delete fake.on.notify;
  saveAttentionPrefs({ notifyQuota: true });
  localStorage.removeItem("c2desk-quota-alerts");
});

test("侧栏：5 小时窗口用不完时写重置时用到多少；每周用得比时间快时写约几点用完", async () => {
  await push("c2ly-usage", {
    me: "qp1",
    cloud: true,
    forecast_pct: 63.6,
    quota: [
      { name: "five_hour", utilization: 30, resets_at: now() + 2 * H },
      { name: "seven_day", utilization: 80, resets_at: now() + 3.5 * D },
    ],
  });
  await show(<SidebarFooter />);
  await expect.element(page.getByText("照现在的速度，重置时约用到 64%")).toBeVisible();
  await expect.element(page.getByText(/^本周过了 50%，已用 80%：照这个速度约 .+ 用完$/)).toBeVisible();
});

test("侧栏：重置前就会用完时只说几点用完，不再说重置时用到多少", async () => {
  await push("c2ly-usage", {
    me: "qp2",
    cloud: true,
    forecast: now() + H,
    forecast_pct: 140,
    quota: [
      { name: "five_hour", utilization: 70, resets_at: now() + 2 * H },
      { name: "seven_day", utilization: 10, resets_at: now() + 3.5 * D },
    ],
  });
  await show(<SidebarFooter />);
  await expect.element(page.getByText(/^照现在的速度，约 .+ 用完$/)).toBeVisible();
  expect(page.getByText(/重置时约用到/).query()).toBeNull();
  expect(page.getByText(/^本周过了/).query()).toBeNull(); // 本周用得比时间慢
});

test("用量表：服务器报了最近 5 小时就多一列", async () => {
  await push("c2ly-usage", {
    me: "qp3",
    cloud: true,
    five_hours: sum(1.25),
    today: sum(2),
    week: sum(3),
    month: sum(4),
  });
  const host = await show(<AccountTab />);
  // 表格样式改了 display，表头不一定还有 columnheader 角色：直接看表头和费用那一行
  const cells = (sel: string) => [...host.querySelectorAll(sel)].map((c) => c.textContent);
  await expect.poll(() => cells(".usage-tbl th")).toEqual(["指标", "5 小时", "24 小时", "7 天", "30 天"]);
  expect(cells(".usage-tbl tbody tr:first-child td")).toEqual(["费用", "$1.25", "$2.00", "$3.00", "$4.00"]);
});

test("额度过 80%、95% 各发一次系统通知，Claude 和登录的其他助手都算；关了开关就不发", async () => {
  vi.spyOn(window.parent.document, "hasFocus").mockReturnValue(false);
  const notices: { title: string; body: string }[] = [];
  fake.on.notify = ({ title, body }) => {
    notices.push({ title, body });
  };
  // 同一个窗口的重置时间是固定的；每次现算的话，机器忙时两次推送跨过整秒就成了两个窗口
  const resets = now() + 2 * H;
  const usage = (u: number) =>
    push("c2ly-usage", {
      me: "qp4",
      cloud: true,
      quota: [{ name: "five_hour", utilization: u, resets_at: resets }],
    });
  await usage(50);
  await usage(82);
  await usage(85); // 同一档不再提醒
  await usage(96);
  expect(notices.map((n) => n.body)).toEqual([
    expect.stringMatching(/^Claude 5 小时 已用 82%，.+ 重置$/),
    expect.stringMatching(/^Claude 5 小时 已用 96%，.+ 重置$/),
  ]);
  expect(notices[0].title).toBe("额度快用完");

  await push("c2ly-status", "online");
  fetchAgents();
  await chat({
    t: "agents",
    state: {
      on: true,
      agents: [
        {
          id: "codex",
          signed_in: true,
          usage: { at: now(), windows: [{ name: "seven_day", used_pct: 88, resets_at: now() + 2 * D }] },
        },
      ],
    },
  });
  expect(notices.at(-1)?.body).toMatch(/^ChatGPT 本周 已用 88%，.+ 重置$/);

  saveAttentionPrefs({ notifyQuota: false });
  const before = notices.length;
  await push("c2ly-usage", {
    me: "qp5",
    cloud: true,
    quota: [{ name: "five_hour", utilization: 90, resets_at: now() + 2 * H }],
  });
  await push("c2ly-usage", {
    me: "qp5",
    cloud: true,
    quota: [{ name: "five_hour", utilization: 91, resets_at: now() + 2 * H }],
  });
  // 先等这条用量真的收进来（同一次处理里接着算提醒），再看没有新通知
  await expect.poll(() => useC2.getState().usage?.quota?.[0]?.utilization).toBe(91);
  expect(notices.length).toBe(before);
});
