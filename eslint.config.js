// 只管可读性：命名、复杂度、嵌套。格式交给 Prettier，类型交给 tsc，这里不重复。
// 已有的违规记在 eslint-suppressions.json（ESLint 自带的批量抑制），新代码不许再加；
// 改好了一处，跑 pnpm lint:fix 把数字降下来。不认 eslint-disable 注释。
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

const camel = ["camelCase"];
// 函数名用 camelCase；PascalCase 只给 .tsx 里的 React 组件（函数声明和箭头函数都算）
const naming = (pascalOk) => {
  const fn = pascalOk ? ["camelCase", "PascalCase"] : camel;
  return [
    "error",
    { selector: "default", format: camel, leadingUnderscore: "allow", trailingUnderscore: "allow" },
    { selector: "variable", format: [...fn, "UPPER_CASE"], leadingUnderscore: "allow" },
    { selector: "function", format: fn, leadingUnderscore: "allow" },
    { selector: "parameter", format: ["camelCase", "PascalCase"], leadingUnderscore: "allow" },
    { selector: "method", format: camel, leadingUnderscore: "allow" },
    // 测试里的 IPC 桩照搬 Rust 命令名（conv_list），带引号的键（"fs.stat"、截图名）不管
    { selector: "objectLiteralMethod", format: ["camelCase", "snake_case"], leadingUnderscore: "allow" },
    { selector: "objectLiteralMethod", modifiers: ["requiresQuotes"], format: null },
    { selector: "typeLike", format: ["PascalCase"] },
    { selector: "enumMember", format: ["PascalCase", "UPPER_CASE"] },
    // 键名常照搬服务端 JSON、请求头、CSS，解构出来的也一样，不管
    { selector: ["property", "import"], format: null },
    { selector: ["variable", "parameter"], modifiers: ["destructured"], format: null },
  ];
};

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
      "@typescript-eslint/naming-convention": naming(false),
      complexity: ["error", 15],
      "max-depth": ["error", 4],
      "max-params": ["error", 5],
      "max-lines-per-function": ["error", { max: 80, skipBlankLines: true, skipComments: true }],
      "no-nested-ternary": "error",
    },
  },
  {
    files: ["**/*.tsx"],
    rules: { "@typescript-eslint/naming-convention": naming(true) },
  },
  {
    // 测试的 describe/it 回调天然长，不限函数行数
    files: ["tests/**"],
    rules: { "max-lines-per-function": "off" },
  },
);
