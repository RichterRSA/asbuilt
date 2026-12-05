import type { Shape } from "../../contract/shape.ts";
import { argumentsOf, dotted, fieldOf, type Node, type Parsed, stringOf } from "./parse.ts";

/**
 * The shapes of JSON bodies in Python code: a dict literal sent or answered, a class (pydantic, dataclass,
 * TypedDict) a body is validated with, and the keys the code reads from a body it holds.
 */

/** The classes of a file by name, for the types a body is declared or validated as. */
export type Classes = ReadonlyMap<string, Node>;

export function classesOf(root: Node): Classes {
  const found = new Map<string, Node>();
  for (const node of root.findAll({ rule: { kind: "class_definition" } })) {
    const name = fieldOf(node, "name")?.text();
    if (name !== undefined && !found.has(name)) found.set(name, node);
  }
  return found;
}

const DEPTH = 6;

/** The shape of a Python expression: a literal, a name assigned once in the function, or a class's instance as a dict. */
export function valueShape(
  parsed: Parsed,
  node: Node | undefined,
  locals: ReadonlyMap<string, Node | null>,
  depth = 0,
): Shape | undefined {
  if (node === undefined || depth > DEPTH) return undefined;
  const next = (inner: Node | undefined) => valueShape(parsed, inner, locals, depth + 1);
  switch (node.kind()) {
    case "parenthesized_expression":
    case "await":
      return next(node.children().find((child) => child.isNamed()));
    case "integer":
      return { type: "integer" };
    case "float":
      return { type: "number" };
    case "true":
    case "false":
      return { type: "boolean" };
    case "string":
    case "concatenated_string":
      return { type: "string" };
    case "none":
      return {};
    case "unary_operator":
      return { type: "number" };
    case "list":
    case "tuple": {
      const items = node
        .children()
        .filter((child) => child.isNamed() && child.kind() !== "comment")
        .map(next);
      const first = items[0];
      const same = first !== undefined && items.every((item) => JSON.stringify(item) === JSON.stringify(first));
      return { type: "array", items: same ? first : {} };
    }
    case "list_comprehension":
    case "generator_expression":
      return { type: "array" };
    case "dictionary":
      return dictionary(parsed, node, locals, depth);
    case "identifier": {
      const value = locals.get(node.text());
      return value === null || value === undefined ? undefined : next(value);
    }
    default:
      return undefined;
  }
}

function dictionary(parsed: Parsed, node: Node, locals: ReadonlyMap<string, Node | null>, depth: number): Shape {
  const properties: Record<string, Shape> = {};
  let open = false;
  for (const pair of node.children().filter((child) => child.isNamed() && child.kind() !== "comment")) {
    const key = pair.kind() === "pair" ? stringOf(fieldOf(pair, "key")) : undefined;
    if (key === undefined) {
      open = true;
      continue;
    }
    properties[key] = valueShape(parsed, fieldOf(pair, "value"), locals, depth + 1) ?? {};
  }
  return {
    type: "object",
    properties,
    required: Object.keys(properties),
    ...(open ? { additionalProperties: true } : {}),
  };
}

const SCALARS: Record<string, string> = {
  str: "string",
  int: "integer",
  float: "number",
  bool: "boolean",
  bytes: "string",
  datetime: "string",
  date: "string",
  time: "string",
  UUID: "string",
  EmailStr: "string",
  HttpUrl: "string",
  AnyUrl: "string",
  Path: "string",
};

