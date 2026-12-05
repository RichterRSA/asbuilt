import type { Fact } from "../facts/fact.ts";
import {
  type At,
  authOf,
  cronOf,
  designRoute,
  type Options,
  type OutputKind,
  publishFact,
  routePrefix,
  setting,
  subscribeFact,
  type TriggerKind,
} from "./azure-functions-common.ts";
import { functionJson } from "./azure-functions-v3.ts";
import type { Coverage, Extracted, ExtractInput, Extractor } from "./extractor.ts";
import { resolveHandler, withShapes } from "./js/handler-shapes.ts";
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
  walk,
} from "./js/parse.ts";
import { type Scope as Code, scopeLoader } from "./js/scope.ts";

/**
 * Azure Functions, Node.js. An app is a package that depends on `@azure/functions`. It is read in the v4 programming
 * model, from the calls of `app` (`app.http`, `app.timer`, `app.storageQueue`, …, and the shortcuts `app.get`, `post`,
 * `put`, `patch` and `deleteRequest`) and the `output.*` bindings they list, and in the v3 model, from the
 * `function.json` files (see azure-functions-v3.ts). See spec/facts.md for what each reports.
 *
 * Only what the code states is reported: a name, route or option that isn't a string, or a `const` of the same file
 * holding one, leaves that fact (or that field) out.
 */
export const azureFunctions: Extractor = { id: "azure-functions", extract };

const PACKAGE = "@azure/functions";

const SHORTCUTS: Record<string, string> = {
  get: "GET",
  post: "POST",
  put: "PUT",
  patch: "PATCH",
  deleteRequest: "DELETE",
};
const TRIGGERS: readonly string[] = [
  "storageQueue",
  "serviceBusQueue",
  "serviceBusTopic",
  "eventHub",
  "storageBlob",
  "cosmosDB",
];
const OUTPUTS: readonly string[] = ["storageQueue", "serviceBusQueue", "serviceBusTopic", "eventHub"];

const isTrigger = (kind: string): kind is TriggerKind => TRIGGERS.includes(kind);
const isOutput = (kind: string | undefined): kind is OutputKind => kind !== undefined && OUTPUTS.includes(kind);

/** What `http` answers when it has no `methods`: the library's own default, `['GET', 'POST']`. */
const DEFAULT_METHODS = ["GET", "POST"];

async function extract(input: ExtractInput): Promise<Extracted> {
  const packages = await repoPackages(input);
  const apps = packages.filter((pkg) => pkg.dependencies.has(PACKAGE)).map((pkg) => pkg.dir);
  const nested = packages.map((pkg) => pkg.dir);
  const facts = new Map<string, Fact>();
  const covers: Coverage[] = [];
  const load = scopeLoader(input, packages);
  const add = (found: readonly Fact[]) => {
    for (const fact of found) facts.set(JSON.stringify(fact), fact);
  };
  for (const app of apps) {
    for (const kind of ["route", "schedule", "subscribe", "publish"] as const) covers.push({ kind, root: app });
    const prefix = await routePrefix(input, app);
    for (const file of filesOf(input, app, nested)) {
      if (file.endsWith("/function.json") || file === "function.json") {
        add(await functionJson(input, file, prefix));
        continue;
      }
      if (!JS_FILE.test(file) || file.endsWith(".d.ts")) continue;
      const text = await input.read(file);
      if (!text.includes(PACKAGE)) continue;
      const code = await load(file, text);
      add(registrations(code?.parsed ?? parse(file, text), prefix, code));
    }
  }
  return { facts: [...facts.values()], covers };
}

type Names = { app: Set<string>; output: Set<string>; namespaces: Set<string> };

/** The local names of what the file takes from the package: `app`, `output`, and the package as a whole. */
function importedNames(program: unknown): Names {
  const names: Names = { app: new Set(), output: new Set(), namespaces: new Set() };
  walk(program, (node) => {
    if (node.type === "ImportDeclaration" && stringOf(child(node, "source")) === PACKAGE) {
      for (const spec of Array.isArray(node.specifiers) ? node.specifiers.filter(isNode) : []) {
        const local = nameOf(child(spec, "local"));
        if (local === undefined) continue;
        if (spec.type !== "ImportSpecifier") names.namespaces.add(local);
        else {
          const imported = child(spec, "imported");
          const from = nameOf(imported) ?? stringOf(imported);
          if (from === "app" || from === "output") names[from].add(local);
        }
      }
    }
    if (node.type === "VariableDeclarator" && isRequire(child(node, "init"))) {
      const id = child(node, "id");
      if (id?.type === "Identifier" && id.name !== undefined) names.namespaces.add(String(id.name));
      for (const prop of Array.isArray(id?.properties) ? id.properties.filter(isNode) : []) {
        const from = nameOf(child(prop, "key"));
        const local = nameOf(child(prop, "value"));
        if (local !== undefined && (from === "app" || from === "output")) names[from].add(local);
      }
    }
  });
  return names;
}

