import { child, isNode, memberName, type Node, nameOf, type Parsed, stringOf, walk } from "./js/parse.ts";
import { type Aliases, resolveImport } from "./js/resolve.ts";

/**
 * What one file says about Express: the routers it makes, the names it binds and exports, and the routes and mounts it
 * registers. Names are the file's own; the extractor follows them across files (see express.ts).
 */
export type ExpressFile = {
  file: string;
  /** Local names that stand for something else: an import, a `require`, or another name. */
  bindings: Map<string, Ref>;
  /** What the module exports, by name; `default` for `module.exports = x` and `export default x`. */
  exports: Map<string, Ref>;
  /** Local names assigned `express()` (an app) or `Router()` (a router). */
  made: Map<string, "app" | "router">;
  /** Functions that return a router or app they make, by name: `initialize` returns `router`. */
  returns: Map<string, string>;
  routes: RouteSite[];
  mounts: MountSite[];
};

/**
 * A local name in a file, or a module, followed by property names and calls: `routes.convos` is `routes` then
 * `convos`, and `files.initialize()` is `files`, `initialize`, `()`.
 */
export type Ref = { file: string; local: string; path: string[] } | { module: string; path: string[] };

export type RouteSite = {
  receiver: string;
  method: string;
  path: string;
  handler?: string;
  /** The last handler as written, for reading what it takes and answers. */
  node?: Node;
  line: number;
};

/** `receiver.use(prefix, …targets)`; a `use` without a prefix mounts at `""`. */
export type MountSite = { receiver: string; prefixes: string[]; targets: Ref[]; line: number };

export const METHODS: Record<string, string> = {
  get: "GET",
  head: "HEAD",
  post: "POST",
  put: "PUT",
  patch: "PATCH",
  delete: "DELETE",
  options: "OPTIONS",
  all: "ANY",
};

/** Names that are taken for an app or router even when the file doesn't make it, as for a parameter. */
const ROUTER_NAME = /^(?:app|router|server)$|(?:App|Router)$/;

export function readExpressFile(parsed: Parsed, known: ReadonlySet<string>, aliases: Aliases = []): ExpressFile {
  const read: ExpressFile = {
    file: parsed.file,
    bindings: new Map(),
    exports: new Map(),
    made: new Map(),
    returns: new Map(),
    routes: [],
    mounts: [],
  };
  const imported = (specifier: string) => resolveImport(parsed.file, specifier, known, aliases);
  const refOf = (node: Node | undefined) => toRef(node, parsed.file, imported);
  const calls: Node[] = [];
  const returned = new Map<string, string[]>();
  walk(parsed.result.program, (node) => {
    switch (node.type) {
      case "ImportDeclaration":
        return importBindings(node, read, imported);
      case "VariableDeclarator":
        declare(node, read, refOf);
        return functionReturns(nameOf(child(node, "id")), child(node, "init"), returned);
      case "FunctionDeclaration":
        return functionReturns(nameOf(child(node, "id")), node, returned);
      case "AssignmentExpression":
        return assignExport(node, read, refOf);
      case "ExportNamedDeclaration":
        return exportNamed(node, read, imported);
      case "ExportDefaultDeclaration": {
        const declaration = child(node, "declaration");
        const name = declaration?.type === "FunctionDeclaration" ? nameOf(child(declaration, "id")) : undefined;
        const ref = name === undefined ? refOf(declaration) : { file: parsed.file, local: name, path: [] };
        if (ref !== undefined) read.exports.set("default", ref);
        return;
      }
      case "CallExpression":
        calls.push(node);
        return;
    }
  });
  for (const [name, locals] of returned) {
    const router = locals.find((local) => read.made.has(local));
    if (router !== undefined) read.returns.set(name, router);
  }
  // In source order of the method's name, so a chain's `.get(…).post(…)` reads left to right.
  const at = (call: Node) => child(child(call, "callee") ?? call, "property")?.start ?? call.start;
  for (const call of calls.sort((a, b) => at(a) - at(b))) register(call, read, parsed, refOf);
  return read;
}

