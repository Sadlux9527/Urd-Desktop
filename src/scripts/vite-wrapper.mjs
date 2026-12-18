// C2 Vite 包装配置：不改动用户项目任何文件，在启动 Vite 时通过 --config 指向这里。
// 1. 从用户项目（含 monorepo 提升的 node_modules）加载项目自己的 vite 和 vite.config.*（支持 .ts、defineConfig 函数、异步配置、无配置文件）。
// 2. 如果项目自己没装 code-inspector-plugin，追加一份（关掉快捷键、浮标和自动打开编辑器，只注入 data-insp-path）。
// 3. 追加一个极小的 transformIndexHtml 插件，把 bridge.js 注入页面 <head> 最前（支持点选改代码与 c2-preview 只读采集）。
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const SELF_DIR = process.env.C2_WRAPPER_DIR || path.dirname(fileURLToPath(import.meta.url));
const SELF_FILE = path.resolve(SELF_DIR, "vite.config.mjs");

function findProjectVite(root) {
  let dir = path.resolve(root);
  for (let i = 0; i < 12; i++) {
    const req = createRequire(path.join(dir, "__c2_resolve__.cjs"));
    try {
      return req.resolve("vite");
    } catch {
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return null;
}

function hasCodeInspector(plugins) {
  if (!plugins) return false;
  const list = Array.isArray(plugins) ? plugins : [plugins];
  for (const p of list) {
    if (!p) continue;
    if (Array.isArray(p)) {
      if (hasCodeInspector(p)) return true;
    } else if (typeof p === "object" && typeof p.name === "string" && /code-inspector/i.test(p.name)) {
      return true;
    }
  }
  return false;
}

function c2BridgePlugin(bridgeCode) {
  return {
    name: "c2-preview-bridge",
    enforce: "pre",
    transformIndexHtml(html) {
      return {
        html,
        tags: [
          {
            tag: "script",
            attrs: { "data-c2-preview-bridge": "1" },
            children: bridgeCode,
            injectTo: "head-prepend",
          },
        ],
      };
    },
  };
}

export default async function c2WrappedViteConfig(configEnv) {
  const projectRoot = path.resolve(process.env.C2_ORIG_ROOT || process.cwd());
  const origConfigFile = process.env.C2_ORIG_CONFIG ? path.resolve(projectRoot, process.env.C2_ORIG_CONFIG) : undefined;

  let userConfig = {};
  const vitePath = findProjectVite(projectRoot);
  if (vitePath) {
    const viteMod = await import(pathToFileURL(vitePath).href);
    if (typeof viteMod.loadConfigFromFile === "function") {
      // 避免循环加载自身
      if (!origConfigFile || path.resolve(origConfigFile) !== SELF_FILE) {
        const loaded = await viteMod.loadConfigFromFile(configEnv, origConfigFile, projectRoot);
        if (loaded && loaded.path && path.resolve(loaded.path) !== SELF_FILE && loaded.config) {
          userConfig = loaded.config;
        }
      }
    }
  }

  const userPlugins = Array.isArray(userConfig.plugins)
    ? userConfig.plugins
    : userConfig.plugins
      ? [userConfig.plugins]
      : [];
  const extra = [];

  if (!hasCodeInspector(userPlugins)) {
    try {
      const wrapReq = createRequire(path.join(SELF_DIR, "package.json"));
      const { codeInspectorPlugin } = wrapReq("code-inspector-plugin");
      extra.push(
        codeInspectorPlugin({
          bundler: "vite",
          hotKeys: false,
          showSwitch: false,
          hideConsole: true,
          behavior: { locate: false, copy: false },
        }),
      );
    } catch (e) {
      // 缺包时仍注入桥接脚本，不阻断开发服务器启动
      console.warn("[c2-vite-wrapper] code-inspector-plugin 不可用：", e && e.message ? e.message : e);
    }
  }

  const bridgePath = path.join(SELF_DIR, "bridge.js");
  if (fs.existsSync(bridgePath)) {
    extra.push(c2BridgePlugin(fs.readFileSync(bridgePath, "utf8")));
  }

  return {
    ...userConfig,
    plugins: [...extra, ...userPlugins],
  };
}
