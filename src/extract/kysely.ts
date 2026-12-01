import type { DataOp, Fact } from "../facts/fact.ts";
import type { Coverage, Extracted, ExtractInput, Extractor } from "./extractor.ts";
import { filesOf, repoPackages } from "./js/packages.ts";
import {
  child,
  isNode,
  JS_FILE,
  memberName,
  type Node,
  nameOf,
  type Parsed,
  parse,
  stringOf,
  templateText,
  walk,
} from "./js/parse.ts";
import { sqlTables } from "./sql.ts";

/**
 * Kysely: which tables the code reads and writes. A package that depends on `kysely` is looked at; a query builder
 * call names its table in its first argument (`selectFrom("engine.jobs as j")`), and the table is reported by its name
 * as written there, without the alias. The receiver isn't checked, so a transaction or a connection passed in counts
 * the same as the `Kysely` instance.
 *
 * When the package has a database interface (`interface DB { … }`, as kysely-codegen writes it), only its tables
 * count, and `sql` templates count too, for the tables their text names. Without one, every builder call counts and
 * `sql` templates don't.
 */
export const kysely: Extractor = { id: "kysely", extract };

const STORE = { package: "pkg:npm/kysely" };

const OPS: Record<string, DataOp> = {
  selectFrom: "read",
  innerJoin: "read",
  leftJoin: "read",
  rightJoin: "read",
  fullJoin: "read",
  crossJoin: "read",
  innerJoinLateral: "read",
  leftJoinLateral: "read",
  insertInto: "write",
  replaceInto: "write",
  updateTable: "write",
  mergeInto: "write",
  deleteFrom: "delete",
};

const MENTION = new RegExp(`\\b(?:${Object.keys(OPS).join("|")})\\s*[(<]|\\bsql\\s*\``);

async function extract(input: ExtractInput): Promise<Extracted> {
  const packages = await repoPackages(input);
  const nested = packages.map((pkg) => pkg.dir);
  const facts: Fact[] = [];
  const covers: Coverage[] = [];
  for (const pkg of packages.filter((candidate) => candidate.dependencies.has("kysely"))) {
    covers.push({ kind: "data", root: pkg.dir, store: STORE });
    const files = filesOf(input, pkg.dir, nested).filter((file) => JS_FILE.test(file));
    const parsed: Parsed[] = [];
    for (const file of files) {
      const text = await input.read(file);
      if (MENTION.test(text) || text.includes("interface DB")) parsed.push(parse(file, text));
    }
    const tables = knownTables(parsed);
    for (const file of parsed) {
      walk(file.result.program, (node) => {
        facts.push(...builderCall(node, tables, file), ...rawSql(node, tables, file));
      });
    }
  }
  return { facts, covers };
}

/** The keys of `interface DB` (or `type DB = { … }`), lower-cased to the name as written; undefined if there is none. */
function knownTables(files: Parsed[]): Map<string, string> | undefined {
  let tables: Map<string, string> | undefined;
  for (const file of files) {
    if (!file.text.includes("DB")) continue;
    walk(file.result.program, (node) => {
      const body =
        node.type === "TSInterfaceDeclaration" && nameOf(child(node, "id")) === "DB"
          ? child(node, "body")?.body
          : node.type === "TSTypeAliasDeclaration" && nameOf(child(node, "id")) === "DB"
            ? child(node, "typeAnnotation")?.members
            : undefined;
      if (!Array.isArray(body)) return;
      tables ??= new Map();
      for (const member of body) {
        if (!isNode(member) || member.type !== "TSPropertySignature") continue;
        const key = child(member, "key");
        const name = nameOf(key) ?? stringOf(key);
        if (name !== undefined) tables.set(name.toLowerCase(), name);
      }
    });
  }
  return tables;
}

/** `x.selectFrom("t as a")`, `x.insertInto("t")` and the rest: a data fact for each table named. */
function builderCall(node: Node, tables: Map<string, string> | undefined, parsed: Parsed): Fact[] {
  if (node.type !== "CallExpression" || !Array.isArray(node.arguments)) return [];
  const method = memberName(child(node, "callee"));
  const op = method === undefined ? undefined : OPS[method];
  const first = node.arguments[0];
  if (op === undefined || !isNode(first)) return [];
  const named = first.type === "ArrayExpression" && Array.isArray(first.elements) ? first.elements : [first];
  const facts: Fact[] = [];
  for (const element of named) {
    const text = isNode(element) ? stringOf(element) : undefined;
    if (text === undefined) continue;
    const written = text.split(/\s+as\s+/i)[0]?.trim() ?? "";
    const table = tables === undefined ? written : tables.get(written.toLowerCase());
    if (table === undefined || table === "") continue;
    facts.push({
      fact: "data",
      store: STORE,
      collection: table,
      op,
      at: { file: parsed.file, line: parsed.line(node.start) },
    });
  }
  return facts;
}

/** A `sql` template: a data fact for each known table its text names. */
function rawSql(node: Node, tables: Map<string, string> | undefined, parsed: Parsed): Fact[] {
  if (tables === undefined || node.type !== "TaggedTemplateExpression") return [];
  if (nameOf(child(node, "tag")) !== "sql") return [];
  const facts: Fact[] = [];
  for (const { name, op } of sqlTables(templateText(child(node, "quasi")))) {
    const table = tables.get(name.toLowerCase());
    if (table === undefined) continue;
    facts.push({
      fact: "data",
      store: STORE,
      collection: table,
      op,
      at: { file: parsed.file, line: parsed.line(node.start) },
    });
  }
  return facts;
}
