import type { DataOp, Fact } from "../facts/fact.ts";
import type { Coverage, Extracted, ExtractInput, Extractor } from "./extractor.ts";
import {
  child,
  isNode,
  JS_FILE,
  memberName,
  type Node,
  nameOf,
  type Parsed,
  parse,
  templateText,
  walk,
} from "./js/parse.ts";
import { type PrismaModel, prismaModels } from "./prisma-schema.ts";
import { sqlTables } from "./sql.ts";

/**
 * Prisma: which tables the code reads and writes. The models come from the repository's `.prisma` files; a call of
 * a model's client method (`<anything>.user.findMany(…)`) is access to its table, by the table's real name (its
 * `@@map`, or the model's name). The client's variable isn't checked, so a client passed as a parameter or a
 * transaction's `tx` count the same. Raw SQL (`$queryRaw`, `$executeRaw` and their `Unsafe` forms) counts when its
 * text names a known table after `FROM`, `JOIN`, `INTO` or `UPDATE`.
 */
export const prisma: Extractor = { id: "prisma", extract };

/** The store every Prisma fact names: the client package, which a datastore's detect hint matches. */
const STORE = { package: "pkg:npm/@prisma/client" };

const OPS: Record<string, DataOp> = {
  findUnique: "read",
  findUniqueOrThrow: "read",
  findFirst: "read",
  findFirstOrThrow: "read",
  findMany: "read",
  count: "read",
  aggregate: "read",
  groupBy: "read",
  create: "write",
  createMany: "write",
  createManyAndReturn: "write",
  update: "write",
  updateMany: "write",
  updateManyAndReturn: "write",
  upsert: "write",
  delete: "delete",
  deleteMany: "delete",
};

const RAW = new Set(["$queryRaw", "$executeRaw", "$queryRawUnsafe", "$executeRawUnsafe"]);

async function extract(input: ExtractInput): Promise<Extracted> {
  const schemas = input.files.filter((file) => file.endsWith(".prisma") && !file.includes("node_modules/"));
  if (schemas.length === 0) return { facts: [], covers: [] };
  const models = new Map<string, PrismaModel>();
  for (const file of schemas)
    for (const model of prismaModels(await input.read(file))) models.set(model.delegate, model);
  const tables = new Map([...models.values()].map((model) => [model.table.toLowerCase(), model.table]));
  for (const model of models.values()) tables.set(model.name.toLowerCase(), model.table);

  const mention = new RegExp(`\\.\\s*(?:${[...models.keys(), ...RAW].map(escapeRegExp).join("|")})\\b`);
  const facts: Fact[] = [];
  for (const file of input.files) {
    if (!JS_FILE.test(file) || file.includes("node_modules/")) continue;
    const text = await input.read(file);
    if (!mention.test(text)) continue;
    const parsed = parse(file, text);
    walk(parsed.result.program, (node) => {
      facts.push(...clientCall(node, models, parsed), ...rawSql(node, tables, parsed));
    });
  }
  const covers: Coverage[] = [{ kind: "data", root: "", store: STORE }];
  return { facts, covers };
}

function escapeRegExp(text: string): string {
  return text.replace(/[$.*+?^()[\]{}|\\]/g, "\\$&");
}

/** `x.user.findMany(…)`: a data fact for the model's table, plus top-level where/select/data fields. */
function clientCall(node: Node, models: Map<string, PrismaModel>, parsed: Parsed): Fact[] {
  if (node.type !== "CallExpression") return [];
  const callee = child(node, "callee");
  const method = memberName(callee);
  const op = method === undefined ? undefined : OPS[method];
  if (op === undefined || callee === undefined) return [];
  const model = models.get(memberName(child(callee, "object")) ?? "");
  if (model === undefined) return [];
  const firstArg = Array.isArray(node.arguments) && isNode(node.arguments[0]) ? node.arguments[0] : undefined;
  const fields = prismaCallFields(firstArg);
  return [
    {
      fact: "data",
      store: STORE,
      collection: model.table,
      op,
      ...(fields === undefined ? {} : { fields }),
      at: { file: parsed.file, line: parsed.line(node.start) },
    },
  ];
}

function prismaCallFields(arg: Node | undefined): { read?: string[]; write?: string[]; filter?: string[] } | undefined {
  if (arg?.type !== "ObjectExpression") return undefined;
  const read = new Set<string>();
  const write = new Set<string>();
  const filter = new Set<string>();

  for (const prop of objectProps(arg)) {
    const key = propKey(prop);
    const val = child(prop, "value");
    if (key === "where") {
      for (const k of objectKeys(val)) filter.add(k);
    } else if (key === "select" || key === "include") {
      for (const k of objectKeys(val)) read.add(k);
    } else if (key === "data" || key === "create" || key === "update") {
      for (const k of objectKeys(val)) write.add(k);
    }
  }
  if (read.size === 0 && write.size === 0 && filter.size === 0) return undefined;
  return {
    ...(read.size > 0 ? { read: [...read].sort() } : {}),
    ...(write.size > 0 ? { write: [...write].sort() } : {}),
    ...(filter.size > 0 ? { filter: [...filter].sort() } : {}),
  };
}

function objectProps(node: Node | undefined): Node[] {
  if (node?.type !== "ObjectExpression" || !Array.isArray(node.properties)) return [];
  return node.properties.filter((p): p is Node => isNode(p) && p.type === "Property");
}

function propKey(prop: Node): string | undefined {
  const key = child(prop, "key");
  if (key === undefined) return undefined;
  return nameOf(key) ?? (key.type === "Literal" && typeof key.value === "string" ? key.value : undefined);
}

function objectKeys(node: Node | undefined): string[] {
  const keys: string[] = [];
  for (const prop of objectProps(node)) {
    const k = propKey(prop);
    if (k !== undefined && !k.startsWith("AND") && !k.startsWith("OR") && !k.startsWith("NOT")) keys.push(k);
  }
  return keys;
}

/** Raw SQL: a data fact for each known table its text names. */
function rawSql(node: Node, tables: Map<string, string>, parsed: Parsed): Fact[] {
  let tag: string | undefined;
  let sql = "";
  if (node.type === "TaggedTemplateExpression") {
    tag = memberName(child(node, "tag"));
    sql = templateText(child(node, "quasi"));
  } else if (node.type === "CallExpression") {
    tag = memberName(child(node, "callee"));
    const first = Array.isArray(node.arguments) ? node.arguments[0] : undefined;
    sql = isNode(first) ? literalText(first) : "";
  }
  if (tag === undefined || !RAW.has(tag) || sql === "") return [];
  const facts: Fact[] = [];
  const seen = new Set<string>();
  for (const { name, op } of sqlTables(sql)) {
    const table = tables.get((name.split(".").pop() ?? "").toLowerCase());
    if (table === undefined || seen.has(`${table} ${op}`)) continue;
    seen.add(`${table} ${op}`);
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

function literalText(node: Node): string {
  if (node.type === "Literal") return typeof node.value === "string" ? node.value : "";
  return templateText(node);
}
