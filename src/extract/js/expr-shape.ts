import type { Shape } from "../../contract/shape.ts";
import { child, type Node, nameOf, nodes, stringOf, unwrapped, walk } from "./parse.ts";
import { lookup, type Scope } from "./scope.ts";
import { typeShape } from "./type-shape.ts";
import { zodShape } from "./zod-shape.ts";

/** The `const` declarations of a function body, by name, for a value the code names before it sends it. */
export type Locals = ReadonlyMap<string, Node>;

const DEPTH = 6;

/** The declarations of `const` names inside a function, at any depth; the first of a name counts. */
export function localsOf(body: Node | undefined): Locals {
  const found = new Map<string, Node>();
  if (body === undefined) return found;
  walk(body, (node) => {
    if (node.type !== "VariableDeclarator") return;
    const name = nameOf(child(node, "id"));
    if (name !== undefined && !found.has(name)) found.set(name, node);
  });
  return found;
}

/** What a JSON.stringify of a value holds: the value; any other expression is itself. */
export function unstringified(node: Node | undefined): Node | undefined {
  if (node?.type !== "CallExpression") return node;
  const callee = child(node, "callee");
  const isStringify =
    callee?.type === "MemberExpression" &&
    nameOf(child(callee, "object")) === "JSON" &&
    nameOf(child(callee, "property")) === "stringify";
  return isStringify ? nodes(node.arguments)[0] : node;
}

/**
 * The shape of the value an expression has, when the code says: an object or array literal, a value of a name declared
 * with a type or a literal, a Zod parse's result, or a value cast to a type. Fields whose values aren't plain are
 * there, of no type. Undefined when the expression as a whole is something this doesn't read (a call, a parameter).
 */
export function exprShape(node: Node | undefined, scope: Scope, locals: Locals, depth = 0): Shape | undefined {
  if (node === undefined || depth > DEPTH) return undefined;
  const inner = (next: Node | undefined) => exprShape(next, scope, locals, depth + 1);
  switch (node.type) {
    case "ParenthesizedExpression":
    case "TSNonNullExpression":
    case "TSSatisfiesExpression":
      return inner(child(node, "expression"));
    case "AwaitExpression":
      return inner(child(node, "argument"));
    case "TSAsExpression":
    case "TSTypeAssertion":
      return typeShape(child(node, "typeAnnotation"), scope);
    case "Literal":
      return literal(node);
    case "TemplateLiteral":
      return { type: "string" };
    case "ObjectExpression":
      return objectShape(node, scope, locals, depth);
    case "ArrayExpression": {
      const items = nodes(node.elements).map(inner);
      const first = items[0];
      const same = first !== undefined && items.every((item) => JSON.stringify(item) === JSON.stringify(first));
      return { type: "array", items: same ? first : {} };
    }
    case "UnaryExpression":
      return node.operator === "!" ? { type: "boolean" } : node.operator === "-" ? { type: "number" } : {};
    case "Identifier": {
      const name = nameOf(node) ?? "";
      const declarator = locals.get(name) ?? lookup(scope, name)?.node;
      if (declarator?.type !== "VariableDeclarator") return undefined;
      const annotation = child(child(declarator, "id") ?? declarator, "typeAnnotation");
      if (annotation !== undefined) return typeShape(annotation, scope);
      return inner(child(declarator, "init"));
    }
    case "CallExpression":
      return parsedBy(node, scope);
    default:
      return undefined;
  }
}

/** `Schema.parse(x)`, `.parseAsync(x)`: a value that is what the schema accepts. */
function parsedBy(node: Node, scope: Scope): Shape | undefined {
  const callee = child(node, "callee");
  const method = callee?.type === "MemberExpression" ? nameOf(child(callee, "property")) : undefined;
  if (callee === undefined || (method !== "parse" && method !== "parseAsync")) return undefined;
  return zodShape(child(callee, "object"), scope);
}

function literal(node: Node): Shape {
  const value = node.value;
  if (typeof value === "string") return { type: "string" };
  if (typeof value === "number") return { type: "number" };
  if (typeof value === "boolean") return { type: "boolean" };
  return {};
}

function objectShape(node: Node, scope: Scope, locals: Locals, depth: number): Shape {
  const properties: Record<string, Shape> = {};
  let open = false;
  for (const prop of nodes(node.properties)) {
    const key = child(prop, "key");
    const name = nameOf(key) ?? stringOf(key);
    if (prop.type !== "Property" || prop.computed === true || name === undefined) {
      open = true;
      continue;
    }
    // A name for a value, as in `{ id }`, is the value of the name.
    properties[name] = exprShape(child(prop, "value"), scope, locals, depth + 1) ?? {};
  }
  return {
    type: "object",
    properties,
    required: Object.keys(properties),
    ...(open ? { additionalProperties: true } : {}),
  };
}

/** Whether a node is a function written in place. */
export function isFunction(node: Node | undefined): boolean {
  return (
    node !== undefined &&
    (node.type === "ArrowFunctionExpression" ||
      node.type === "FunctionExpression" ||
      node.type === "FunctionDeclaration")
  );
}

/** The JSON value of a literal written in the code: nothing in it computed. Undefined when any part is. */
export function staticJson(node: Node | undefined): unknown {
  if (node === undefined) return undefined;
  if (node.type === "Literal") return node.value;
  if (node.type === "ArrayExpression") {
    const items = nodes(node.elements).map(staticJson);
    return items.some((item) => item === undefined) ? undefined : items;
  }
  if (node.type !== "ObjectExpression") return undefined;
  const object: Record<string, unknown> = {};
  for (const prop of nodes(node.properties)) {
    const key = child(prop, "key");
    const name = nameOf(key) ?? stringOf(key);
    const value = staticJson(child(prop, "value"));
    if (prop.type !== "Property" || prop.computed === true || name === undefined || value === undefined)
      return undefined;
    object[name] = value;
  }
  return object;
}

/** The value a fetch call's options send as JSON: the argument of `JSON.stringify` given as `body`. */
export function staticJsonBody(options: Node | undefined): Node | undefined {
  if (options?.type !== "ObjectExpression") return undefined;
  for (const prop of nodes(options.properties)) {
    if (prop.type !== "Property" || prop.computed === true || nameOf(child(prop, "key")) !== "body") continue;
    const value = unwrapped(child(prop, "value"));
    const stringified = unstringified(value);
    return stringified === value ? undefined : stringified;
  }
  return undefined;
}
