// 设置里的 .mcpb 扩展：升级时沿用原来填的和开关。跑扩展的 node 是假的，其余是真的。
import { fake, show } from "./mount";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { McpTab } from "../../src/components/settings/McpTab";
import { useC2 } from "../../src/store";
import { put, textOf, useDisk } from "./disk";

const ext = "/data/extensions/demo";
const userConfig = {
  token: { type: "string", title: "令牌", sensitive: true, required: true },
  city: { type: "string", title: "城市", sensitive: false },
};

test("升级停用着的扩展：令牌留空沿用旧的，升完还是停用", async () => {
  useDisk({
    "dlg.open": () => ({ paths: ["/u/demo.mcpb"] }),
    "fs.list": () => ({ entries: [{ name: "demo", type: "dir" }] }),
    "fs.write": ({ path, text }: any) => {
      put("/data/" + path, text);
      return { path: "/data/" + path, length: text.length };
    },
    "fs.remove": () => null,
    "proc.run": ({ args: [, act, from, to] }: any) => {
      const say = (v: object) => ({
        code: 0,
        signal: 0,
        stdout: JSON.stringify({ ok: true, ...v }),
        stderr: "",
        truncated: false,
        timedOut: false,
        ms: 1,
      });
      if (act === "unpack")
        return say({
          manifest: {
            name: "demo",
            displayName: "演示",
            version: "2.0.0",
            description: "",
            author: "",
            serverType: "node",
            userConfig,
          },
          issues: [],
        });
      if (act === "commit") put(`${to}/secrets.json`, textOf(`${from}/secrets.json`));
      return say({ tools: [] });
    },
  });
  put("/usr/local/bin/node", "");
  put("/u/demo.mcpb", "zip");
  put(
    `${ext}/meta.json`,
    JSON.stringify({
      extId: "demo",
      mcpName: "demo",
      displayName: "演示",
      description: "",
      author: "",
      activeVersion: "1.0.0",
      versions: ["1.0.0"],
      enabled: false,
      installedAt: 1,
      updatedAt: 1,
      userConfig,
      config: { city: "深圳" },
      secretKeys: ["token"],
      tools: [],
      command: "x",
    }),
  );
  put(`${ext}/versions/1.0.0/secrets.json`, JSON.stringify({ token: "旧令牌" }));
  const command = 'node "/data/mcpb-runner/runner.mjs" run "demo"';
  useC2.setState((s) => ({ prefs: { ...s.prefs, mcp: [{ name: "demo", command, off: true }] } }));
  fake.on.set_mcp = () => null;
  fake.on.mcp_status = () => [];

  await show(<McpTab />);
  await userEvent.click(page.getByRole("button", { name: /\.mcpb/ }));
  await userEvent.click(page.getByRole("button", { name: "验证新版并升级" }));
  await expect.element(page.getByText(/已从 v1\.0\.0 升级到 v2\.0\.0/)).toBeVisible();
  expect(JSON.parse(textOf(`${ext}/versions/2.0.0/secrets.json`))).toEqual({ token: "旧令牌" });
  expect(useC2.getState().prefs.mcp).toMatchObject([{ name: "demo", off: true }]);
  await expect.element(page.getByRole("switch", { name: "开关扩展 演示" })).not.toBeChecked();
  delete fake.on.set_mcp;
  delete fake.on.mcp_status;
});
