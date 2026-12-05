import type { Shape } from "../../contract/shape.ts";
import { child, isNode, type Node, nameOf, nodes, stringOf } from "./parse.ts";
import type { Scope } from "./scope.ts";
import { typeShape } from "./type-shape.ts";
import { zodShape } from "./zod-shape.ts";

/** What code does with a JSON body it holds: the shape it is checked against, or the fields it reads. */
export type BodyReads = {
  /** The body's shape: a type or a schema it is checked against, else the fields the code reads. */
  shape?: Shape;
  /** The body is used, and its type or schema is one this couldn't read. */
  unread: boolean;
};

const PASS = new Set(["AwaitExpression", "ParenthesizedExpression", "TSNonNullExpression", "ChainExpression"]);
const PARSE = new Set(["parse", "safeParse", "parseAsync", "safeParseAsync"]);
/** Methods that call a function with each item. */
const EACH = new Set(["map", "forEach", "filter", "find", "findIndex", "some", "every", "flatMap", "findLast"]);
/** Methods that give the same items back. */
const SAME = new Set(["filter", "slice", "sort", "reverse", "toSorted", "toReversed"]);
/** Members of an array or object that aren't fields of the body. */
const NOT_FIELDS = new Set([
  ...EACH,
  ...SAME,
  "length",
  "reduce",
  "includes",
  "join",
  "at",
  "concat",
  "entries",
  "keys",
  "values",
  "toString",
  "hasOwnProperty",
]);

type Tree = { props: Map<string, Tree>; item?: Tree; open: boolean };

/**
 * What the code in `root` does with a body, found where `isBody` says an expression is it: a cast to a type, a
 * Zod schema's `parse`, a declaration with a type, or else the fields it reads (`body.name`, `const { a, b } = body`,
 * `body.items.map((i) => i.id)`). A body passed on whole is open: it may hold more than the code reads.
 */
