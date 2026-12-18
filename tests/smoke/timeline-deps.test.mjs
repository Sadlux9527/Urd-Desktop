import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import test from "node:test";
import ts from "typescript";

const root = resolve(import.meta.dirname, "../..");

function resolveLocal(fromFile, spec) {
  const base = resolve(dirname(fromFile), spec);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.mjs`,
    resolve(base, "index.ts"),
    resolve(base, "index.tsx"),
    resolve(base, "index.js"),
    resolve(base, "index.mjs"),
  ];
  for (const p of candidates) {
    if (existsSync(p) && statSync(p).isFile()) return p;
  }
  return null;
}

function isRuntimeImportClause(clause) {
  if (!clause) return true; // side-effect import: import "./x"
  if (clause.isTypeOnly) return false;
  if (clause.name) return true;
  const bindings = clause.namedBindings;
  if (!bindings) return false;
  if (ts.isNamespaceImport(bindings)) return true;
  return bindings.elements.some((el) => !el.isTypeOnly);
}

function isRuntimeExport(node) {
  if (node.isTypeOnly) return false;
  if (!node.exportClause) return true; // export * from "./x"
  if (ts.isNamespaceExport(node.exportClause)) return true;
  return node.exportClause.elements.some((el) => !el.isTypeOnly);
}

function collectStaticDeps(entryFile) {
  const visited = new Set();
  const externals = new Set();

  function walk(file) {
    const rel = relative(root, file).replaceAll("\\", "/");
    if (visited.has(rel)) return;
    visited.add(rel);

    const text = readFileSync(file, "utf8");
    const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);

    const specs = [];
    for (const stmt of sf.statements) {
      if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
        if (isRuntimeImportClause(stmt.importClause)) specs.push(stmt.moduleSpecifier.text);
      } else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
        if (isRuntimeExport(stmt)) specs.push(stmt.moduleSpecifier.text);
      }
    }

    for (const spec of specs) {
      if (spec.startsWith(".")) {
        const next = resolveLocal(file, spec);
        assert.ok(next, `cannot resolve import "${spec}" from ${rel}`);
        walk(next);
      } else {
        externals.add(spec);
      }
    }
  }

  walk(entryFile);
  return { local: [...visited].sort(), externals: [...externals].sort() };
}

test("timeline.ts static dependency graph does not pull in the preview module", () => {
  const { local } = collectStaticDeps(resolve(root, "src/timeline.ts"));
  assert.ok(
    !local.includes("src/preview.ts"),
    `src/timeline.ts should not depend on src/preview.ts (full graph: ${local.join(", ")})`,
  );
});