/** The shape of a Python type written in an annotation. Unknown names are of no type. */
export function typeShape(annotation: Node | undefined, classes: Classes, depth = 0): Shape {
  if (annotation === undefined || depth > DEPTH) return {};
  const kind = annotation.kind();
  if (kind === "type")
    return typeShape(
      annotation.children().find((child) => child.isNamed()),
      classes,
      depth,
    );
  const text = annotation.text();
  if (kind === "identifier" || kind === "attribute") {
    const name = text.split(".").pop() ?? text;
    const scalar = SCALARS[name];
    if (scalar !== undefined) return { type: scalar };
    if (name === "dict" || name === "Dict" || name === "Mapping") return { type: "object", additionalProperties: true };
    if (name === "list" || name === "List" || name === "Sequence" || name === "set") return { type: "array" };
    const found = classes.get(name);
    return found === undefined ? {} : classShape(found, classes, depth + 1);
  }
  if (kind === "none") return { type: "null" };
  if (kind === "binary_operator") {
    // `X | None`
    const sides = [fieldOf(annotation, "left"), fieldOf(annotation, "right")];
    const kept = sides.filter((side) => side?.kind() !== "none" && side?.text() !== "None");
    const first = kept[0];
    return kept.length === 1 && first !== undefined ? nullable(typeShape(first, classes, depth + 1)) : {};
  }
  if (kind === "subscript" || kind === "generic_type") {
    const head = (fieldOf(annotation, "value") ?? annotation.children()[0])?.text().split(".").pop() ?? "";
    const headId = annotation.children()[0]?.id();
    const args = annotation
      .children()
      .filter((child) => child.isNamed() && child.id() !== headId && child.kind() !== "comment");
    const inner = args.flatMap((child) =>
      child.kind() === "type_parameter" ? child.children().filter((c) => c.isNamed()) : [child],
    );
    const first = inner[0];
    if (["list", "List", "Sequence", "set", "Set", "tuple", "Tuple"].includes(head)) {
      return { type: "array", items: first === undefined ? {} : typeShape(first, classes, depth + 1) };
    }
    if (head === "Optional") return first === undefined ? {} : nullable(typeShape(first, classes, depth + 1));
    if (head === "Union") {
      const kept = inner.filter((child) => child.text() !== "None");
      const only = kept[0];
      return kept.length === 1 && only !== undefined ? nullable(typeShape(only, classes, depth + 1)) : {};
    }
    if (["dict", "Dict", "Mapping"].includes(head)) return { type: "object", additionalProperties: true };
    if (head === "Annotated") return first === undefined ? {} : typeShape(first, classes, depth + 1);
  }
  return {};
}

function nullable(shape: Shape): Shape {
  return typeof shape.type === "string" ? { ...shape, type: [shape.type, "null"] } : shape;
}

/** The shape of a class with annotated fields, with those of its bases the file defines. */
export function classShape(node: Node, classes: Classes, depth = 0): Shape {
  const properties: Record<string, Shape> = {};
  const required: string[] = [];
  let open = false;
  const bases =
    fieldOf(node, "superclasses")
      ?.children()
      .filter((child) => child.isNamed()) ?? [];
  for (const base of bases) {
    const parent = classes.get(base.text());
    if (parent === undefined || parent === node || depth > DEPTH) continue;
    const inherited = classShape(parent, classes, depth + 1);
    Object.assign(properties, inherited.properties);
    required.push(...(inherited.required ?? []));
  }
  const body = fieldOf(node, "body");
  for (const statement of body?.children().filter((child) => child.isNamed()) ?? []) {
    const assignment = statement.kind() === "expression_statement" ? statement.children()[0] : undefined;
    const name = assignment?.kind() === "assignment" ? fieldOf(assignment, "left") : undefined;
    const annotation = assignment === undefined ? undefined : fieldOf(assignment, "type");
    if (assignment === undefined || name?.kind() !== "identifier" || annotation === undefined) continue;
    const shape = typeShape(annotation, classes, depth + 1);
    properties[name.text()] = shape;
    const value = fieldOf(assignment, "right");
    const optional = Array.isArray(shape.type) && shape.type.includes("null");
    if (value === undefined ? !optional : isRequiredField(value)) required.push(name.text());
  }
  if (bases.some((base) => !classes.has(base.text()) && !["BaseModel", "TypedDict", "object"].includes(base.text())))
    open = true;
  return {
    type: "object",
    properties,
    required: [...new Set(required)],
    ...(open ? { additionalProperties: true } : {}),
  };
}

