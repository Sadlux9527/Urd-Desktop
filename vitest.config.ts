import react from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

// 单元测试跑在真的 WebKit 里：和 macOS 上的 WKWebView 同一族引擎，IndexedDB、localStorage、requestAnimationFrame 都是真的。
// 没装过浏览器时先跑 pnpm exec playwright install webkit
export default defineConfig({
  plugins: [react()],
  // 属性测试失败时照着打印的种子重现
  define: {
    "import.meta.env.FC_SEED": JSON.stringify(process.env.FC_SEED ?? ""),
    "import.meta.env.FC_PATH": JSON.stringify(process.env.FC_PATH ?? ""),
  },
  // 预先打包好，免得跑到一半发现新依赖，整页重新加载
  optimizeDeps: {
    include: [
      "fast-check",
      "lucide-react",
      "react",
      "react-dom",
      "react-dom/client",
      "react/jsx-dev-runtime",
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
      "@tauri-apps/api/core",
      "@tauri-apps/api/event",
      "@tauri-apps/api/mocks",
      "@tauri-apps/api/webviewWindow",
    ],
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["tests/unit/**/*.test.ts"],
          setupFiles: ["tests/fresh-storage.ts"],
          browser: {
            enabled: true,
            provider: playwright(),
            headless: true,
            screenshotFailures: false,
            instances: [{ browser: "webkit" }],
          },
        },
      },
      // 界面在两种引擎里各跑一遍：macOS 上是 WebKit，Windows 上是 Chromium（WebView2）。
      // Playwright 的无头 Chromium 默认带 --hide-scrollbars，滚动条宽 0；WebView2 里是 styles.css 设的 10px，去掉它才和真机一样
      {
        extends: true,
        test: {
          name: "ui",
          include: ["tests/ui/**/*.test.tsx"],
          setupFiles: ["tests/fresh-storage.ts"],
          browser: {
            enabled: true,
            provider: playwright({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } }),
            headless: true,
            screenshotFailures: false,
            viewport: { width: 1200, height: 800 },
            instances: [{ browser: "webkit" }, { browser: "chromium" }],
          },
        },
      },
    ],
  },
});
