// Isolated, unbundled coretest builds; no writes to the checkout's generated schemas.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { build as vite } from "vite";
import { env, root, step } from "./coretest.mjs";

const variant = process.argv[2] ?? "normal";
if (!["normal", "no-katex", "profile"].includes(variant) || process.platform !== "darwin")
  throw new Error("Use on Mac: normal | no-katex | profile");
const out = join(root, "tmp/p4s10");
mkdirSync(out, { recursive: true });
const dir = mkdtempSync(join(out, `${variant}-build-`));
const archive = join(dir, "native.tar");
execFileSync("git", ["archive", "-o", archive, "HEAD", "src-tauri"], { cwd: root });
execFileSync("/usr/bin/tar", ["-xf", archive, "-C", dir]);
symlinkSync(join(root, "node_modules"), join(dir, "node_modules"), "dir");
const manifest = {};
process.env.C2DESK_SMOKE = "1";
await vite({
  root,
  build: { outDir: join(dir, "dist") },
  plugins: [
    {
      name: "mac-bench-only",
      enforce: "pre",
      transform(code, id) {
        if (variant === "no-katex" && id === join(root, "src/markdown.ts")) {
          return code.replace(
            'import katex from "katex";',
            'const katex = { renderToString() { throw new Error("KaTeX omitted in boot probe"); } };',
          );
        }
        if (variant !== "profile") return;
        if (id === join(root, "src/App.tsx")) {
          return code.replace(
            /import\("(\.\/components\/(?:Settings|SearchPalette))"\)\.then\(\(m\) => \(\{ default: m\.(\w+) \}\)\)/g,
            (_, path, component) =>
              `(globalThis.__benchImport ?? ((_name, load) => load()))(${JSON.stringify(component)}, () => import(${JSON.stringify(path)})).then((m) => ({ default: m.${component} }))`,
          );
        }
        const react = id.endsWith("/react-dom/cjs/react-dom-client.production.js");
        if (react || id === join(root, "src/markdown.ts")) {
          // Wrap whole synchronous React phases, not each fiber. Keep this out of timing builds.
          for (const name of react
            ? ["renderRootSync", "renderRootConcurrent", "commitRoot", "flushLayoutEffects"]
            : ["md", "mdStreamParts"]) {
            const re = new RegExp(`(function ${name}\\([^]*?\\)[^\\n]* \\{)([^]*?)(\\n\\})`);
            if (!re.test(code)) throw new Error(`React profile anchor missing: ${name}`);
            code = code.replace(
              re,
              (_, head, body, tail) =>
                `${head}const benchSpan = globalThis.__benchSpan; const benchT = benchSpan && performance.now(); try {${body}\n} finally { if (benchSpan) benchSpan(${JSON.stringify(name)}, benchT); }${tail}`,
            );
          }
          return code;
        }
        if (id !== join(root, "src/components/Chat.tsx")) return;
        const span = (name) => `(globalThis.__benchSpan ?? ((_name, fn) => fn()))(${JSON.stringify(name)}, () => `;
        for (const [before, after] of [
          ["const turnUserById = useMemo(() => {", `const turnUserById = useMemo(() => ${span("turnUserById")}{`],
          ["return map;\n  }, [items]);", "return map;\n  }), [items]);"],
          ["const ends = useMemo(() => {", `const ends = useMemo(() => ${span("turn spans")}{`],
          [
            "return (spans.current = map);\n  }, [items, running]);",
            "return (spans.current = map);\n  }), [items, running]);",
          ],
          ["{items.map((it) => (", `{${span("row JSX")}items.map((it) => (`],
          ["        ))}\n          {running && <Working", "        )))}\n          {running && <Working"],
          [
            "hydrateLocalImages(col.current); }, [items]);",
            `${span("hydrate local images")}hydrateLocalImages(col.current)); }, [items]);`,
          ],
        ]) {
          if (!code.includes(before)) throw new Error(`Profile anchor missing: ${before}`);
          code = code.replace(before, after);
        }
        return code;
      },
      generateBundle(_options, bundle) {
        for (const [name, item] of Object.entries(bundle))
          if (item.type === "chunk") {
            manifest[name] = {
              bytes: Buffer.byteLength(item.code),
              gzip: gzipSync(item.code).length,
              imports: item.imports,
              dynamic: item.dynamicImports,
              katex: Object.entries(item.modules)
                .filter(([p]) => /[/]katex[/]/.test(p))
                .map(([p, m]) => [p.split("/").pop(), m.renderedLength]),
            };
          }
      },
    },
  ],
});
writeFileSync(join(out, `${variant}-chunks.json`), JSON.stringify(manifest, null, 2));
const config = join(dir, "bench.conf.json");
const coretest = JSON.parse(readFileSync(join(dir, "src-tauri/tauri.core-test.conf.json"), "utf8"));
coretest.build.beforeBuildCommand = "";
coretest.app.security.capabilities.push({
  identifier: "bench-window",
  windows: ["main"],
  permissions: ["core:window:allow-hide", "core:window:allow-set-focus"],
});
writeFileSync(config, JSON.stringify(coretest));
const target = join(root, "src-tauri/target");
const executable = join(target, "debug/urd-desktop"),
  previous = join(dir, "previous-debug");
const keep = existsSync(executable);
if (keep) renameSync(executable, previous);
try {
  if (
    await step(
      join(root, "node_modules/.bin/tauri"),
      ["build", "--config", config, "--debug", "--no-bundle", "--", "--locked"],
      { cwd: dir, env: { ...env, CARGO_TARGET_DIR: target } },
    )
  ) {
    renameSync(executable, join(out, `coretest-${variant}`));
  } else process.exitCode = 1;
} finally {
  if (existsSync(executable)) renameSync(executable, join(dir, "built-debug"));
  if (keep) renameSync(previous, executable);
}
