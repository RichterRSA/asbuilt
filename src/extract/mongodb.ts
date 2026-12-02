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
  TEST_FILE,
  walk,
} from "./js/parse.ts";
import { collectionOfModel } from "./mongoose-names.ts";

/**
 * MongoDB: which collections the code reads and writes, through the `mongodb` driver or Mongoose. Packages that depend
 * on either are read. A driver collection is `<anything>.collection(name)`; a Mongoose model is one the repository
 * defines with `model(name, schema)`, reached as `models.Name`, `model("Name")`, a call of a function that returns one,
 * a name bound to any of those, or a name that is the model's own (imported under it, or written as it, with or
 * without `Model` after it). The method called on either gives the op. Test
 * files don't count: they define throwaway models and use throwaway databases.
 */
export const mongodb: Extractor = { id: "mongodb", extract };

const DRIVER = { package: "pkg:npm/mongodb" };
const MONGOOSE = { package: "pkg:npm/mongoose" };

const OPS: Record<string, DataOp> = {
  find: "read",
  findOne: "read",
  findById: "read",
  aggregate: "read",
  countDocuments: "read",
  estimatedDocumentCount: "read",
  count: "read",
  distinct: "read",
  exists: "read",
  watch: "read",
  create: "write",
  insertOne: "write",
  insertMany: "write",
  updateOne: "write",
  updateMany: "write",
  replaceOne: "write",
  findOneAndUpdate: "write",
  findOneAndReplace: "write",
  findByIdAndUpdate: "write",
  bulkWrite: "write",
  bulkSave: "write",
  deleteOne: "delete",
  deleteMany: "delete",
  findOneAndDelete: "delete",
  findByIdAndDelete: "delete",
  findOneAndRemove: "delete",
  findByIdAndRemove: "delete",
  drop: "delete",
  createIndex: "index",
  createIndexes: "index",
  dropIndex: "index",
  dropIndexes: "index",
  syncIndexes: "index",
  ensureIndexes: "index",
  createSearchIndex: "index",
};

const WRAPPERS = new Set([
  "ParenthesizedExpression",
  "AwaitExpression",
  "ChainExpression",
  "TSNonNullExpression",
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
]);

/** How far a name is followed through the file's bindings. */
const MAX_DEPTH = 8;

