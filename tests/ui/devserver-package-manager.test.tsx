import { show } from "./mount";
import { put, useDisk } from "./disk";
import { beforeEach, expect, test } from "vitest";
import { loadLaunch } from "../../src/devserver";

const pkg = (more: object = {}) => JSON.stringify({ name: "p", scripts: { dev: "node server.js" }, ...more });
const devCommand = async (folder: string) => (await loadLaunch(folder)).configs.find((c) => c.name === "dev")?.command;

beforeEach(async () => {
  useDisk();
  await show(<div />);
});

test("用户目录里有别的项目留下的 bun.lock：用户目录下没有锁文件的项目照样用 npm 启动", async () => {
  put("/home/u/package.json", pkg());
  put("/home/u/bun.lock", "{}");
  put("/home/u/Desktop/site/package.json", pkg());
  expect(await devCommand("/home/u/Desktop/site")).toBe("npm run dev");
});

test("monorepo 子包：用工作区根上的锁文件", async () => {
  put("/repo/pnpm-workspace.yaml", "packages:\n  - packages/*\n");
  put("/repo/pnpm-lock.yaml", "");
  put("/repo/packages/web/package.json", pkg());
  expect(await devCommand("/repo/packages/web")).toBe("pnpm dev");

  put("/mono/package.json", pkg({ workspaces: ["apps/*"] }));
  put("/mono/bun.lock", "{}");
  put("/mono/apps/web/package.json", pkg());
  expect(await devCommand("/mono/apps/web")).toBe("bun run dev");
});

test("项目自己文件夹里的锁文件照旧决定用哪个", async () => {
  put("/home/u/app/package.json", pkg());
  put("/home/u/app/yarn.lock", "");
  expect(await devCommand("/home/u/app")).toBe("yarn dev");
});