function isRequire(node: Node | undefined): boolean {
  if (node?.type !== "CallExpression" || nameOf(child(node, "callee")) !== "require") return false;
  return (
    Array.isArray(node.arguments) && stringOf(isNode(node.arguments[0]) ? node.arguments[0] : undefined) === PACKAGE
  );
}

/** The module-level `const`s of a file, by name, with what they hold. */
function moduleConsts(program: unknown): Map<string, Node> {
  const consts = new Map<string, Node>();
  if (!isNode(program)) return consts;
  for (const statement of Array.isArray(program.body) ? program.body.filter(isNode) : []) {
    const declaration = statement.type === "ExportNamedDeclaration" ? child(statement, "declaration") : statement;
    if (declaration?.type !== "VariableDeclaration" || declaration.kind !== "const") continue;
    for (const item of Array.isArray(declaration.declarations) ? declaration.declarations.filter(isNode) : []) {
      const name = nameOf(child(item, "id"));
      const init = child(item, "init");
      if (name !== undefined && init !== undefined) consts.set(name, init);
    }
  }
  return consts;
}

type Scope = { names: Names; consts: Map<string, Node> };

/** A node, or the same-file `const` it names. */
function resolve(scope: Scope, node: Node | undefined): Node | undefined {
  let current = node;
  for (let hops = 0; current?.type === "Identifier" && hops < 8; hops++) {
    const next = typeof current.name === "string" ? scope.consts.get(current.name) : undefined;
    if (next === undefined) return current;
    current = next;
  }
  return current;
}

function text(scope: Scope, node: Node | undefined): string | undefined {
  return stringOf(resolve(scope, node));
}

/** Whether `node` is the package's `which` (`app`, `output`), however it was imported. */
function isExport(scope: Scope, node: Node | undefined, which: "app" | "output"): boolean {
  if (node?.type === "Identifier") return scope.names[which].has(String(node.name));
  return (
    node?.type === "MemberExpression" &&
    memberName(node) === which &&
    scope.names.namespaces.has(nameOf(child(node, "object")) ?? "")
  );
}

/** An object literal's property values, with its spread elements remembered: what they hold is unknown. */
type Opts = Options & { value: (key: string) => Node | undefined };

function optionsOf(scope: Scope, object: Node | undefined): Opts {
  const values = new Map<string, Node>();
  let spread = false;
  for (const prop of Array.isArray(object?.properties) ? object.properties.filter(isNode) : []) {
    if (prop.type !== "Property" || prop.computed === true) {
      spread = true;
      continue;
    }
    const key = child(prop, "key");
    const value = child(prop, "value");
    const name = nameOf(key) ?? stringOf(key);
    if (name !== undefined && value !== undefined) values.set(name, value);
  }
  const get = (key: string) => {
    const value = values.get(key);
    if (value === undefined) return spread ? null : undefined;
    const env = envName(resolve(scope, value));
    return text(scope, value) ?? (env === undefined ? null : setting(env));
  };
  return Object.assign(get, { value: (key: string) => values.get(key) });
}

/** The environment variable a value reads: `process.env.X` or `process.env["X"]`. */
function envName(node: Node | undefined): string | undefined {
  if (node?.type !== "MemberExpression") return undefined;
  const object = child(node, "object");
  if (object?.type !== "MemberExpression" || memberName(object) !== "env") return undefined;
  if (nameOf(child(object, "object")) !== "process") return undefined;
  return memberName(node) ?? (node.computed === true ? stringOf(child(node, "property")) : undefined);
}

