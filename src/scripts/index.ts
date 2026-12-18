// 随界面带的 Node 脚本。它们由内核或开发服务器在外面运行，所以用到时写进数据目录，内容变了就更新。
import * as native from "../native";

const SCRIPTS: Record<string, () => Promise<{ default: string }>> = {
  "mcpb-runner/runner.mjs": () => import("./mcpb-runner.mjs?raw"),
  "c2-preview-mcp/server.mjs": () => import("./preview-server.mjs?raw"),
  "vite-wrapper/vite.config.mjs": () => import("./vite-wrapper.mjs?raw"),
  "vite-wrapper/bridge.js": () => import("./preview-bridge.js?raw"),
};

const done = new Map<string, Promise<void>>();

async function put(dataDir: string, rel: string): Promise<void> {
  const src = (await SCRIPTS[rel]()).default;
  const path = `${dataDir}/${rel}`;
  const now = (await native.stat(path)).exists ? await native.readText(path) : null;
  if (now !== src) await native.writeData(rel, src);
}

/** 写好 want 选中的脚本，返回数据目录。 */
export async function ensureScripts(want: (rel: string) => boolean): Promise<string> {
  const h = await native.hello();
  if (!h) throw new Error("原生通道不可用");
  await Promise.all(
    Object.keys(SCRIPTS)
      .filter(want)
      .map((rel) => {
        let p = done.get(rel);
        if (!p) {
          p = put(h.dataDir, rel);
          done.set(rel, p);
          p.catch(() => done.delete(rel));
        }
        return p;
      }),
  );
  return h.dataDir;
}

/** 写好一个脚本，返回它的完整路径。 */
export const ensureScript = async (rel: string) => `${await ensureScripts((r) => r === rel)}/${rel}`;