/** The names a function returns, wherever in its body: `return router`, or an arrow's `() => router`. */
function functionReturns(name: string | undefined, fn: Node | undefined, returned: Map<string, string[]>): void {
  const types = ["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"];
  if (name === undefined || fn === undefined || !types.includes(fn.type)) return;
  const locals: string[] = [];
  const body = child(fn, "body");
  const direct = nameOf(body);
  if (direct !== undefined) locals.push(direct);
  else {
    walk(body, (node) => {
      const value = node.type === "ReturnStatement" ? nameOf(child(node, "argument")) : undefined;
      if (value !== undefined) locals.push(value);
    });
  }
  if (locals.length > 0 && !returned.has(name)) returned.set(name, locals);
}

function register(call: Node, read: ExpressFile, parsed: Parsed, refOf: (node: Node | undefined) => Ref | undefined) {
  const callee = child(call, "callee");
  const name = memberName(callee);
  const args = argumentsOf(call);
  const line = parsed.line(child(callee ?? call, "property")?.start ?? call.start);
  if (name === "use") {
    const receiver = receiverOf(callee, read);
    if (receiver === undefined) return;
    const prefixes = pathsOf(args[0]);
    const targets = (prefixes === undefined ? args : args.slice(1)).flatMap((arg) => refOf(arg) ?? []);
    if (prefixes !== undefined && prefixes.length === 0) return;
    if (targets.length > 0) read.mounts.push({ receiver, prefixes: prefixes ?? [""], targets, line });
    return;
  }
  const method = name === undefined ? undefined : METHODS[name];
  if (method === undefined) return;
  const chained = routeOf(child(callee ?? call, "object"));
  if (chained !== undefined) {
    const receiver = receiverOf(child(chained, "callee"), read);
    const paths = pathsOf(argumentsOf(chained)[0]);
    if (receiver === undefined || paths === undefined || args.length === 0) return;
    for (const path of paths) read.routes.push(site(receiver, method, path, args, line));
    return;
  }
  const receiver = receiverOf(callee, read);
  const paths = pathsOf(args[0]);
  if (receiver === undefined || paths === undefined || args.length < 2) return;
  for (const path of paths) read.routes.push(site(receiver, method, path, args.slice(1), line));
}

function site(receiver: string, method: string, path: string, handlers: Node[], line: number): RouteSite {
  const node = handlers[handlers.length - 1];
  const handler = handlerName(node);
  const site: RouteSite = { receiver, method, path, line };
  if (handler !== undefined) site.handler = handler;
  if (node !== undefined) site.node = node;
  return site;
}

/** For `x.get(…)` on `x.route(path)`, or on another method of it, the `route` call. */
function routeOf(object: Node | undefined): Node | undefined {
  let node = object;
  while (node?.type === "CallExpression") {
    const callee = child(node, "callee");
    const name = memberName(callee);
    if (name === "route") return node;
    if (name === undefined || METHODS[name] === undefined) return undefined;
    node = child(callee ?? node, "object");
  }
  return undefined;
}

/** The receiver of `receiver.method(…)`, when it is a plain name the file makes as a router or names like one. */
function receiverOf(callee: Node | undefined, read: ExpressFile): string | undefined {
  if (callee?.type !== "MemberExpression") return undefined;
  const name = nameOf(child(callee, "object"));
  if (name === undefined) return undefined;
  return read.made.has(name) || ROUTER_NAME.test(name) ? name : undefined;
}

/** A path or a list of them, each starting with `/` or `*`; undefined when the argument isn't one. */
function pathsOf(node: Node | undefined): string[] | undefined {
  const text = stringOf(node);
  if (text !== undefined) return isPath(text) ? [text] : undefined;
  if (node?.type !== "ArrayExpression" || !Array.isArray(node.elements)) return undefined;
  const paths: string[] = [];
  for (const element of node.elements) {
    const path = isNode(element) ? stringOf(element) : undefined;
    if (path === undefined || !isPath(path)) return undefined;
    paths.push(path);
  }
  return paths;
}

function isPath(path: string): boolean {
  return path.startsWith("/") || path.startsWith("*");
}

