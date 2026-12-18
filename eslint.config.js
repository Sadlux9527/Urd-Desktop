// 只管可读性：命名、复杂度、嵌套。格式交给 Prettier，类型交给 tsc，这里不重复。
// 已有的违规记在 eslint-suppressions.json（ESLint 自带的批量抑制），新代码不许再加；
// 改好了一处，按提示跑 pnpm lint:prune 把数字降下来。不认 eslint-disable 注释。
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

const camel = ["camelCase"];
const naming = (fn) => [
  "error",
  { selector: "default", format: camel, leadingUnderscore: "allow", trailingUnderscore: "allow" },
  { selector: "variable", format: ["camelCase", "UPPER_CASE", "PascalCase"], leadingUnderscore: "allow" },
  { selector: "function", format: fn },
  { selector: "parameter", format: ["camelCase", "PascalCase"], leadingUnderscore: "allow" },
  { selector: "method", format: camel, leadingUnderscore: "allow" },
  { selector: "typeLike", format: ["PascalCase"] },
  { selector: "enumMember", format: ["PascalCase", "UPPER_CASE"] },
  // 键名常照搬服务端 JSON、IPC 命令、请求头、CSS，解构出来的也一样，不管
  { selector: ["property", "objectLiteralMethod", "import"], format: null },
  { selector: ["variable", "parameter"], modifiers: ["destructured"], format: null },
];

export default defineConfig(
  {
    ignores: ["dist/", "src-tauri/", "third-party/", "public/", "tmp/", "docs/", "src/artifacts/vendor/react.iife.js"],
  },
  {
    files: ["**/*.{ts,tsx,js,mjs,cjs}"],
    languageOptions: { parser: tseslint.parser },
    plugins: { "@typescript-eslint": tseslint.plugin },
    linterOptions: { noInlineConfig: true },
    rules: {
      // 函数名用 camelCase；React 组件只在 .tsx 里，允许 PascalCase
      "@typescript-eslint/naming-convention": naming(camel),
      complexity: ["error", 15],
      "max-depth": ["error", 4],
      "max-params": ["error", 5],
      "max-lines-per-function": ["error", { max: 80, skipBlankLines: true, skipComments: true }],
      "no-nested-ternary": "error",
    },
  },
  {
    files: ["**/*.tsx"],
    rules: { "@typescript-eslint/naming-convention": naming(["camelCase", "PascalCase"]) },
  },
  {
    // 测试的 describe/it 回调天然长，不限函数行数
    files: ["tests/**"],
    rules: { "max-lines-per-function": "off" },
  },
);
