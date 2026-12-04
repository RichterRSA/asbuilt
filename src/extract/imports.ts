import { builtinModules } from "node:module";
import type { Fact } from "../facts/fact.ts";
import type { Coverage, Extracted, ExtractInput, Extractor } from "./extractor.ts";
import { coveredRoots, repoPackages } from "./js/packages.ts";
import {
  child,
  isNode,
  JS_FILE,
  type Node,
  nameOf,
  type Parsed,
  parse,
  stringOf,
  TEST_FILE,
  walk,
} from "./js/parse.ts";
import { type Aliases, isAliased, readAliases, resolveImport } from "./js/resolve.ts";

/**
 * Imports of JavaScript and TypeScript files: `import`, `export … from`, `require(…)` and `import(…)` with a string.
 * A relative import found among the repository's files is an `import` fact to that file, and so is one through a path
 * alias of the file's package (`compilerOptions.paths`); an alias with a prefix (`~/*`) that names no file is left out,
 * and a specifier that only a bare `*` matches is a package when it names no file. A package of the repository
 * itself (a workspace package, by its `package.json` name) is an `import` fact to that `package.json`. Any other
 * package is a `package` fact, with its npm package URL. Node's own modules are left out.
 */
export const imports: Extractor = { id: "imports", extract };

const BUILTIN = new Set(builtinModules);

async function extract(input: ExtractInput): Promise<Extracted> {
  const packages = await repoPackages(input);
  if (packages.length === 0) return { facts: [], covers: [] };
  const workspace = new Map<string, string>();
  for (const pkg of packages) if (pkg.name !== undefined) workspace.set(pkg.name, `${pkg.dir}package.json`);
  const known = new Set(input.files);
  const dirs = packages.map((pkg) => pkg.dir).sort((a, b) => b.length - a.length);
  const aliasesByDir = new Map<string, Aliases>();
  for (const dir of dirs) aliasesByDir.set(dir, await readAliases(input, dir));
  const facts: Fact[] = [];
  for (const file of input.files) {
    if (!JS_FILE.test(file) || file.includes("node_modules/") || file.endsWith(".d.ts")) continue;
    const dir = dirs.find((candidate) => file.startsWith(candidate));
    const aliases = (dir === undefined ? undefined : aliasesByDir.get(dir)) ?? [];
    const parsed = parse(file, await input.read(file));
    walk(parsed.result.program, (node) => {
      const specifier = specifierOf(node);
      if (specifier === undefined) return;
      const fact = factFor(specifier, parsed, node, { workspace, known, aliases });
      if (fact !== undefined) facts.push(fact);
    });
  }
  const covers: Coverage[] = coveredRoots(packages).flatMap((root) => [
    { kind: "import" as const, root },
    { kind: "package" as const, root },
  ]);
  return { facts, covers };
}

/** The module a node imports, if it is an import, a re-export, a `require` or an `import()` with a string. */
function specifierOf(node: Node): string | undefined {
  if (
    node.type === "ImportDeclaration" ||
    node.type === "ExportNamedDeclaration" ||
    node.type === "ExportAllDeclaration" ||
    node.type === "ImportExpression"
  ) {
    return stringOf(child(node, "source"));
  }
  if (node.type === "CallExpression" && nameOf(child(node, "callee")) === "require" && Array.isArray(node.arguments)) {
    const first = node.arguments[0];
    return isNode(first) ? stringOf(first) : undefined;
  }
  return undefined;
}

type Context = { workspace: ReadonlyMap<string, string>; known: ReadonlySet<string>; aliases: Aliases };

const ASSET_EXT =
  /\.(?:css|scss|sass|less|styl|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|eot|otf|json|wasm|mp3|mp4|pdf)(?:[?#].*)?$/i;

function factFor(
  specifier: string,
  parsed: Parsed,
  node: Node,
  { workspace, known, aliases }: Context,
): Fact | undefined {
  const at = { file: parsed.file, line: parsed.line(node.start) };
  // A bare specifier may still be a file through a catch-all alias (`"*": ["*", "node_modules/*"]`); if not, a package.
  const to = resolveImport(parsed.file, specifier, known, aliases);
  if (to !== undefined) return to === parsed.file ? undefined : { fact: "import", to, at };
  if (specifier.startsWith(".") || isAliased(specifier, aliases)) {
    if (TEST_FILE.test(parsed.file) || ASSET_EXT.test(specifier)) return undefined;
    return { fact: "unread", kind: "import", detail: specifier, reason: "unresolved", at };
  }
  if (specifier.startsWith("node:") || specifier.startsWith("/") || specifier.includes(":")) return undefined;
  const name = packageName(specifier);
  if (BUILTIN.has(name)) return undefined;
  const local = workspace.get(name);
  if (local !== undefined) return { fact: "import", to: local, at };
  return { fact: "package", package: `pkg:npm/${name}`, at };
}

/** `@scope/name/sub` → `@scope/name`; `name/sub` → `name`. */
export function packageName(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? specifier);
}