export function bodyReads(root: Node, isBody: (node: Node) => boolean, scope: Scope): BodyReads {
  const names = new Map<string, string>();
  const tree: Tree = { props: new Map(), open: false };
  const typed = new Map<string, Shape>();
  /** Identifiers that name a part of the body where they are declared, not uses of it. */
  const bound = new Set<Node>();
  let seen = false;
  let unread = false;

  const join = (path: string, key: string) => (path === "" || key === "[]" ? `${path}${key}` : `${path}.${key}`);

  const pathOf = (node: Node | undefined): string | undefined => {
    if (node === undefined) return undefined;
    if (isBody(node)) return "";
    if (PASS.has(node.type)) return pathOf(child(node, "expression") ?? child(node, "argument"));
    if (node.type === "Identifier") return names.get(nameOf(node) ?? "");
    if (node.type === "MemberExpression") {
      const base = pathOf(child(node, "object"));
      if (base === undefined) return undefined;
      const property = child(node, "property");
      if (node.computed !== true) {
        const name = nameOf(property);
        return name === undefined || NOT_FIELDS.has(name) ? undefined : join(base, name);
      }
      const key = stringOf(property);
      return key === undefined ? join(base, "[]") : join(base, key);
    }
    if (node.type === "CallExpression") {
      const callee = child(node, "callee");
      const method = callee?.type === "MemberExpression" ? nameOf(child(callee, "property")) : undefined;
      const base = callee === undefined ? undefined : pathOf(child(callee, "object"));
      if (base === undefined || method === undefined) return undefined;
      if (SAME.has(method)) return base;
      if (method === "find" || method === "findLast" || method === "at") return join(base, "[]");
    }
    return undefined;
  };

  const record = (path: string) => {
    seen = true;
    let at = tree;
    for (const key of segments(path)) {
      if (key === "[]") {
        at.item ??= { props: new Map(), open: false };
        at = at.item;
      } else {
        const next = at.props.get(key) ?? { props: new Map(), open: false };
        at.props.set(key, next);
        at = next;
      }
    }
  };
  const open = (path: string) => {
    seen = true;
    let at = tree;
    for (const key of segments(path)) {
      if (key === "[]") at.item ??= { props: new Map(), open: false };
      const next = key === "[]" ? at.item : at.props.get(key);
      if (next === undefined) return;
      at = next;
    }
    at.open = true;
  };

  /** Binds a pattern's names to paths of the body, and records the fields it reads. */
  const destructure = (pattern: Node | undefined, path: string) => {
    if (pattern?.type === "Identifier") {
      names.set(nameOf(pattern) ?? "", path);
      bound.add(pattern);
      return;
    }
    if (pattern?.type === "AssignmentPattern") return destructure(child(pattern, "left"), path);
    if (pattern?.type !== "ObjectPattern") {
      if (pattern !== undefined) open(path);
      return;
    }
    for (const prop of nodes(pattern.properties)) {
      if (prop.type === "RestElement") {
        open(path);
        continue;
      }
      const key = child(prop, "key");
      const name = prop.computed === true ? undefined : (nameOf(key) ?? stringOf(key));
      if (name === undefined) {
        open(path);
        continue;
      }
      const inner = join(path, name);
      record(inner);
      destructure(child(prop, "value"), inner);
    }
  };

  const typedAs = (path: string, shape: Shape | undefined) => {
    seen = true;
    if (shape === undefined) unread = true;
    else typed.set(path, shape);
  };

  const visit = (node: Node, ancestors: readonly Node[]) => {
    const path = pathOf(node);
    if (path !== undefined && !PASS.has(node.type) && !bound.has(node) && !isName(node, ancestors.at(-1))) {
      consume(node, path, ancestors);
    }
    if (node.type === "VariableDeclarator") {
      const at = pathOf(child(node, "init"));
      const id = child(node, "id");
      if (at !== undefined) {
        const annotation = child(id ?? node, "typeAnnotation");
        if (annotation !== undefined) typedAs(at, typeShape(annotation, scope));
        destructure(id, at);
      }
    } else if (node.type === "ForOfStatement") {
      const at = pathOf(child(node, "right"));
      const left = child(node, "left");
      const declarator = left?.type === "VariableDeclaration" ? nodes(left.declarations)[0] : undefined;
      if (at !== undefined && declarator !== undefined) destructure(child(declarator, "id"), `${at}[]`);
    } else if (node.type === "CallExpression") {
      const callee = child(node, "callee");
      const member = callee?.type === "MemberExpression" ? callee : undefined;
      const method = member === undefined ? undefined : nameOf(child(member, "property"));
      const base = member === undefined ? undefined : pathOf(child(member, "object"));
      const [first] = nodes(node.arguments);
      const parsed = method !== undefined && PARSE.has(method) ? pathOf(first) : undefined;
      if (member !== undefined && parsed !== undefined) typedAs(parsed, zodShape(child(member, "object"), scope));
      if (method !== undefined && base !== undefined && EACH.has(method) && first?.type.includes("Function")) {
        destructure(nodes(first.params)[0], `${base}[]`);
      }
    } else if (node.type === "TSAsExpression" || node.type === "TSTypeAssertion") {
      const at = pathOf(child(node, "expression"));
      if (at !== undefined) typedAs(at, typeShape(child(node, "typeAnnotation"), scope));
    }
  };

  // A field read is recorded where it is; a body or a part of it used whole, as an argument, a return value or a
  // spread, is open.
  const consume = (node: Node, path: string, ancestors: readonly Node[]) => {
    seen = true;
    if (node.type === "MemberExpression") record(path);
    let top = node;
    let index = ancestors.length - 1;
    while (index >= 0 && PASS.has(ancestors[index]?.type ?? "")) {
      top = ancestors[index] ?? top;
      index--;
    }
    const holder = ancestors[index];
    if (holder === undefined || !quiet(holder, top)) open(path);
  };

  const quiet = (holder: Node, top: Node): boolean => {
    if (holder.type === "MemberExpression") return child(holder, "object") === top;
    if (holder.type === "VariableDeclarator") return child(holder, "init") === top;
    if (holder.type === "ForOfStatement") return child(holder, "right") === top;
    if (holder.type === "TSAsExpression" || holder.type === "TSTypeAssertion") return true;
    if (holder.type !== "CallExpression") return false;
    return nodes(holder.arguments)[0] === top && isParse(holder);
  };

  const isParse = (call: Node): boolean => {
    const callee = child(call, "callee");
    return callee?.type === "MemberExpression" && PARSE.has(nameOf(child(callee, "property")) ?? "");
  };

  walkTree(root, visit);

  const rootTyped = typed.get("");
  if (rootTyped !== undefined) return { shape: rootTyped, unread };
  if (unread && typed.size === 0) return { unread };
  const shape = toShape(tree, "", typed);
  const hasFields = tree.props.size > 0 || tree.item !== undefined;
  return !seen || (!hasFields && !tree.open) ? { unread } : { shape, unread };
}

/** Whether an identifier is the name of a member or of a property, not a use of a value of that name. */
function isName(node: Node, parent: Node | undefined): boolean {
  if (node.type !== "Identifier" || parent === undefined || parent.computed === true) return false;
  if (parent.type === "MemberExpression") return child(parent, "property") === node;
  return parent.type === "Property" && child(parent, "key") === node;
}

function segments(path: string): string[] {
  return path.match(/[^.[\]]+|\[\]/g) ?? [];
}

function toShape(tree: Tree, path: string, typed: ReadonlyMap<string, Shape>): Shape {
  const over = typed.get(path);
  if (over !== undefined) return over;
  if (tree.item !== undefined) return { type: "array", items: toShape(tree.item, `${path}[]`, typed) };
  if (tree.props.size === 0) return tree.open || path !== "" ? {} : { type: "object", additionalProperties: true };
  const properties: Record<string, Shape> = {};
  for (const [key, inner] of tree.props) {
    properties[key] = toShape(inner, path === "" ? key : `${path}.${key}`, typed);
  }
  return { type: "object", properties, required: [], ...(tree.open ? { additionalProperties: true } : {}) };
}

/** Visits every node under `root`, parents first, with the nodes above it. */
function walkTree(root: Node, visit: (node: Node, ancestors: readonly Node[]) => void): void {
  const ancestors: Node[] = [];
  const go = (node: Node) => {
    visit(node, ancestors);
    ancestors.push(node);
    for (const key in node) {
      if (key === "parent") continue;
      const value = node[key];
      if (Array.isArray(value)) {
        for (const item of value) if (isNode(item)) go(item);
      } else if (isNode(value)) {
        go(value);
      }
    }
    ancestors.pop();
  };
  go(root);
}
