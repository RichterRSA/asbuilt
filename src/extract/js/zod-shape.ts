import type { Shape } from "../../contract/shape.ts";
import { child, isNode, memberName, type Node, nameOf, stringOf } from "./parse.ts";
import { lookup, type Scope } from "./scope.ts";

/** A Zod schema, read as a shape, and whether an object holding it may leave it out. */
type Read = { shape: Shape; optional: boolean };

const DEPTH = 8;

/** The names a schema is built from: `z`, or `zod` imported whole. */
const ROOTS = new Set(["z", "zod"]);

/** Constructors whose value is plainly one JSON type. */
const SCALARS: Record<string, string> = {
  string: "string",
  number: "number",
  boolean: "boolean",
  date: "string",
  email: "string",
  uuid: "string",
  url: "string",
  cuid: "string",
  cuid2: "string",
  ulid: "string",
  nanoid: "string",
  ipv4: "string",
  ipv6: "string",
  int: "integer",
  null: "null",
};

/** Modifiers that leave the schema's shape as it was. */
const SAME = new Set([
  "min",
  "max",
  "length",
  "email",
  "url",
  "uuid",
  "regex",
  "trim",
  "toLowerCase",
  "toUpperCase",
  "describe",
  "refine",
  "superRefine",
  "transform",
  "pipe",
  "brand",
  "readonly",
  "datetime",
  "date",
  "time",
  "nonempty",
  "positive",
  "negative",
  "nonnegative",
  "nonpositive",
  "finite",
  "safe",
  "multipleOf",
  "gt",
  "gte",
  "lt",
  "lte",
  "startsWith",
  "endsWith",
  "includes",
  "strict",
  "strip",
  "meta",
]);

/**
 * The shape a Zod schema accepts, read from the code that builds it: `z.object({ … })` and its modifiers, a name for
 * one in this file or one it imports. Undefined when the expression isn't a schema this reads.
 */
export function zodShape(node: Node | undefined, scope: Scope, depth = 0): Shape | undefined {
  return read(node, scope, depth)?.shape;
}

function read(node: Node | undefined, scope: Scope, depth: number): Read | undefined {
  if (node === undefined || depth > DEPTH) return undefined;
  switch (node.type) {
    case "ParenthesizedExpression":
    case "TSNonNullExpression":
    case "TSAsExpression":
    case "TSSatisfiesExpression":
      return read(child(node, "expression"), scope, depth);
    case "AwaitExpression":
      return read(child(node, "argument"), scope, depth);
    case "Identifier": {
      const found = lookup(scope, nameOf(node) ?? "");
      if (found?.node.type !== "VariableDeclarator") return undefined;
      return read(child(found.node, "init"), found.scope, depth + 1);
    }
    case "MemberExpression": {
      // `schemas.create`, where `schemas` is an object of schemas.
      const owner = child(node, "object");
      const found = owner?.type === "Identifier" ? lookup(scope, nameOf(owner) ?? "") : undefined;
      const init = found === undefined ? undefined : child(found.node, "init");
      const name = memberName(node);
      if (found === undefined || init?.type !== "ObjectExpression" || name === undefined) return undefined;
      return read(property(init, name), found.scope, depth + 1);
    }
    case "CallExpression":
      return call(node, scope, depth);
    default:
      return undefined;
  }
}

function call(node: Node, scope: Scope, depth: number): Read | undefined {
  const callee = child(node, "callee");
  const method = memberName(callee);
  const receiver = callee === undefined ? undefined : child(callee, "object");
  const args = Array.isArray(node.arguments) ? node.arguments.filter(isNode) : [];
  if (method === undefined || receiver === undefined) return undefined;
  if (receiver.type === "Identifier" && ROOTS.has(nameOf(receiver) ?? "")) return construct(method, args, scope, depth);
  // `z.coerce.number()` and `z.iso.datetime()`: a namespace of constructors.
  if (receiver.type === "MemberExpression" && ROOTS.has(nameOf(child(receiver, "object")) ?? "")) {
    const space = memberName(receiver);
    if (space === "coerce") return { shape: {}, optional: false };
    if (space === "iso") return { shape: { type: "string" }, optional: false };
    return undefined;
  }
  const base = read(receiver, scope, depth + 1);
  if (base === undefined) return undefined;
  return modify(base, method, args, scope, depth);
}