/** A field with a value is required only as `Field(...)`. */
function isRequiredField(value: Node): boolean {
  if (value.kind() !== "call" || fieldOf(value, "function")?.text() !== "Field") return false;
  const args = argumentsOf(value);
  return args.positional[0]?.kind() === "ellipsis" && !args.keyword.has("default");
}

/** What code does with a body it holds: its shape if it is checked against a class, else the keys it reads. */
export type BodyReads = { shape?: Shape; unread: boolean };

type Tree = { props: Map<string, Tree>; item?: Tree; open: boolean };

const VALIDATORS = new Set(["model_validate", "parse_obj", "model_validate_json", "from_dict"]);

/**
 * What the code in `root` does with a body, found where `isBody` says a node is it: a class it is validated with
 * (`Order(**body)`, `Order.model_validate(body)`, `body: Order = …`), or else the keys it reads (`body["sku"]`,
 * `body.get("sku")`, `for item in body["items"]: item["id"]`). A body passed on whole is open. Keys are never required:
 * nothing checks that they are there.
 */
export function bodyReads(parsed: Parsed, root: Node, isBody: (node: Node) => boolean, classes: Classes): BodyReads {
  const names = new Map<string, string>();
  const tree: Tree = { props: new Map(), open: false };
  const typed = new Map<string, Shape>();
  let seen = false;
  const join = (path: string, key: string) => (path === "" || key === "[]" ? `${path}${key}` : `${path}.${key}`);
  const inner = (node: Node) => node.children().find((child) => child.isNamed() && child.kind() !== "comment");

  const pathOf = (node: Node | undefined): string | undefined => {
    if (node === undefined) return undefined;
    if (isBody(node)) return "";
    const kind = node.kind();
    if (kind === "parenthesized_expression" || kind === "await") return pathOf(inner(node));
    if (kind === "identifier") return names.get(node.text());
    if (kind === "subscript") {
      const base = pathOf(fieldOf(node, "value"));
      if (base === undefined) return undefined;
      const index = fieldOf(node, "subscript");
      const key = stringOf(index);
      return key === undefined ? (index?.kind() === "slice" ? base : join(base, "[]")) : join(base, key);
    }
    if (kind === "call") {
      const callee = fieldOf(node, "function");
      if (callee?.kind() !== "attribute" || fieldOf(callee, "attribute")?.text() !== "get") return undefined;
      const base = pathOf(fieldOf(callee, "object"));
      const key = stringOf(argumentsOf(node).positional[0]);
      return base === undefined || key === undefined ? undefined : join(base, key);
    }
    return undefined;
  };

  const walkPath = (path: string, make: boolean): Tree | undefined => {
    let at = tree;
    for (const key of path.match(/[^.[\]]+|\[\]/g) ?? []) {
      if (key === "[]") {
        if (at.item === undefined && !make) return undefined;
        at.item ??= { props: new Map(), open: false };
        at = at.item;
      } else {
        let next = at.props.get(key);
        if (next === undefined) {
          if (!make) return undefined;
          next = { props: new Map(), open: false };
          at.props.set(key, next);
        }
        at = next;
      }
    }
    return at;
  };

  const bind = (target: Node | undefined, path: string) => {
    if (target?.kind() === "identifier") names.set(target.text(), path);
  };

  const quiet = (node: Node): boolean => {
    let top = node;
    let parent = node.parent();
    while (parent !== null && (parent.kind() === "parenthesized_expression" || parent.kind() === "await")) {
      top = parent;
      parent = parent.parent();
    }
    if (parent === null) return false;
    const kind = parent.kind();
    if (kind === "subscript") return fieldOf(parent, "value")?.id() === top.id();
    if (kind === "attribute") return fieldOf(parent, "object")?.id() === top.id() && parent.parent()?.kind() === "call";
    if (kind === "assignment") return fieldOf(parent, "right")?.id() === top.id();
    if (kind === "for_statement" || kind === "for_in_clause") return fieldOf(parent, "right")?.id() === top.id();
    if (kind === "comparison_operator") return true;
    if (kind === "argument_list") {
      const call = parent.parent();
      const callee = call === null ? undefined : fieldOf(call, "function");
      return callee?.text() === "len" || isValidation(call, top);
    }
    return false;
  };

  const isValidation = (call: Node | null | undefined, arg: Node): boolean => {
    if (call === null || call === undefined || call.kind() !== "call") return false;
    const args = argumentsOf(call);
    return args.positional[0]?.id() === arg.id() || [...args.keyword.values()].some((value) => value.id() === arg.id());
  };

  const visit = (node: Node) => {
    const kind = node.kind();
    const path = pathOf(node);
    if (path !== undefined && kind !== "parenthesized_expression" && kind !== "await") {
      seen = true;
      if (kind === "subscript" || kind === "call") walkPath(path, true);
      if (!quiet(node) && !(kind === "identifier" && isTarget(node))) {
        const at = walkPath(path, true);
        if (at !== undefined) at.open = true;
      }
    }
    if (kind === "assignment") {
      const value = fieldOf(node, "right");
      const at = pathOf(value);
      const annotation = fieldOf(node, "type");
      if (at !== undefined) {
        if (annotation !== undefined) typedAt(at, typeShape(annotation, classes));
        bind(fieldOf(node, "left"), at);
      }
    } else if (kind === "for_statement" || kind === "for_in_clause") {
      const at = pathOf(fieldOf(node, "right"));
      if (at !== undefined) bind(fieldOf(node, "left"), `${at}[]`);
    } else if (kind === "call") {
      const args = argumentsOf(node);
      const callee = fieldOf(node, "function");
      const name = callee?.text() ?? "";
      const model = classes.get(name.split(".")[0] ?? "");
      const method = callee?.kind() === "attribute" ? fieldOf(callee, "attribute")?.text() : undefined;
      const splat = node.find({ rule: { kind: "dictionary_splat" } });
      const spread = splat?.children().find((child) => child.isNamed());
      if (model !== undefined && method === undefined) {
        const at = pathOf(spread) ?? pathOf(args.positional[0]);
        if (at !== undefined) typedAt(at, classShape(model, classes));
      } else if (model !== undefined && method !== undefined && VALIDATORS.has(method)) {
        const at = pathOf(args.positional[0]);
        if (at !== undefined) typedAt(at, classShape(model, classes));
      } else if (dotted(parsed, callee)?.endsWith("cast") === true) {
        const at = pathOf(args.positional[1]);
        const target = args.positional[0];
        if (at !== undefined && target !== undefined) typedAt(at, typeShape(target, classes));
      }
    }
    const children = node.children();
    const comprehension = String(kind).endsWith("comprehension") || kind === "generator_expression";
    // A comprehension's clauses bind the names its body uses, though they come after it.
    const ordered = comprehension ? [...children].sort((a, b) => clause(b) - clause(a)) : children;
    for (const child of ordered) visit(child);
  };
  const clause = (node: Node): number => (node.kind() === "for_in_clause" ? 1 : 0);

  const isTarget = (node: Node): boolean => {
    const parent = node.parent();
    const kind = parent?.kind();
    const binds = kind === "assignment" || kind === "for_statement" || kind === "for_in_clause";
    return parent !== null && binds && fieldOf(parent, "left")?.id() === node.id();
  };

  const typedAt = (path: string, shape: Shape) => {
    seen = true;
    typed.set(path, shape);
  };

  visit(root);

  const over = typed.get("");
  if (over !== undefined) return { shape: over, unread: false };
  const toShape = (at: Tree, path: string): Shape => {
    const forced = typed.get(path);
    if (forced !== undefined) return forced;
    if (at.item !== undefined) return { type: "array", items: toShape(at.item, `${path}[]`) };
    if (at.props.size === 0) return {};
    const properties: Record<string, Shape> = {};
    for (const [key, next] of at.props) properties[key] = toShape(next, path === "" ? key : `${path}.${key}`);
    return { type: "object", properties, required: [], ...(at.open ? { additionalProperties: true } : {}) };
  };
  const fields = tree.props.size > 0 || tree.item !== undefined;
  return seen && fields ? { shape: toShape(tree, ""), unread: false } : { unread: false };
}
