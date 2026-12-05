import type { Shape } from "../../contract/shape.ts";
import { child, isNode, type Node, nameOf, stringOf } from "./parse.ts";
import { lookup, type Scope } from "./scope.ts";
import { zodShape } from "./zod-shape.ts";

const DEPTH = 8;

/**
 * The shape of a TypeScript type, read from its declaration: literal types, interfaces and type aliases of this file
 * or an imported one, arrays, unions with `null` and `undefined`, and `z.infer<typeof Schema>`. Undefined when the
 * type is a name this can't find (a library's own type), so a caller can tell a type it read from one it couldn't.
 */
export function typeShape(node: Node | undefined, scope: Scope, depth = 0): Shape | undefined {
  if (node === undefined || depth > DEPTH) return undefined;
  const inner = (next: Node | undefined) => typeShape(next, scope, depth + 1) ?? {};
  switch (node.type) {
    case "TSTypeAnnotation":
    case "TSParenthesizedType":
    case "TSTypeOperator":
      return typeShape(child(node, "typeAnnotation"), scope, depth);
    case "TSStringKeyword":
    case "TSTemplateLiteralType":
      return { type: "string" };
    case "TSNumberKeyword":
    case "TSBigIntKeyword":
      return { type: "number" };
    case "TSBooleanKeyword":
      return { type: "boolean" };
    case "TSNullKeyword":
    case "TSUndefinedKeyword":
    case "TSVoidKeyword":
      return { type: "null" };
    case "TSObjectKeyword":
      return { type: "object", additionalProperties: true };
    case "TSLiteralType": {
      const value = child(node, "literal");
      const text = value?.type === "Literal" ? value.value : undefined;
      if (typeof text === "string" || value?.type === "TemplateLiteral") return { type: "string" };
      if (typeof text === "number") return { type: "number" };
      if (typeof text === "boolean") return { type: "boolean" };
      return {};
    }
    case "TSArrayType":
      return { type: "array", items: inner(child(node, "elementType")) };
    case "TSTupleType":
      return { type: "array" };
    case "TSTypeLiteral":
      return members(Array.isArray(node.members) ? node.members : [], scope, depth);
    case "TSUnionType":
      return union(Array.isArray(node.types) ? node.types.filter(isNode) : [], scope, depth);
    case "TSIntersectionType": {
      const parts = (Array.isArray(node.types) ? node.types.filter(isNode) : []).map((part) =>
        typeShape(part, scope, depth + 1),
      );
      const objects = parts.filter(isObject);
      return objects.length === parts.length ? combine(objects) : {};
    }
    case "TSTypeReference":
      return reference(node, scope, depth);
    case "TSInterfaceDeclaration":
      return declared(node, scope, depth);
    case "TSTypeAliasDeclaration":
      return typeShape(child(node, "typeAnnotation"), scope, depth + 1);
    case "TSEnumDeclaration":
      return {};
    default:
      return {};
  }
}

function members(list: unknown[], scope: Scope, depth: number): Shape {
  const properties: Record<string, Shape> = {};
  const required: string[] = [];
  let open = false;
  for (const member of list) {
    if (!isNode(member)) continue;
    const key = child(member, "key");
    const name = nameOf(key) ?? stringOf(key);
    if (member.type !== "TSPropertySignature" || member.computed === true || name === undefined) {
      open = true;
      continue;
    }
    const shape = typeShape(child(member, "typeAnnotation"), scope, depth + 1) ?? {};
    properties[name] = shape;
    if (member.optional !== true && !isNullable(shape)) required.push(name);
  }
  return { type: "object", properties, required, ...(open ? { additionalProperties: true } : {}) };
}

function isObject(shape: Shape | undefined): shape is Shape {
  return shape?.type === "object";
}

function isNullable(shape: Shape): boolean {
  return Array.isArray(shape.type) && shape.type.includes("null");
}

/** A union is its one type with `null` or `undefined` left out (and the field then optional), or a type shared by all. */
function union(types: Node[], scope: Scope, depth: number): Shape {
  const shapes = types.map((type) => typeShape(type, scope, depth + 1) ?? {});
  const nulls = shapes.filter((shape) => shape.type === "null").length;
  const rest = shapes.filter((shape) => shape.type !== "null");
  const [first] = rest;
  if (first === undefined) return { type: "null" };
  const same = rest.every((shape) => JSON.stringify(shape) === JSON.stringify(first));
  const kinds = new Set(rest.map((shape) => (typeof shape.type === "string" ? shape.type : "")));
  const [kind = ""] = kinds;
  const one: Shape = same ? first : kinds.size === 1 && kind !== "" && kind !== "object" ? { type: kind } : {};
  if (nulls > 0 && typeof one.type === "string") return { ...one, type: [one.type, "null"] };
  return one;
}

function combine(parts: Shape[]): Shape {
  const shape: Shape = { type: "object", properties: {}, required: [] };
  for (const part of parts) {
    Object.assign(shape.properties ?? {}, part.properties);
    shape.required = [...new Set([...(shape.required ?? []), ...(part.required ?? [])])];
    if (part.additionalProperties === true) shape.additionalProperties = true;
  }
  return shape;
}

function reference(node: Node, scope: Scope, depth: number): Shape | undefined {
  const typeName = child(node, "typeName");
  const args = child(node, "typeArguments");
  const params = Array.isArray(args?.params) ? args.params.filter(isNode) : [];
  const [first] = params;
  // `z.infer<typeof Schema>`, `infer<…>`, `z.input<…>`, `z.output<…>`
  const last = typeName?.type === "TSQualifiedName" ? nameOf(child(typeName, "right")) : nameOf(typeName);
  if (last === "infer" || last === "input" || last === "output") {
    const query = first?.type === "TSTypeQuery" ? child(first, "exprName") : undefined;
    return query === undefined ? undefined : zodShape(query, scope, depth + 1);
  }
  if (typeName?.type !== "Identifier") return undefined;
  const name = nameOf(typeName) ?? "";
  const of = (next: Node | undefined) => typeShape(next, scope, depth + 1);
  switch (name) {
    case "Array":
    case "ReadonlyArray":
      return { type: "array", items: of(first) ?? {} };
    case "Record":
    case "Map":
      return { type: "object", additionalProperties: true };
    case "Date":
      return { type: "string" };
    case "Partial": {
      const shape = of(first);
      return shape === undefined ? undefined : { ...shape, required: [] };
    }
    case "Readonly":
    case "Required":
    case "NonNullable":
    case "Promise":
    case "Awaited":
      return of(first);
    case "Pick":
    case "Omit":
      return { type: "object", additionalProperties: true };
  }
  const found = lookup(scope, name);
  if (found === undefined) return undefined;
  return typeShape(found.node, found.scope, depth + 1);
}

function declared(node: Node, scope: Scope, depth: number): Shape {
  const body = child(node, "body");
  const own = members(Array.isArray(body?.body) ? body.body : [], scope, depth);
  const parents = (Array.isArray(node.extends) ? node.extends.filter(isNode) : []).map((parent) => {
    const name = nameOf(child(parent, "expression"));
    const found = name === undefined ? undefined : lookup(scope, name);
    return found === undefined ? undefined : typeShape(found.node, found.scope, depth + 1);
  });
  const shapes = [...parents, own];
  const objects = shapes.filter(isObject);
  if (objects.length !== shapes.length) return { ...own, additionalProperties: true };
  return combine(objects);
}
