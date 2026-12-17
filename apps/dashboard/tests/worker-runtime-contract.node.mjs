/**
 * Guards the assumption that makes the `cloudflare:` stub in worker-runtime-hooks.node.mjs
 * faithful: the built bundle imports the workerd namespace but never reads from it.
 *
 * If a future vinext/plugin-rsc build starts dereferencing it, the stub would hand back
 * undefined instead of a real binding and every suite would keep passing against a Worker
 * that is broken in production. That must fail here, loudly, rather than at the edge.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";

const BUNDLE = new URL("../dist/server/index.js", import.meta.url);

test("the cloudflare: worker namespace import is present but unused", async () => {
  const source = await readFile(BUNDLE, "utf8");
  const namespaceImport =
    /import\s*\*\s*as\s*([A-Za-z_$][\w$]*)\s*from\s*"cloudflare:workers"/.exec(source);

  if (namespaceImport === null) {
    // The import disappeared: the stub is now unnecessary but harmless. Assert no OTHER
    // form of cloudflare: import slipped in that the stub would not cover.
    const otherForms = source.match(/from\s*"cloudflare:[^"]*"/g) ?? [];
    for (const form of otherForms) {
      assert.match(
        form,
        /"cloudflare:workers"/,
        `unrecognised cloudflare: import ${form} — extend worker-runtime-hooks.node.mjs`,
      );
    }
    return;
  }

  const alias = namespaceImport[1];
  const dereferences = namespaceDereferences(BUNDLE, alias);
  assert.equal(
    dereferences.length,
    0,
    `the bundle now reads ${dereferences.length} member(s) off the cloudflare:workers ` +
      `namespace (${alias}). The empty stub in worker-runtime-hooks.node.mjs would return ` +
      `undefined for those, so the suites would pass against a broken Worker. Provide a ` +
      `real binding for each member instead of widening the stub.`,
  );
});

/**
 * Member reads (`ns.x`, `ns["x"]`) of the module-level `cloudflare:workers` namespace binding,
 * resolved by binding rather than by name (2026-12-17). A regex on `alias.` was only sound
 * while the minifier gave the import a name nothing else used. From vite 8.4 it is named `n`,
 * and `n` is also a local in hundreds of nested scopes (`let n = new Headers(...); n.set(...)`),
 * so the regex counted 372 "reads" that are not the namespace at all. TypeScript's checker
 * resolves each identifier to its declaration, so only true reads of the import count; a
 * shadowing local can no longer hide one or fake one.
 */
function namespaceDereferences(bundleUrl, alias) {
  const file = fileURLToPath(bundleUrl);
  const program = ts.createProgram([file], {
    allowJs: true,
    noEmit: true,
    noResolve: true,
    noLib: true,
    types: [],
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
  });
  const sourceFile = program.getSourceFile(file);
  const checker = program.getTypeChecker();
  let binding;
  sourceFile.forEachChild((node) => {
    const bindings = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : undefined;
    if (
      bindings &&
      ts.isNamespaceImport(bindings) &&
      node.moduleSpecifier.text === "cloudflare:workers" &&
      bindings.name.text === alias
    ) {
      binding = checker.getSymbolAtLocation(bindings.name);
    }
  });
  assert.ok(binding, `could not resolve the ${alias} namespace binding in the bundle`);
  const reads = [];
  const visit = (node) => {
    if (
      (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
      ts.isIdentifier(node.expression) &&
      checker.getSymbolAtLocation(node.expression) === binding
    ) {
      reads.push(node.getText(sourceFile).slice(0, 80));
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return reads;
}
