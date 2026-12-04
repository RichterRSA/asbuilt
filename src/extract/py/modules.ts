import { posix } from "node:path";
import type { Fact } from "../../facts/fact.ts";
import { fieldNodes, fieldOf, lineOf, type Node, type Parsed } from "./parse.ts";
import { normalize, type Project } from "./projects.ts";

/** Import names that aren't their distribution's name. The first distribution a project declares is the one. */
const KNOWN: Record<string, readonly string[]> = {
  PIL: ["pillow"],
  yaml: ["pyyaml"],
  dateutil: ["python-dateutil"],
  bs4: ["beautifulsoup4"],
  jwt: ["pyjwt"],
  dotenv: ["python-dotenv"],
  sklearn: ["scikit-learn"],
  cv2: ["opencv-python", "opencv-python-headless", "opencv-contrib-python"],
  docx: ["python-docx"],
  fitz: ["pymupdf"],
};

/**
 * The declared distribution a module comes from: the longest dotted prefix of its name, with dots as hyphens, that
 * the project declares (`azure.data.tables.aio` is `azure-data-tables`), else the known mismatches.
 */
export function distributionOf(module: string, deps: ReadonlySet<string>): string | undefined {
  const parts = module.split(".");
  for (let length = parts.length; length >= 1; length--) {
    const name = normalize(parts.slice(0, length).join("-"));
    if (deps.has(name)) return name;
  }
  return (KNOWN[parts[0] ?? ""] ?? []).find((name) => deps.has(name));
}

/** A name an import takes: the name in the module, and what it is called here. */
type Item = { name: string; local: string };

/** One import statement: the module (with `level` leading dots for a relative one) and the names it takes from it. */
type Statement = { module: string; level: number; items: Item[]; alias: string | undefined; line: number };

function statementsOf(parsed: Parsed): Statement[] {
  const found: Statement[] = [];
  const kinds = [{ kind: "import_statement" }, { kind: "import_from_statement" }];
  const itemOf = (item: Node): Item => {
    const aliased = item.kind() === "aliased_import";
    const name = (aliased ? fieldOf(item, "name") : item)?.text() ?? "";
    return { name, local: (aliased ? fieldOf(item, "alias")?.text() : undefined) ?? name };
  };
  for (const node of parsed.root.findAll({ rule: { any: kinds } })) {
    const line = lineOf(node);
    if (node.kind() === "import_statement") {
      for (const item of fieldNodes(node, "name")) {
        const { name, local } = itemOf(item);
        found.push({ module: name, level: 0, items: [], alias: local === name ? undefined : local, line });
      }
      continue;
    }
    const module = fieldOf(node, "module_name");
    if (module === undefined) continue;
    const relative = module.kind() === "relative_import";
    const level = relative
      ? (module
          .children()
          .find((child) => child.kind() === "import_prefix")
          ?.text().length ?? 0)
      : 0;
    const dotted = relative ? module.children().find((child) => child.kind() === "dotted_name") : module;
    const items = fieldNodes(node, "name")
      .map(itemOf)
      .filter((item) => item.name !== "");
    found.push({ module: dotted?.text() ?? "", level, items, alias: undefined, line });
  }
  return found;
}

/** `a/b` as a module's file: `a/b.py`, or `a/b/__init__.py`. */
function fileOf(base: string, parts: readonly string[], known: ReadonlySet<string>): string | undefined {
  const path = posix.join(base, ...parts);
  const candidates =
    parts.length === 0 ? [posix.join(path, "__init__.py")] : [`${path}.py`, posix.join(path, "__init__.py")];
  return candidates.find((candidate) => known.has(candidate));
}

/** A file of the repository an import reaches, and, for a name taken from it, what it is called here. */
export type Link = { file: string; line: number; local?: string; name?: string };

/** The files a statement imports: none when its module isn't among the repository's. */
function linksOf(statement: Statement, here: string, roots: readonly string[], known: ReadonlySet<string>): Link[] {
  const parts = statement.module === "" ? [] : statement.module.split(".");
  const { line } = statement;
  let bases = roots;
  if (statement.level > 0) {
    const base = posix.join(here === "" ? "." : here, ...Array<string>(statement.level - 1).fill(".."));
    if (base.startsWith("..")) return [];
    bases = [base === "." ? "" : base];
  }
  const find = (names: readonly string[]) =>
    bases.map((base) => fileOf(base, names, known)).find((file) => file !== undefined);
  if (statement.items.length === 0) {
    // `import a.b.c` is the longest prefix that is a module.
    for (let length = parts.length; length >= 1; length--) {
      const file = find(parts.slice(0, length));
      if (file !== undefined) {
        return [
          {
            file,
            line,
            ...(statement.alias !== undefined && length === parts.length ? { local: statement.alias } : {}),
          },
        ];
      }
    }
    return [];
  }
  const links: Link[] = [];
  const module = parts.length === 0 && statement.level === 0 ? undefined : find(parts);
  for (const { name, local } of statement.items) {
    const submodule = find([...parts, name]);
    if (submodule !== undefined) links.push({ file: submodule, line, local });
    else if (module !== undefined) links.push({ file: module, line, local, name });
  }
  return links;
}

const hereOf = (file: string): string => (posix.dirname(file) === "." ? "" : posix.dirname(file));

/** What the names a file imports from the repository's files are: a file (a module) or a name in one. */
export function importBindings(parsed: Parsed, project: Project, known: ReadonlySet<string>): Map<string, Link> {
  const bindings = new Map<string, Link>();
  const roots = [...new Set([...project.roots, hereOf(parsed.file)])];
  for (const statement of statementsOf(parsed)) {
    for (const link of linksOf(statement, hereOf(parsed.file), roots, known)) {
      if (link.local !== undefined) bindings.set(link.local, link);
    }
  }
  return bindings;
}

/**
 * The `import` and `package` facts of a file. An import of a module among the repository's files (found from the
 * project's roots and the file's own folder, or by its dots) is an `import` to that file, once per file. Any other
 * import of a module a project declares is a `package`, with its PyPI package URL.
 */
export function importFacts(parsed: Parsed, project: Project, known: ReadonlySet<string>): Fact[] {
  const facts: Fact[] = [];
  const seen = new Set<string>();
  const roots = [...new Set([...project.roots, hereOf(parsed.file)])];
  for (const statement of statementsOf(parsed)) {
    const links = linksOf(statement, hereOf(parsed.file), roots, known);
    if (links.length > 0) {
      for (const { file, line } of links) {
        if (file === parsed.file || seen.has(file)) continue;
        seen.add(file);
        facts.push({ fact: "import", to: file, at: { file: parsed.file, line } });
      }
      continue;
    }
    if (statement.level > 0) {
      facts.push({
        fact: "unread",
        kind: "import",
        detail: `${".".repeat(statement.level)}${statement.module}`,
        reason: "unresolved",
        at: { file: parsed.file, line: statement.line },
      });
      continue;
    }
    const dist = distributionOf(statement.module, project.deps);
    const key = `${dist} ${statement.line}`;
    if (dist === undefined || seen.has(key)) continue;
    seen.add(key);
    facts.push({ fact: "package", package: `pkg:pypi/${dist}`, at: { file: parsed.file, line: statement.line } });
  }
  return facts;
}
