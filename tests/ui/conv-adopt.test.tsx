// 账号被管理员从别的服务器搬过来（官方 8099b15）：usage 带 former（旧账号 ID），
// 本机按旧 ID 存的对话要归到新账号下，左边照样列出来、能送回新服务器。磁盘由假的 conv_* 命令扮演。
import { conv, fake, list, push } from "./mount";
import { expect, test, vi } from "vitest";
import { useC2 } from "../../src/store";

type Obj = Record<string, any>;
const OLD = "m-aaaaaaaaaaaa",
  NEW = "m-bbbbbbbbbbbb";

test("搬过服务器的账号：旧 ID 下的本机对话出现在列表里，只归并一次", async () => {
  const disk: Record<string, Obj[]> = {
    [OLD]: [{ id: "kept", head: { title: "旧服务器上的对话", updated_at: 2 }, size: 10 }],
  };
  const adopts: Obj[] = [];
  Object.assign(fake.on, {
    conv_list: (a: Obj) => disk[a.account] || [],
    conv_events: () => [[1, "user", "你好"]],
    conv_adopt: (a: Obj) => {
      adopts.push(a);
      const moving = disk[a.from] || [];
      disk[a.account] = [...(disk[a.account] || []), ...moving];
      delete disk[a.from];
      return moving.length;
    },
  });
  await push("c2ly-usage", { me: NEW, cloud: true, former: [OLD] });
  await list(conv("a"));
  await vi.waitFor(() =>
    expect(useC2.getState().sessions.find((c) => c.id === "kept")).toMatchObject({
      local: true,
      title: "旧服务器上的对话",
    }),
  );
  expect(adopts).toEqual([{ account: NEW, from: OLD }]);

  // 额度变了又推一次：不再搬
  await push("c2ly-usage", { me: NEW, cloud: true, former: [OLD], today: 1 });
  await list(conv("a"));
  await new Promise((r) => setTimeout(r, 50));
  expect(adopts.length).toBe(1);
});
