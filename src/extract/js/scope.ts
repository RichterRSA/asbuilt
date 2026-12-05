import type { ExtractInput } from "../extractor.ts";
import { child, isNode, JS_FILE, type Node, nameOf, nodes, type Parsed, parse, stringOf } from "./parse.ts";
import { type Aliases, readAliases, resolveImport } from "./resolve.ts";

/**
 * What a file declares at its top level and where its imports come from, so a schema or a type named in one file can
 * be found in another. Shapes are read from declarations, so only declarations are kept: a `const`, a function, an
 * interface, a type alias, an enum.
 */
export type Scope = {
  parsed: Parsed;
  decls: Map<string, Node>;
  imports: Map<string, { scope: Scope; name: string }>;
  /** Exported name to local name; `export { a as b }` and `export const a`. */
  exports: Map<string, string>;
};

/** A declaration found by name, with the scope of the file it is in. */
export type Found = { scope: Scope; node: Node };

/** Loads the scope of a file, and of the files it imports, to a depth. A file is read and parsed once. */
export type ScopeLoader = (file: string, text?: string) => Promise<Scope | undefined>;

const DEPTH = 3;

export function scopeLoader(input: ExtractInput, packages: readonly { dir: string }[]): ScopeLoader {
  const known = new Set(input.files);
  const loaded = new Map<string, Scope | undefined>();
  const aliasesOf = new Map<string, Promise<Aliases>>();
  const aliases = (file: string): Promise<Aliases> => {
    const dir = packages
      .map((pkg) => pkg.dir)
      .filter((candidate) => file.startsWith(candidate))
      .sort((a, b) => b.length - a.length)[0];
    const key = dir ?? "";
    let found = aliasesOf.get(key);
    if (found === undefined) {
      found = readAliases(input, key);
      aliasesOf.set(key, found);
    }
    return found;
  };

  const load = async (file: string, depth: number, text?: string): Promise<Scope | undefined> => {
    if (loaded.has(file)) return loaded.get(file);
    if (!JS_FILE.test(file) || file.endsWith(".d.ts") || !known.has(file)) return undefined;
    const scope = declare(parse(file, text ?? (await input.read(file))));
    loaded.set(file, scope);
    if (depth <= 0) return scope;
    const paths = await aliases(file);
    for (const [local, spec] of imports(scope.parsed)) {
      const target = resolveImport(file, spec.from, known, paths);
      const other = target === undefined ? undefined : await load(target, depth - 1);
      if (other !== undefined) scope.imports.set(local, { scope: other, name: spec.name });
    }
    return scope;
  };
  return (file, text) => load(file, DEPTH, text);
}

function declare(parsed: Parsed): Scope {
  const scope: Scope = { parsed, decls: new Map(), imports: new Map(), exports: new Map() };
  for (const statement of nodes(parsed.result.program.body)) {
    const exported = statement.type === "ExportNamedDeclaration";
    const declaration = exported ? child(statement, "declaration") : statement;
    if (declaration !== undefined) declareNode(scope, declaration, exported);
    if (exported && Array.isArray(statement.specifiers)) {
      for (const specifier of statement.specifiers) {
        if (!isNode(specifier)) continue;
        const local = nameOf(child(specifier, "local"));
        const name = nameOf(child(specifier, "exported")) ?? stringOf(child(specifier, "exported"));
        // A re-export (`export { a } from "./b"`) is an import under the name it is exported as.
        if (local !== undefined && name !== undefined) scope.exports.set(name, statement.source == null ? local : name);
      }
    }
    if (statement.type === "ExportDefaultDeclaration") {
      const inner = child(statement, "declaration");
      const name = nameOf(child(inner ?? statement, "id")) ?? nameOf(inner);
      if (name !== undefined) scope.exports.set("default", name);
    }
  }
  return scope;
}

function declareNode(scope: Scope, node: Node, exported: boolean): void {
  const note = (name: string | undefined, declaration: Node) => {
    if (name === undefined) return;
    scope.decls.set(name, declaration);
    if (exported) scope.exports.set(name, name);
  };
  if (node.type === "VariableDeclaration" && Array.isArray(node.declarations)) {
    for (const declarator of node.declarations) {
      if (isNode(declarator)) note(nameOf(child(declarator, "id")), declarator);
    }
  } else if (
    node.type === "FunctionDeclaration" ||
    node.type === "TSInterfaceDeclaration" ||
    node.type === "TSTypeAliasDeclaration" ||
    node.type === "TSEnumDeclaration"
  ) {
    note(nameOf(child(node, "id")), node);
  }
}

/** The local names an import brings in, with the specifier and the name it takes from there. */
function imports(parsed: Parsed): Map<string, { from: string; name: string }> {
  const found = new Map<string, { from: string; name: string }>();
  for (const statement of nodes(parsed.result.program.body)) {
    const from = stringOf(child(statement, "source"));
    if (from === undefined || !Array.isArray(statement.specifiers)) continue;
    if (statement.type === "ExportNamedDeclaration") {
      for (const specifier of statement.specifiers) {
        if (!isNode(specifier)) continue;
        const local = nameOf(child(specifier, "local")) ?? stringOf(child(specifier, "local"));
        const name = nameOf(child(specifier, "exported")) ?? stringOf(child(specifier, "exported"));
        if (local !== undefined && name !== undefined) found.set(name, { from, name: local });
      }
      continue;
    }
    if (statement.type !== "ImportDeclaration") continue;
    for (const specifier of statement.specifiers) {
      if (!isNode(specifier)) continue;
      const local = nameOf(child(specifier, "local"));
      if (local === undefined) continue;
      if (specifier.type === "ImportDefaultSpecifier") found.set(local, { from, name: "default" });
      if (specifier.type === "ImportSpecifier") {
        const imported = child(specifier, "imported");
        found.set(local, { from, name: nameOf(imported) ?? stringOf(imported) ?? local });
      }
    }
  }
  return found;
}

/** A declaration by name: in the file, or in the file an import of that name comes from (through re-exports). */
export function lookup(scope: Scope, name: string, depth = 0): Found | undefined {
  if (depth > DEPTH + 2) return undefined;
  const node = scope.decls.get(name);
  if (node !== undefined) return { scope, node };
  const imported = scope.imports.get(name);
  if (imported === undefined) return undefined;
  const local = imported.scope.exports.get(imported.name);
  return local === undefined ? undefined : lookup(imported.scope, local, depth + 1);
}