/**
 * A handler's name: a function's own, a name or a dotted member (`passkey.loginVerify`). A call with one argument
 * that is itself a handler is a wrapper, named by what it wraps (`asyncHandler(orderHistory())` is `orderHistory`);
 * any other call is named by what it calls (`login()` is `login`).
 */
export function handlerName(node: Node | undefined): string | undefined {
  const value = unwrap(node);
  if (value === undefined) return undefined;
  if (value.type === "ArrowFunctionExpression" || value.type === "FunctionExpression") {
    return nameOf(child(value, "id"));
  }
  if (value.type === "CallExpression") {
    const args = argumentsOf(value);
    const only = unwrap(args[0]);
    if (args.length === 1 && only !== undefined && HANDLER_TYPES.has(only.type)) return handlerName(only);
    return dotted(child(value, "callee"));
  }
  return dotted(value);
}

const HANDLER_TYPES = new Set([
  "Identifier",
  "MemberExpression",
  "CallExpression",
  "ArrowFunctionExpression",
  "FunctionExpression",
]);

function dotted(node: Node | undefined): string | undefined {
  const value = unwrap(node);
  if (value?.type === "Identifier") return nameOf(value);
  if (value?.type !== "MemberExpression" || value.computed === true) return undefined;
  const object = dotted(child(value, "object"));
  const property = nameOf(child(value, "property"));
  return object === undefined || property === undefined ? undefined : `${object}.${property}`;
}

type Imported = (specifier: string) => string | undefined;

function importBindings(node: Node, read: ExpressFile, imported: Imported): void {
  const source = stringOf(child(node, "source"));
  const module = source === undefined ? undefined : imported(source);
  if (module === undefined || !Array.isArray(node.specifiers)) return;
  for (const specifier of node.specifiers) {
    if (!isNode(specifier)) continue;
    const local = nameOf(child(specifier, "local"));
    if (local === undefined) continue;
    if (specifier.type === "ImportDefaultSpecifier") read.bindings.set(local, { module, path: ["default"] });
    if (specifier.type === "ImportNamespaceSpecifier") read.bindings.set(local, { module, path: [] });
    if (specifier.type === "ImportSpecifier") {
      const name = keyOf(child(specifier, "imported"));
      if (name !== undefined) read.bindings.set(local, { module, path: [name] });
    }
  }
}

function declare(node: Node, read: ExpressFile, refOf: (node: Node | undefined) => Ref | undefined): void {
  const id = child(node, "id");
  const init = unwrap(child(node, "init"));
  const name = nameOf(id);
  if (name !== undefined) {
    const made = madeBy(init);
    if (made !== undefined && !read.made.has(name)) read.made.set(name, made);
    const ref = refOf(init);
    if (ref !== undefined && !read.bindings.has(name)) read.bindings.set(name, ref);
    return;
  }
  const ref = refOf(init);
  if (id?.type !== "ObjectPattern" || ref === undefined || !Array.isArray(id.properties)) return;
  for (const prop of id.properties) {
    if (!isNode(prop) || prop.type !== "Property" || prop.computed === true) continue;
    const key = keyOf(child(prop, "key"));
    const value = child(prop, "value");
    const local = nameOf(value?.type === "AssignmentPattern" ? child(value, "left") : value);
    if (key !== undefined && local !== undefined && !read.bindings.has(local)) {
      read.bindings.set(local, { ...ref, path: [...ref.path, key] });
    }
  }
}

/** `express()` makes an app; `Router()`, `express.Router()` and the like make a router. */
function madeBy(init: Node | undefined): "app" | "router" | undefined {
  if (init?.type !== "CallExpression") return undefined;
  const callee = child(init, "callee");
  if (nameOf(callee) === "express") return "app";
  return nameOf(callee) === "Router" || memberName(callee) === "Router" ? "router" : undefined;
}