function registrations(parsed: Parsed, prefix: string | undefined, code: Code | undefined): Fact[] {
  const program = parsed.result.program;
  const scope: Scope = { names: importedNames(program), consts: moduleConsts(program) };
  if (scope.names.app.size === 0 && scope.names.namespaces.size === 0) return [];
  const facts: Fact[] = [];
  const at = (node: Node): At => ({ file: parsed.file, line: parsed.line(node.start) });
  walk(program, (node) => {
    if (node.type !== "CallExpression" || !Array.isArray(node.arguments)) return;
    const callee = child(node, "callee");
    const kind = memberName(callee);
    if (kind === undefined || !isExport(scope, child(callee ?? node, "object"), "app")) return;
    const args: Node[] = node.arguments.filter(isNode);
    const name = text(scope, args[0]);
    if (name === undefined) return;
    const second = resolve(scope, args[1]);
    const shortcut = SHORTCUTS[kind];
    // `app.get(name, handler)` takes the handler itself where the others take options.
    const bare = shortcut !== undefined && second !== undefined && second.type !== "ObjectExpression";
    const get = optionsOf(scope, bare ? undefined : second);
    const handlerNode = bare ? second : get.value("handler");
    const handler = nameOf(handlerNode) ?? nameOf(child(handlerNode ?? node, "id"));
    const found = at(node);
    if (kind === "http" || shortcut !== undefined) {
      const fn = code === undefined ? undefined : resolveHandler(handlerNode, code);
      for (const fact of httpFacts(scope, name, shortcut, get, prefix, handler, found)) {
        facts.push(...(code === undefined || fact.fact !== "route" ? [fact] : withShapes(fact, fn, "azure", code)));
      }
    } else if (kind === "timer") {
      const cron = cronOf(get);
      facts.push({
        fact: "schedule",
        name,
        ...(cron === undefined ? {} : { cron }),
        once: false,
        ...(handler === undefined ? {} : { handler }),
        at: found,
      });
    } else if (isTrigger(kind)) {
      const fact = subscribeFact(kind, get, found, handler);
      if (fact !== undefined) facts.push(fact);
    } else return;
    for (const output of outputsOf(scope, get)) {
      const outKind = outputKind(scope, output);
      if (outKind === undefined) continue;
      const made = publishFact(outKind, optionsOf(scope, resolve(scope, firstArgument(output))), at(output));
      if (made !== undefined) facts.push(made);
    }
  });
  return facts;
}

function firstArgument(call: Node): Node | undefined {
  return Array.isArray(call.arguments) && isNode(call.arguments[0]) ? call.arguments[0] : undefined;
}

function outputKind(scope: Scope, call: Node): OutputKind | undefined {
  const callee = child(call, "callee");
  const kind = memberName(callee);
  return isOutput(kind) && isExport(scope, child(callee ?? call, "object"), "output") ? kind : undefined;
}

/** The `output.*` calls a function lists in `extraOutputs` or `return`, written there or held by a `const`. */
function outputsOf(scope: Scope, get: Opts): Node[] {
  const listed: (Node | undefined)[] = [];
  const extra = resolve(scope, get.value("extraOutputs"));
  if (extra?.type === "ArrayExpression" && Array.isArray(extra.elements)) {
    listed.push(...extra.elements.filter(isNode));
  }
  listed.push(get.value("return"));
  return listed
    .map((node) => resolve(scope, node))
    .filter((node): node is Node => node?.type === "CallExpression" && outputKind(scope, node) !== undefined);
}

function httpFacts(
  scope: Scope,
  name: string,
  shortcut: string | undefined,
  get: Opts,
  prefix: string | undefined,
  handler: string | undefined,
  at: At,
): Fact[] {
  const written = get("route");
  const route = written === undefined ? name : written;
  // A route read from the environment in code isn't a path the extractor can write.
  if (prefix === undefined || route === null || route === "" || route.startsWith("${")) return [];
  const methods = shortcut === undefined ? methodsOf(scope, get) : [shortcut];
  if (methods === undefined) return [];
  const level = get("authLevel");
  const auth = level === null ? undefined : authOf(level ?? "anonymous");
  const path = designRoute(prefix, route);
  return methods.map((method) => ({
    fact: "route",
    method,
    path,
    ...(handler === undefined ? {} : { handler }),
    ...(auth === undefined ? {} : { auth }),
    at,
  }));
}

/** The methods an `http` registration lists, or the default when it lists none; `undefined` when they aren't all strings. */
function methodsOf(scope: Scope, get: Opts): string[] | undefined {
  const written = get.value("methods");
  if (written === undefined) return get("methods") === null ? undefined : DEFAULT_METHODS;
  const list = resolve(scope, written);
  if (list?.type !== "ArrayExpression" || !Array.isArray(list.elements)) return undefined;
  const methods = list.elements.map((item) => (isNode(item) ? text(scope, item) : undefined));
  return methods.every((method) => method !== undefined)
    ? methods.map((method) => method?.toUpperCase() ?? "")
    : undefined;
}