async function extract(input: ExtractInput): Promise<Extracted> {
  const packages = (await repoPackages(input)).filter(
    (pkg) => pkg.dependencies.has("mongodb") || pkg.dependencies.has("mongoose"),
  );
  const nested = packages.map((pkg) => pkg.dir);
  const covers: Coverage[] = [];
  const texts = new Map<string, string>();
  for (const pkg of packages) {
    if (pkg.dependencies.has("mongodb")) covers.push({ kind: "data", root: pkg.dir, store: DRIVER });
    if (pkg.dependencies.has("mongoose")) covers.push({ kind: "data", root: pkg.dir, store: MONGOOSE });
    for (const file of filesOf(input, pkg.dir, nested)) {
      if (!JS_FILE.test(file) || file.endsWith(".d.ts") || TEST_FILE.test(file)) continue;
      texts.set(file, await input.read(file));
    }
  }
  const files = new Map<string, File>();
  const fileOf = (file: string, text: string): File => {
    const known = files.get(file);
    if (known !== undefined) return known;
    const read = readBindings(parse(file, text));
    files.set(file, read);
    return read;
  };
  const models = new Map<string, string>();
  for (const [file, text] of texts) {
    if (!/\bmodel\s*[<(]/.test(text)) continue;
    for (const [model, collection] of definedModels(fileOf(file, text))) {
      if (!models.has(model)) models.set(model, collection);
    }
  }
  const known: Known = { models, factories: new Map() };
  for (const [file, text] of texts) {
    if (/\bmodel\s*[<(]|\bmodels\b/.test(text)) factories(fileOf(file, text), known);
  }
  const names = [...models.keys(), ...known.factories.keys()].filter((name) => /^[\w$]+$/.test(name));
  const mention = new RegExp(`\\b(?:collection|models?${names.map((name) => `|${name}`).join("")})`);
  const facts: Fact[] = [];
  for (const [file, text] of texts) if (mention.test(text)) facts.push(...accesses(fileOf(file, text), known));
  return { facts, covers };
}

type File = {
  parsed: Parsed;
  /** What each local name is assigned, wherever in the file: `const orders = db.collection("orders")`. */
  bindings: Map<string, Node[]>;
  /** Local names taken from another module or object by name: `const { User } = require(…)` binds `User`. */
  imported: Map<string, string>;
};

function readBindings(parsed: Parsed): File {
  const file: File = { parsed, bindings: new Map(), imported: new Map() };
  walk(parsed.result.program, (node) => {
    if (node.type === "VariableDeclarator") {
      const id = child(node, "id");
      const init = child(node, "init");
      const name = nameOf(id);
      if (name !== undefined && init !== undefined) {
        file.bindings.set(name, [...(file.bindings.get(name) ?? []), init]);
      } else if (id?.type === "ObjectPattern" && Array.isArray(id.properties)) {
        for (const property of id.properties) {
          if (!isNode(property) || property.type !== "Property") continue;
          const value = child(property, "value");
          const local = nameOf(value?.type === "AssignmentPattern" ? child(value, "left") : value);
          const key = nameOf(child(property, "key")) ?? stringOf(child(property, "key"));
          if (local !== undefined && key !== undefined) file.imported.set(local, key);
        }
      }
    } else if (node.type === "AssignmentExpression" && node.operator === "=") {
      const name = nameOf(child(node, "left"));
      const value = child(node, "right");
      if (name !== undefined && value !== undefined)
        file.bindings.set(name, [...(file.bindings.get(name) ?? []), value]);
    } else if (node.type === "ImportSpecifier") {
      const local = nameOf(child(node, "local"));
      const imported = child(node, "imported");
      const name = nameOf(imported) ?? stringOf(imported);
      if (local !== undefined && name !== undefined) file.imported.set(local, name);
    }
  });
  return file;
}

/** `model("Name", schema)` and `model("Name", schema, "collection")`, however `model` is reached: model to collection. */
function definedModels(file: File): Map<string, string> {
  const models = new Map<string, string>();
  walk(file.parsed.result.program, (node) => {
    if (node.type !== "CallExpression" || !Array.isArray(node.arguments) || node.arguments.length < 2) return;
    const callee = child(node, "callee");
    if (nameOf(callee) !== "model" && memberName(callee) !== "model") return;
    const [first, second, third] = node.arguments;
    const name = isNode(first) ? textOf(first, file) : undefined;
    if (name === undefined || models.has(name)) return;
    const named = (isNode(third) ? textOf(third, file) : undefined) ?? schemaCollection(second, file);
    models.set(name, named ?? collectionOfModel(name));
  });
  return models;
}

/** The `collection` option of a schema made in the file: `new Schema(fields, { collection: "x" })`. */
function schemaCollection(schema: unknown, file: File, depth = 0): string | undefined {
  if (!isNode(schema) || depth > MAX_DEPTH) return undefined;
  const node = unwrap(schema);
  const name = nameOf(node);
  if (name !== undefined) {
    for (const bound of file.bindings.get(name) ?? []) {
      const found = schemaCollection(bound, file, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (node.type !== "NewExpression" || !Array.isArray(node.arguments)) return undefined;
  const callee = child(node, "callee");
  if (nameOf(callee) !== "Schema" && memberName(callee) !== "Schema") return undefined;
  const options = node.arguments[1];
  if (!isNode(options) || options.type !== "ObjectExpression" || !Array.isArray(options.properties)) return undefined;
  for (const property of options.properties) {
    if (!isNode(property) || property.type !== "Property" || nameOf(child(property, "key")) !== "collection") continue;
    const value = child(property, "value");
    return value === undefined ? undefined : textOf(value, file);
  }
  return undefined;
}

type Target = { store: typeof DRIVER; collection: string };

/** The repository's models, by name, and the functions that return one: `createUserModel` returns `User`'s. */
type Known = { models: ReadonlyMap<string, string>; factories: Map<string, Target> };

/** Functions the file names whose return value is a model: `function createUserModel(m) { return m.model(…) }`. */
function factories(file: File, known: Known): void {
  walk(file.parsed.result.program, (node) => {
    const fn =
      node.type === "FunctionDeclaration"
        ? node
        : node.type === "VariableDeclarator"
          ? unwrap(child(node, "init"))
          : undefined;
    const name = nameOf(child(node, "id"));
    if (fn === undefined || name === undefined || known.factories.has(name)) return;
    if (
      fn.type !== "FunctionDeclaration" &&
      fn.type !== "FunctionExpression" &&
      fn.type !== "ArrowFunctionExpression"
    ) {
      return;
    }
    const body = child(fn, "body");
    const returned: Node[] = body?.type === "FunctionBody" || body?.type === "BlockStatement" ? [] : body ? [body] : [];
    walk(body, (inner) => {
      const argument = inner.type === "ReturnStatement" ? child(inner, "argument") : undefined;
      if (argument !== undefined) returned.push(argument);
    });
    for (const expression of returned) {
      const target = targetOf(expression, file, known, 0);
      if (target?.store !== MONGOOSE) continue;
      known.factories.set(name, target);
      return;
    }
  });
}

/** A data fact for each known method called on a collection or model, and for each `new Model(…)`. */
function accesses(file: File, known: Known): Fact[] {
  const facts: Fact[] = [];
  const { parsed } = file;
  walk(parsed.result.program, (node) => {
    let target: Target | undefined;
    let op: DataOp | undefined;
    if (node.type === "CallExpression") {
      const callee = unwrap(child(node, "callee"));
      const method = memberName(callee);
      op = method === undefined ? undefined : OPS[method];
      const object = callee === undefined ? undefined : child(callee, "object");
      if (op !== undefined && object !== undefined) target = targetOf(object, file, known, 0);
    } else if (node.type === "NewExpression") {
      const made = child(node, "callee");
      const found = made === undefined ? undefined : targetOf(made, file, known, 0);
      if (found?.store === MONGOOSE) [target, op] = [found, "write"];
    }
    if (target === undefined || op === undefined) return;
    const at = { file: parsed.file, line: parsed.line(node.start) };
    facts.push({ fact: "data", store: target.store, collection: target.collection, op, at });
  });
  return facts;
}

/** The collection an expression stands for, and through which library; undefined when it isn't one. */
function targetOf(expression: Node, file: File, known: Known, depth: number): Target | undefined {
  if (depth > MAX_DEPTH) return undefined;
  const node = unwrap(expression);
  const model = (name: string | undefined): Target | undefined => {
    const collection = name === undefined ? undefined : known.models.get(name);
    return collection === undefined ? undefined : { store: MONGOOSE, collection };
  };
  switch (node.type) {
    case "CallExpression": {
      const callee = unwrap(child(node, "callee"));
      const first = Array.isArray(node.arguments) ? node.arguments[0] : undefined;
      const text = isNode(first) ? textOf(first, file) : undefined;
      const method = memberName(callee) ?? nameOf(callee);
      if (method === "collection" && callee?.type === "MemberExpression" && text !== undefined) {
        return { store: DRIVER, collection: text };
      }
      if (method === "model") return model(text);
      return method === undefined ? undefined : known.factories.get(method);
    }
    case "MemberExpression": {
      const object = unwrap(child(node, "object"));
      const property = memberName(node);
      if (property !== undefined && (nameOf(object) === "models" || memberName(object) === "models")) {
        return model(property);
      }
      // A model's own driver collection: `User.collection.find(…)`.
      const owner =
        property === "collection" && object !== undefined ? targetOf(object, file, known, depth + 1) : undefined;
      return owner?.store === MONGOOSE ? owner : undefined;
    }
    case "LogicalExpression": {
      const left = child(node, "left");
      const right = child(node, "right");
      return (
        (left === undefined ? undefined : targetOf(left, file, known, depth + 1)) ??
        (right === undefined ? undefined : targetOf(right, file, known, depth + 1))
      );
    }
    case "Identifier": {
      const name = nameOf(node) ?? "";
      for (const bound of file.bindings.get(name) ?? []) {
        const found = targetOf(bound, file, known, depth + 1);
        if (found !== undefined) return found;
      }
      const written = file.imported.get(name) ?? name;
      return model(written) ?? model(written.replace(/Model$/, ""));
    }
    default:
      return undefined;
  }
}

/** A string an expression is: a literal, or a name the file assigns one (`const COLLECTION = "x"`). */
function textOf(expression: Node, file: File, depth = 0): string | undefined {
  const node = unwrap(expression);
  const literal = stringOf(node);
  if (literal !== undefined || depth > MAX_DEPTH) return literal;
  const bound = file.bindings.get(nameOf(node) ?? "") ?? [];
  return bound.length === 1 && bound[0] !== undefined ? textOf(bound[0], file, depth + 1) : undefined;
}

/** An expression without what doesn't change its value: parentheses, `await`, `!`, `as` and `satisfies`. */
function unwrap(node: Node): Node;
function unwrap(node: Node | undefined): Node | undefined;
function unwrap(node: Node | undefined): Node | undefined {
  let current = node;
  while (current !== undefined && WRAPPERS.has(current.type)) {
    current = child(current, current.type === "AwaitExpression" ? "argument" : "expression");
  }
  return current;
}