function construct(method: string, args: Node[], scope: Scope, depth: number): Read | undefined {
  const done = (shape: Shape): Read => ({ shape, optional: false });
  const scalar = SCALARS[method];
  if (scalar !== undefined) return done({ type: scalar });
  const [first] = args;
  switch (method) {
    case "object":
    case "strictObject":
    case "looseObject":
      return done(objectOf(first, scope, depth, method === "looseObject"));
    case "array":
      return done({ type: "array", items: read(first, scope, depth + 1)?.shape ?? {} });
    case "tuple":
      return done({ type: "array" });
    case "enum":
      return done({ type: "string" });
    case "literal":
      return done(literal(first));
    case "union":
      return done(unionOf(first, scope, depth));
    case "record":
    case "map":
      return done({ type: "object", additionalProperties: true });
    case "optional":
    case "nullish":
      return { shape: read(first, scope, depth + 1)?.shape ?? {}, optional: true };
    case "nullable": {
      const inner = read(first, scope, depth + 1)?.shape ?? {};
      return done(nullable(inner));
    }
    case "undefined":
    case "void":
      return { shape: {}, optional: true };
    default:
      // any, unknown, nativeEnum, lazy, custom, instanceof, discriminatedUnion, intersection, bigint, …
      return done({});
  }
}

function modify(base: Read, method: string, args: Node[], scope: Scope, depth: number): Read | undefined {
  const [first] = args;
  switch (method) {
    case "optional":
    case "nullish":
    case "default":
    case "catch":
    case "prefault":
      return { shape: method === "nullish" ? nullable(base.shape) : base.shape, optional: true };
    case "nullable":
      return { shape: nullable(base.shape), optional: base.optional };
    case "int":
      return { shape: base.shape.type === "number" ? { type: "integer" } : base.shape, optional: base.optional };
    case "array":
      return { shape: { type: "array", items: base.shape }, optional: false };
    case "extend":
    case "merge": {
      const more = method === "extend" ? objectOf(first, scope, depth, false) : zodShape(first, scope, depth + 1);
      return { shape: join(base.shape, more), optional: base.optional };
    }
    case "partial":
      return { shape: { ...base.shape, required: [] }, optional: base.optional };
    case "passthrough":
    case "catchall":
    case "loose":
      return { shape: { ...base.shape, additionalProperties: true }, optional: base.optional };
    case "pick":
    case "omit":
    case "keyof":
    case "shape":
    case "element":
      return { shape: {}, optional: base.optional };
    default:
      return SAME.has(method) ? base : undefined;
  }
}

function objectOf(node: Node | undefined, scope: Scope, depth: number, open: boolean): Shape {
  const properties: Record<string, Shape> = {};
  const required: string[] = [];
  let spread = false;
  for (const prop of node?.type === "ObjectExpression" && Array.isArray(node.properties) ? node.properties : []) {
    if (!isNode(prop)) continue;
    const key = child(prop, "key");
    const name = nameOf(key) ?? stringOf(key);
    if (prop.type !== "Property" || prop.computed === true || name === undefined) {
      spread = true;
      continue;
    }
    const value = read(child(prop, "value"), scope, depth + 1) ?? { shape: {}, optional: false };
    properties[name] = value.shape;
    if (!value.optional) required.push(name);
  }
  return { type: "object", properties, required, ...(open || spread ? { additionalProperties: true } : {}) };
}

function join(a: Shape, b: Shape | undefined): Shape {
  if (b === undefined) return { ...a, additionalProperties: true };
  return {
    type: "object",
    properties: { ...a.properties, ...b.properties },
    required: [...new Set([...(a.required ?? []), ...(b.required ?? [])])],
    ...(a.additionalProperties === true || b.additionalProperties === true ? { additionalProperties: true } : {}),
  };
}

function literal(node: Node | undefined): Shape {
  const value = node?.type === "Literal" ? node.value : undefined;
  if (typeof value === "string") return { type: "string" };
  if (typeof value === "number") return { type: "number" };
  if (typeof value === "boolean") return { type: "boolean" };
  return {};
}

function unionOf(node: Node | undefined, scope: Scope, depth: number): Shape {
  const options = node?.type === "ArrayExpression" && Array.isArray(node.elements) ? node.elements : [];
  const shapes = options.filter(isNode).map((option) => read(option, scope, depth + 1)?.shape);
  const types = new Set(shapes.map((shape) => (typeof shape?.type === "string" ? shape.type : undefined)));
  const [only] = [...types];
  return types.size === 1 && only !== undefined ? { type: only } : {};
}

function nullable(shape: Shape): Shape {
  return typeof shape.type === "string" ? { ...shape, type: [shape.type, "null"] } : shape;
}

function property(object: Node, key: string): Node | undefined {
  if (!Array.isArray(object.properties)) return undefined;
  for (const prop of object.properties) {
    if (!isNode(prop) || prop.type !== "Property" || prop.computed === true) continue;
    const name = child(prop, "key");
    if (nameOf(name) === key || stringOf(name) === key) return child(prop, "value");
  }
  return undefined;
}
