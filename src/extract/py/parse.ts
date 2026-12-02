import type { SgNode } from "@ast-grep/napi";

/** File extension read as Python. */
export const PY_FILE = /\.py$/;

/** Folders of installed or generated code, never the repository's own. */
const FOREIGN = /(?:^|\/)(?:\.venv|venv|env|site-packages|\.python_packages|__pycache__|node_modules)\//;

export const isForeign = (file: string): boolean => FOREIGN.test(file);

export type Node = SgNode;

/** A parsed Python file, with a way to read what its nodes state. */
export type Parsed = { file: string; root: Node; imports: Map<string, string> };

export type Parse = (file: string, text: string) => Parsed;

let loaded: Promise<Parse> | undefined;

/**
 * The Python parser. It is a native module, so it is loaded the first time a Python extractor needs it, not when
 * asbuilt is: a repository with no Python never loads it. Syntax errors don't throw: the parser recovers and the facts
 * it can see remain.
 */
export function pythonParser(): Promise<Parse> {
  loaded ??= (async () => {
    const [napi, python] = await Promise.all([import("@ast-grep/napi"), import("@ast-grep/lang-python")]);
    // The library wants each language registered once per process.
    napi.registerDynamicLanguage({ python: python.default });
    return (file: string, text: string): Parsed => {
      const root: Node = napi.parse("python", text).root();
      return { file, root, imports: importMap(root) };
    };
  })();
  return loaded;
}

/** The line, from 1, a node starts on. */
export const lineOf = (node: Node): number => node.range().start.line + 1;

/** The statements of a module, as they are written at its top level (not inside an `if`, `try` or function). */
export const statements = (root: Node): Node[] => root.children().filter((node) => node.isNamed());

/** The named children of a node's field, or `[]`. */
export function fieldNodes(node: Node, name: string): Node[] {
  return node.fieldChildren(name);
}

/** A node's field, as a node. */
export function fieldOf(node: Node, name: string): Node | undefined {
  return node.field(name) ?? undefined;
}

/**
 * What each name a file imports stands for, as a dotted path: `import azure.functions as func` gives
 * `func → azure.functions`, `from azure.functions import AuthLevel` gives `AuthLevel → azure.functions.AuthLevel`.
 * Relative imports name nothing outside the repository and are left out.
 */
function importMap(root: Node): Map<string, string> {
  const map = new Map<string, string>();
  // Imports inside functions and `try` blocks bind names too, so every import statement counts.
  for (const statement of root.findAll({
    rule: { any: [{ kind: "import_statement" }, { kind: "import_from_statement" }] },
  })) {
    if (statement.kind() === "import_statement") {
      for (const item of fieldNodes(statement, "name")) {
        if (item.kind() === "aliased_import") {
          const alias = fieldOf(item, "alias")?.text();
          const name = fieldOf(item, "name")?.text();
          if (alias !== undefined && name !== undefined) map.set(alias, name);
        } else {
          // `import a.b.c` binds `a`.
          const name = item.text();
          map.set(name.split(".")[0] ?? name, name.split(".")[0] ?? name);
        }
      }
    } else if (statement.kind() === "import_from_statement") {
      const module = fieldOf(statement, "module_name");
      if (module === undefined || module.kind() !== "dotted_name") continue;
      for (const item of fieldNodes(statement, "name")) {
        const name = fieldOf(item, "name")?.text() ?? item.text();
        const local = item.kind() === "aliased_import" ? fieldOf(item, "alias")?.text() : name;
        if (local !== undefined) map.set(local, `${module.text()}.${name}`);
      }
    }
  }
  return map;
}

/** A chain of names (`func.AuthLevel.ANONYMOUS`) as a dotted path, with its first name replaced by what it was imported as. */
export function dotted(parsed: Parsed, node: Node | undefined): string | undefined {
  const parts: string[] = [];
  let current = node;
  while (current?.kind() === "attribute") {
    const name = fieldOf(current, "attribute");
    if (name === undefined) return undefined;
    parts.unshift(name.text());
    current = fieldOf(current, "object");
  }
  if (current?.kind() !== "identifier") return undefined;
  const head = current.text();
  return [parsed.imports.get(head) ?? head, ...parts].join(".");
}

/**
 * The text of a plain string literal: not an f-string, bytes, or concatenation, and without escapes (which would need
 * decoding). `undefined` for anything else.
 */
export function stringOf(node: Node | undefined): string | undefined {
  if (node?.kind() !== "string") return undefined;
  const parts = node.children();
  const start = parts[0];
  const end = parts[parts.length - 1];
  if (start?.kind() !== "string_start" || end?.kind() !== "string_end") return undefined;
  if (/[fFbB]/.test(start.text())) return undefined;
  const middle = parts.slice(1, -1);
  if (middle.some((part) => part.kind() !== "string_content")) return undefined;
  const text = middle.map((part) => part.text()).join("");
  return text.includes("\\") && !/[rR]/.test(start.text()) ? undefined : text;
}

/** The environment variable a value reads: `os.environ["X"]`, `os.environ.get("X")` or `os.getenv("X")`, with any default. */
export function envNameOf(parsed: Parsed, node: Node | undefined): string | undefined {
  if (node?.kind() === "subscript") {
    if (dotted(parsed, fieldOf(node, "value")) !== "os.environ") return undefined;
    return stringOf(fieldOf(node, "subscript"));
  }
  if (node?.kind() !== "call") return undefined;
  const callee = dotted(parsed, fieldOf(node, "function"));
  if (callee !== "os.environ.get" && callee !== "os.getenv") return undefined;
  const args = argumentsOf(node);
  return stringOf(args.positional[0] ?? args.keyword.get("key"));
}

/** A call's argument nodes: `positional` in order, `keyword` by name, and whether `*args` or `**kwargs` hide others. */
export type Arguments = { positional: Node[]; keyword: Map<string, Node>; spread: boolean };

export function argumentsOf(call: Node): Arguments {
  const found: Arguments = { positional: [], keyword: new Map(), spread: false };
  const list = fieldOf(call, "arguments");
  if (list?.kind() !== "argument_list") return found;
  for (const arg of list.children().filter((child) => child.isNamed())) {
    const kind = arg.kind();
    if (kind === "keyword_argument") {
      const name = fieldOf(arg, "name")?.text();
      const value = fieldOf(arg, "value");
      if (name !== undefined && value !== undefined) found.keyword.set(name, value);
    } else if (kind === "list_splat" || kind === "dictionary_splat") found.spread = true;
    else if (kind !== "comment") found.positional.push(arg);
  }
  return found;
}

/** The module-level names assigned exactly once, as `NAME = value` or `NAME: type = value`, with what they hold. */
export function moduleConsts(root: Node): Map<string, Node> {
  const seen = new Map<string, Node | null>();
  for (const statement of statements(root)) {
    const assignment = statement.kind() === "expression_statement" ? statement.children()[0] : undefined;
    if (assignment?.kind() !== "assignment") continue;
    const left = fieldOf(assignment, "left");
    const right = fieldOf(assignment, "right");
    if (left?.kind() !== "identifier") continue;
    const name = left.text();
    seen.set(name, seen.has(name) || right === undefined ? null : right);
  }
  const consts = new Map<string, Node>();
  for (const [name, value] of seen) if (value !== null) consts.set(name, value);
  return consts;
}
