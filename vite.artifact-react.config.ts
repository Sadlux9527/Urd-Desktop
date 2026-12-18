// 只用来生成成品页面里的 React 运行包：pnpm build:artifact-react → src/artifacts/vendor/react.iife.js
import { defineConfig } from "vite";

export default defineConfig({
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: "src/artifacts/vendor",
    emptyOutDir: false,
    copyPublicDir: false,
    target: "safari16",
    lib: {
      entry: "src/artifacts/vendor/react-entry.ts",
      formats: ["iife"],
      name: "C2ReactBundle",
      fileName: () => "react.iife.js",
    },
  },
});
