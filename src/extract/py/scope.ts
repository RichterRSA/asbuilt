import { fieldOf, type Node, type Parsed } from "./parse.ts";

/**
 * What a file's functions hold, read once: each function's parameters and the names it assigns, each class's `self.x`
 * attributes, and the module's own names. A name or attribute assigned twice isn't followed, since either value may be
 * the one in use.
 */
export type Fn = {
  node: Node;
  name: string;
  cls: Cls | undefined;
  /** A parameter's default, or `null` when it has none. */
  params: Map<string, Node | null>;
  /** A local's value when it is assigned once, else `null`. */
  locals: Map<string, Node | null>;
  returns: Node[];
  property: boolean;
  /** The name the function calls its instance (`self`), when it is a method. */
  self: string | undefined;
};

export type Cls = {
  name: string;
  attrs: Map<string, { value: Node; fn: Fn } | null>;
  methods: Map<string, Fn>;
};

export type FileIndex = {
  parsed: Parsed;
  top: Fn;
  fns: Fn[];
  classes: Cls[];
  /** What the names imported from the repository's own files are, once the files are linked. */
  links: Map<string, { file: string; name?: string | undefined }>;
  /** The indexes of the repository's files, by file. */
  files: Map<string, FileIndex>;
};

const isScope = (node: Node): boolean => {
  const kind = node.kind();
  return kind === "function_definition" || kind === "class_definition" || kind === "lambda";
};

/** Visits a scope's nodes in source order, not descending into the functions, classes and lambdas inside it. */
export function walkScope(node: Node, visit: (node: Node) => void): void {
  for (const child of node.children()) {
    if (isScope(child)) continue;
    visit(child);
    walkScope(child, visit);
  }
}

/** The target and value of an assignment, or of a `with … as target` item. */
export function assignmentOf(node: Node): { target: Node; value: Node } | undefined {
  if (node.kind() === "assignment") {
    const target = fieldOf(node, "left");
    const value = fieldOf(node, "right");
    return target === undefined || value === undefined ? undefined : { target, value };
  }
  if (node.kind() === "as_pattern" && node.parent()?.kind() === "with_item") {
    const value = node.children().find((child) => child.isNamed());
    const target = node
      .children()
      .find((child) => child.kind() === "as_pattern_target")
      ?.children()[0];
    return value === undefined || target === undefined ? undefined : { target, value };
  }
  return undefined;
}

export function indexOf(parsed: Parsed): FileIndex {
  const index: FileIndex = {
    parsed,
    top: makeFn(parsed.root, "", undefined),
    fns: [],
    classes: [],
    links: new Map(),
    files: new Map(),
  };
  index.fns.push(index.top);
  const visit = (scope: Node, cls: Cls | undefined) => {
    walkInto(scope, (node) => {
      if (node.kind() === "class_definition") {
        const made: Cls = { name: fieldOf(node, "name")?.text() ?? "", attrs: new Map(), methods: new Map() };
        index.classes.push(made);
        const body = fieldOf(node, "body");
        if (body !== undefined) visit(body, made);
      } else if (node.kind() === "function_definition") {
        const fn = makeFn(node, fieldOf(node, "name")?.text() ?? "", cls);
        index.fns.push(fn);
        if (cls !== undefined && !cls.methods.has(fn.name)) cls.methods.set(fn.name, fn);
        const body = fieldOf(node, "body");
        if (body !== undefined) visit(body, undefined);
      }
    });
  };
  visit(parsed.root, undefined);
  for (const fn of index.fns) collect(fn);
  return index;
}

/** Finds the functions and classes directly inside a scope: through its statements, not into what those define. */
function walkInto(scope: Node, visit: (node: Node) => void): void {
  for (const child of scope.children()) {
    if (child.kind() === "class_definition" || child.kind() === "function_definition") visit(child);
    else walkInto(child, visit);
  }
}

function makeFn(node: Node, name: string, cls: Cls | undefined): Fn {
  const fn: Fn = {
    node,
    name,
    cls,
    params: new Map(),
    locals: new Map(),
    returns: [],
    property: false,
    self: undefined,
  };
  if (node.kind() !== "function_definition") return fn;
  const parent = node.parent();
  fn.property =
    parent?.kind() === "decorated_definition" &&
    parent.children().some((child) => child.kind() === "decorator" && /^@\s*property\b/.test(child.text()));
  const params = fieldOf(node, "parameters");
  let first: string | undefined;
  for (const param of params?.children().filter((child) => child.isNamed()) ?? []) {
    const kind = param.kind();
    if (kind === "identifier") fn.params.set(param.text(), null);
    else if (kind === "default_parameter" || kind === "typed_default_parameter") {
      const id = fieldOf(param, "name")?.text();
      if (id !== undefined) fn.params.set(id, fieldOf(param, "value") ?? null);
    } else if (kind === "typed_parameter") {
      const id = param
        .children()
        .find((child) => child.kind() === "identifier")
        ?.text();
      if (id !== undefined) fn.params.set(id, null);
    }
    first ??= [...fn.params.keys()][0];
  }
  const decorators =
    parent?.kind() === "decorated_definition" ? parent.children().filter((c) => c.kind() === "decorator") : [];
  if (cls !== undefined && !decorators.some((decorator) => /staticmethod/.test(decorator.text()))) fn.self = first;
  return fn;
}

/** The names a function assigns, the returns it has, and the `self.x` its class gets. */
function collect(fn: Fn): void {
  const body = fn.node.kind() === "function_definition" ? fieldOf(fn.node, "body") : fn.node;
  if (body === undefined) return;
  walkScope(body, (node) => {
    if (node.kind() === "return_statement") {
      const value = node.children().find((child) => child.isNamed());
      if (value !== undefined) fn.returns.push(value);
      return;
    }
    if (node.kind() === "augmented_assignment") {
      const left = fieldOf(node, "left");
      if (left?.kind() === "identifier") fn.locals.set(left.text(), null);
      return;
    }
    const assigned = assignmentOf(node);
    if (assigned === undefined) return;
    const { target, value } = assigned;
    if (target.kind() === "identifier") {
      fn.locals.set(target.text(), fn.locals.has(target.text()) ? null : value);
    } else if (target.kind() === "attribute" && fn.cls !== undefined && fn.self !== undefined) {
      const object = fieldOf(target, "object");
      const name = fieldOf(target, "attribute")?.text();
      if (object?.kind() === "identifier" && object.text() === fn.self && name !== undefined) {
        fn.cls.attrs.set(name, fn.cls.attrs.has(name) ? null : { value, fn });
      }
    }
  });
}