/** `module.exports = x`, `module.exports = { a, b: c }`, and `module.exports.a = x` or `exports.a = x`. */
function assignExport(node: Node, read: ExpressFile, refOf: (node: Node | undefined) => Ref | undefined): void {
  if (node.operator !== "=") return;
  const left = child(node, "left");
  const right = unwrap(child(node, "right"));
  if (isModuleExports(left)) {
    if (right?.type === "ObjectExpression" && Array.isArray(right.properties)) {
      for (const prop of right.properties) {
        if (!isNode(prop) || prop.type !== "Property" || prop.computed === true) continue;
        const key = keyOf(child(prop, "key"));
        const ref = refOf(child(prop, "value"));
        if (key !== undefined && ref !== undefined) read.exports.set(key, ref);
      }
      return;
    }
    const ref = refOf(right);
    if (ref !== undefined) read.exports.set("default", ref);
    return;
  }
  if (left?.type !== "MemberExpression" || left.computed === true) return;
  const object = child(left, "object");
  if (!isModuleExports(object) && nameOf(object) !== "exports") return;
  const key = nameOf(child(left, "property"));
  const ref = refOf(right);
  if (key !== undefined && ref !== undefined) read.exports.set(key, ref);
}

function isModuleExports(node: Node | undefined): boolean {
  return (
    node?.type === "MemberExpression" && nameOf(child(node, "object")) === "module" && memberName(node) === "exports"
  );
}

function exportNamed(node: Node, read: ExpressFile, imported: Imported): void {
  const declaration = child(node, "declaration");
  if (declaration?.type === "VariableDeclaration" && Array.isArray(declaration.declarations)) {
    for (const declarator of declaration.declarations) {
      const name = isNode(declarator) ? nameOf(child(declarator, "id")) : undefined;
      if (name !== undefined) read.exports.set(name, { file: read.file, local: name, path: [] });
    }
  }
  const fn = declaration?.type === "FunctionDeclaration" ? nameOf(child(declaration, "id")) : undefined;
  if (fn !== undefined) read.exports.set(fn, { file: read.file, local: fn, path: [] });
  if (!Array.isArray(node.specifiers)) return;
  const source = stringOf(child(node, "source"));
  const module = source === undefined ? undefined : imported(source);
  if (source !== undefined && module === undefined) return;
  for (const specifier of node.specifiers) {
    if (!isNode(specifier)) continue;
    const local = keyOf(child(specifier, "local"));
    const exported = keyOf(child(specifier, "exported"));
    if (local === undefined || exported === undefined) continue;
    read.exports.set(exported, module === undefined ? { file: read.file, local, path: [] } : { module, path: [local] });
  }
}

/**
 * What an expression names: a local, a property of one, a `require` of a file in the repository, or what calling one
 * of those returns.
 */
function toRef(node: Node | undefined, file: string, imported: Imported): Ref | undefined {
  const value = unwrap(node);
  if (value?.type === "AwaitExpression") return toRef(child(value, "argument"), file, imported);
  if (value?.type === "Identifier") {
    const name = nameOf(value);
    return name === undefined ? undefined : { file, local: name, path: [] };
  }
  if (value?.type === "MemberExpression") {
    const key = value.computed === true ? stringOf(child(value, "property")) : nameOf(child(value, "property"));
    const base = toRef(child(value, "object"), file, imported);
    return key === undefined || base === undefined ? undefined : { ...base, path: [...base.path, key] };
  }
  if (value?.type !== "CallExpression") return undefined;
  if (nameOf(child(value, "callee")) === "require") {
    const specifier = stringOf(argumentsOf(value)[0]);
    const module = specifier === undefined ? undefined : imported(specifier);
    return module === undefined ? undefined : { module, path: [] };
  }
  const callee = toRef(child(value, "callee"), file, imported);
  return callee === undefined ? undefined : { ...callee, path: [...callee.path, "()"] };
}

/** The expression inside parentheses and TypeScript's `as`, `satisfies` and `!`. */
function unwrap(node: Node | undefined): Node | undefined {
  let value = node;
  while (
    value?.type === "ParenthesizedExpression" ||
    value?.type === "TSAsExpression" ||
    value?.type === "TSSatisfiesExpression" ||
    value?.type === "TSNonNullExpression"
  ) {
    value = child(value, "expression");
  }
  return value;
}

function argumentsOf(call: Node): Node[] {
  return Array.isArray(call.arguments) ? call.arguments.filter(isNode) : [];
}

function keyOf(node: Node | undefined): string | undefined {
  return nameOf(node) ?? stringOf(node);
}
