// pnpm shots：用假数据把各个页面拍下来，改界面前后对着看。不开窗口，不碰正在用的 Urd，不做像素比较，也不进 verify。
// 图在 tmp/shots/<名字>/，名字默认是当前提交，用 SHOTS=名字 改；只拍一部分用 SHOTS_ONLY=正则。
import react from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import { execFileSync } from "node:child_process";
import { defineConfig } from "vitest/config";

const dir = process.env.SHOTS || execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();

export default defineConfig({
  root: new URL("../..", import.meta.url).pathname,
  plugins: [react()],
  // 预先打包全部（含懒加载）依赖，避免中途发现 pdfjs / xlsx / mammoth / sucrase 触发重优化导致 React 被加载两份
  optimizeDeps: {
    include: [
      "lucide-react",
      "react",
      "react-dom",
      "react-dom/client",
      "react/jsx-dev-runtime",
      "react/jsx-runtime",
      "zustand",
      "zustand/react/shallow",
      "@xterm/xterm",
      "@xterm/addon-fit",
      "marked",
      "remend",
      "fuzzysort",
      "dompurify",
      "katex",
      "pdfjs-dist/legacy/build/pdf.mjs",
      "xlsx",
      "mammoth",
      "sucrase",
      "@tauri-apps/api/app",
      "@tauri-apps/api/core",
      "@tauri-apps/api/event",
      "@tauri-apps/api/mocks",
      "@tauri-apps/api/webviewWindow",
      "@tauri-apps/plugin-updater",
    ],
  },
  define: {
    "import.meta.env.FC_SEED": '""',
    "import.meta.env.FC_PATH": '""',
    "import.meta.env.SHOTS": JSON.stringify(dir),
    "import.meta.env.SHOTS_ONLY": JSON.stringify(process.env.SHOTS_ONLY ?? ""),
  },
  test: {
    include: ["tests/shots/*.test.tsx"],
    browser: {
      enabled: true,
      headless: true,
      screenshotFailures: false,
      viewport: { width: 1280, height: 820 },
      provider: playwright({ contextOptions: { deviceScaleFactor: 2 } }),
      instances: [{ browser: process.env.SHOTS_BROWSER === "chromium" ? "chromium" : "webkit" }],
    },
  },
});
