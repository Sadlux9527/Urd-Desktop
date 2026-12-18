import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteStaticCopy } from "vite-plugin-static-copy";

// 页面由 Tauri 壳加载（开发时 devUrl 指向这里，打包时读 dist/），不再挂本地转发服务。
export default defineConfig({
  base: "./",
  plugins: [
    react(),
    // pdfjs 读中文 PDF 要的 cMap、标准字体、解扫描件图片的 wasm，原样放到 dist/pdfjs/ 下（见 src/nativeDoc.ts）
    viteStaticCopy({
      targets: [
        { src: "node_modules/pdfjs-dist/{cmaps,standard_fonts,wasm,iccs}/*", dest: "pdfjs", rename: { stripBase: 2 } },
      ],
    }),
  ],
  clearScreen: false,
  server: { strictPort: true },
  build: {
    target: ["es2022", "safari15", "chrome105"],
    // C2DESK_SMOKE=1 时把冒烟页也打进去，用打包产物（tauri:// 协议）跑一遍
    rollupOptions: process.env.C2DESK_SMOKE
      ? {
          input: {
            main: "index.html",
            smoke: "tests/smoke/index.html",
            core: "tests/smoke/core.html",
            coreE2e: "tests/smoke/core-e2e.html",
            update: "tests/smoke/update.html",
          },
        }
      : undefined,
  },
});
