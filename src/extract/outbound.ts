import { hasFields } from "../contract/shape.ts";
import type { Fact, FactOf } from "../facts/fact.ts";
import type { Coverage, Extracted, ExtractInput, Extractor } from "./extractor.ts";
import { bodyReads } from "./js/body-reads.ts";
import { exprShape, localsOf, staticJsonBody } from "./js/expr-shape.ts";
import { coveredRoots, repoPackages } from "./js/packages.ts";
import {
  child,
  isNode,
  JS_FILE,
  memberName,
  type Node,
  nameOf,
  nodes,
  type Parsed,
  parse,
  stringOf,
  TEST_FILE,
  unwrapped,
  walk,
} from "./js/parse.ts";
import { type Scope, scopeLoader } from "./js/scope.ts";

/**
 * Outbound HTTP and environment variables in JavaScript and TypeScript.
 *
 * `fetch(url, …)` is an `http` fact when its URL can be read in the file: a string, a template or a `+` whose start is
 * a string, a `const` of the same file holding one, or `process.env.X`. A URL that comes from elsewhere (a config
 * object, a parameter) isn't followed. The method is the `method` of the options, when it is a string; else GET.
 *
 * An `env` fact is a read of `process.env.X`, `process.env["X"]` or `import.meta.env.X`. In a file that reads
 * `process.env` or names `ProcessEnv`, as a config module does, a read of an upper-case name with an underscore on any
 * object (`env.API_URL`) and such a key of an object literal (a schema's `API_URL: z.string()`) count too.
 *
 * A module-level `const` holding an absolute URL (`const API = "https://discord.com/api/v10"`), or a parameter's
 * default that is one (`api = "https://api.github.com"`), is an `http` fact with no method, wherever the file sends
 * it: a base URL stated once is where the module calls, even when the call goes through a `fetch` passed in.
 *
 * Test files don't count: the hosts they call are fixtures, not what the code reaches.
 */
export const outbound: Extractor = { id: "outbound", extract };

const ENV_NAME = /^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/;
/** An absolute URL with a host, and nothing that isn't part of a URL. */
const ABSOLUTE = /^[a-z][a-z0-9+.-]*:\/\/[^/{\s]+\S*$/i;

async function extract(input: ExtractInput): Promise<Extracted> {
  const packages = await repoPackages(input);
  if (packages.length === 0) return { facts: [], covers: [] };
  const facts: Fact[] = [];
  const load = scopeLoader(input, packages);
  for (const file of input.files) {
    if (!JS_FILE.test(file) || file.includes("node_modules/") || file.endsWith(".d.ts") || TEST_FILE.test(file))
      continue;
    const text = await input.read(file);
    const hasFetch = text.includes("fetch(");
    const hasEnv = /\benv\b|ProcessEnv/.test(text);
    if (!hasFetch && !hasEnv && !/=\s*["'`][a-z]+:\/\//.test(text)) continue;
    const code = hasFetch ? await load(file, text) : undefined;
    const parsed = code?.parsed ?? parse(file, text);
    const configLike = /process\.env|ProcessEnv/.test(text);
    facts.push(...baseUrls(parsed));
    walk(parsed.result.program, (node) => {
      if (node.type !== "AssignmentPattern") return;
      const text = stringOf(child(node, "right"));
      if (text !== undefined && ABSOLUTE.test(text)) {
        facts.push({ fact: "http", url: { literal: text }, at: { file, line: parsed.line(node.start) } });
      }
    });
    const consts = hasFetch ? constants(parsed) : new Map<string, Node>();
    walkWithFn(parsed.result.program, undefined, (node, fnCtx) => {
      if (hasFetch) {
        facts.push(...fetchCall(node, consts, parsed, fnCtx, code));
      }
      if (hasEnv) facts.push(...envReads(node, configLike, parsed));
    });
  }
  const covers: Coverage[] = coveredRoots(packages).flatMap((root) => [
    { kind: "http" as const, root },
    { kind: "env" as const, root },
  ]);
  return { facts, covers };
}

/** Module-level `const`s holding an absolute URL. */
function baseUrls(parsed: Parsed): FactOf<"http">[] {
  const facts: FactOf<"http">[] = [];
  const body = parsed.result.program.body;
  for (const statement of body) {
    const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (declaration?.type !== "VariableDeclaration" || declaration.kind !== "const") continue;
    for (const declarator of declaration.declarations) {
      const init = isNode(declarator.init) ? declarator.init : undefined;
      const text = stringOf(init);
      if (text === undefined || !ABSOLUTE.test(text)) continue;
      facts.push({
        fact: "http",
        url: { literal: text },
        at: { file: parsed.file, line: parsed.line(declarator.start) },
      });
    }
  }
  return facts;
}

/** The file's `const NAME = <expression>` declarations, at any depth, by name. */
function constants(parsed: Parsed): Map<string, Node> {
  const found = new Map<string, Node>();
  walk(parsed.result.program, (node) => {
    if (node.type !== "VariableDeclaration" || node.kind !== "const" || !Array.isArray(node.declarations)) return;
    for (const declaration of node.declarations) {
      if (!isNode(declaration)) continue;
      const name = nameOf(child(declaration, "id"));
      const init = child(declaration, "init");
      if (name !== undefined && init !== undefined) found.set(name, init);
    }
  });
  return found;
}

type FnContext = { name?: string; params: ReadonlySet<string>; body?: Node };

function paramNames(params: unknown): Set<string> {
  const names = new Set<string>();
  if (!Array.isArray(params)) return names;
  for (const p of params) {
    if (!isNode(p)) continue;
    const id = p.type === "AssignmentPattern" ? child(p, "left") : p;
    const name = nameOf(id);
    if (name !== undefined) names.add(name);
  }
  return names;
}

function walkWithFn(
  value: unknown,
  fnCtx: FnContext | undefined,
  visit: (node: Node, fnCtx: FnContext | undefined) => void,
  namedHint?: string,
): void {
  if (Array.isArray(value)) {
    for (const item of value) walkWithFn(item, fnCtx, visit);
    return;
  }
  if (!isNode(value)) return;
  let nextCtx = fnCtx;
  if (
    value.type === "FunctionDeclaration" ||
    value.type === "FunctionExpression" ||
    value.type === "ArrowFunctionExpression"
  ) {
    const fnName = nameOf(child(value, "id")) ?? namedHint;
    const body = child(value, "body");
    nextCtx = {
      ...(fnName === undefined ? {} : { name: fnName }),
      params: paramNames(value.params),
      ...(body === undefined ? {} : { body }),
    };
  }
  visit(value, nextCtx);
  const childHint =
    value.type === "VariableDeclarator"
      ? nameOf(child(value, "id"))
      : value.type === "MethodDefinition" || value.type === "Property"
        ? nameOf(child(value, "key"))
        : undefined;
  for (const key in value) {
    if (key === "parent") continue;
    const childNode = value[key];
    if (typeof childNode === "object" && childNode !== null) {
      walkWithFn(childNode, nextCtx, visit, key === "init" || key === "value" ? childHint : undefined);
    }
  }
}

function fetchCall(
  node: Node,
  consts: Map<string, Node>,
  parsed: Parsed,
  fnCtx: FnContext | undefined,
  code: Scope | undefined,
): Fact[] {
  if (node.type !== "CallExpression" || !Array.isArray(node.arguments)) return [];
  const callee = child(node, "callee");
  if (nameOf(callee) !== "fetch" && memberName(callee) !== "fetch") return [];
  const [first, options] = node.arguments;
  if (!isNode(first)) return [];
  const at = { file: parsed.file, line: parsed.line(node.start) };
  const url = urlOf(first, consts, 0);
  if (url === undefined) {
    const raw = parsed.text.slice(first.start, Math.min(first.end, first.start + 60)).replace(/\s+/g, " ");
    const argName = first.type === "Identifier" ? nameOf(first) : undefined;
    const isParam = argName !== undefined && (fnCtx?.params.has(argName) ?? false);
    return [
      {
        fact: "unread",
        kind: "http",
        detail: `fetch(${raw})`,
        reason: isParam ? "parameter" : "dynamic",
        ...(isParam && fnCtx?.name !== undefined ? { fn: fnCtx.name } : {}),
        ...(isParam && argName !== undefined ? { param: argName } : {}),
        at,
      },
    ];
  }
  const method = isNode(options) && options.type === "ObjectExpression" ? methodOf(options) : undefined;
  const fact: FactOf<"http"> = { fact: "http", method: method ?? "GET", url, at };
  if (code === undefined) return [fact];
  const body = fnCtx?.body ?? nodes([parsed.result.program])[0];
  if (body === undefined) return [fact];
  return withShapes(fact, node, isNode(options) ? options : undefined, body, code);
}

/**
 * The shapes of a call: the body it sends, when it is `JSON.stringify(x)` of a literal or a typed value, and the
 * fields it uses of the JSON that comes back. A body or an answer the code uses and this can't read is `unread`.
 */
function withShapes(fact: FactOf<"http">, call: Node, options: Node | undefined, scopeBody: Node, code: Scope): Fact[] {
  const out: Fact[] = [fact];
  const where = "literal" in fact.url ? fact.url.literal : (fact.url.path ?? fact.url.env);
  const unread = (which: string, reason: string): Fact => ({
    fact: "unread",
    kind: "shape",
    detail: `${which} of ${fact.method ?? "GET"} ${where}`,
    reason,
    at: fact.at,
  });
  const written = staticJsonBody(options);
  if (written !== undefined) {
    const sent = exprShape(written, code, localsOf(scopeBody));
    if (sent === undefined) out.push(unread("body sent", "a body that isn't built in place"));
    else if (hasFields(sent)) fact.sent = sent;
  }
  const reads = bodyReads(scopeBody, answerOf(call, scopeBody), code);
  if (reads.shape !== undefined) fact.read = reads.shape;
  if (reads.unread) out.push(unread("answer read", "a type or schema this can't read"));
  return out;
}

/**
 * Whether an expression is the JSON of this call's answer: `await res.json()` for a name `res` the call is assigned
 * to, `(await fetch(…)).json()`, or `fetch(…).then((r) => r.json())`.
 */
function answerOf(call: Node, scopeBody: Node): (node: Node) => boolean {
  const names = new Set<string>();
  const direct = new Set<Node>();
  walk(scopeBody, (node) => {
    if (node.type === "VariableDeclarator" && unwrapped(child(node, "init")) === call) {
      const name = nameOf(child(node, "id"));
      if (name !== undefined) names.add(name);
    }
    if (node.type !== "CallExpression") return;
    const callee = child(node, "callee");
    const method = callee === undefined ? undefined : memberName(callee);
    const owner = callee === undefined ? undefined : unwrapped(child(callee, "object"));
    if (owner === call && (method === "json" || method === "then")) direct.add(node);
  });
  return (node) => {
    if (direct.has(node)) return true;
    if (node.type !== "CallExpression" || nodes(node.arguments).length > 0) return false;
    const callee = child(node, "callee");
    if (callee === undefined || memberName(callee) !== "json") return false;
    return names.has(nameOf(unwrapped(child(callee, "object"))) ?? "");
  };
}

type Url = FactOf<"http">["url"];

/** What a URL expression is, when the file says: a literal (with `{}` for the parts it doesn't), or an env variable. */
function urlOf(node: Node, consts: Map<string, Node>, depth: number): Url | undefined {
  if (depth > 4) return undefined;
  const text = stringOf(node);
  if (text !== undefined) return { literal: text };
  const env = envName(node);
  if (env !== undefined) return { env };
  if (node.type === "Identifier") {
    const value = consts.get(nameOf(node) ?? "");
    return value === undefined ? undefined : urlOf(value, consts, depth + 1);
  }
  if (node.type === "BinaryExpression" && node.operator === "+") {
    const left = child(node, "left");
    const head = left === undefined ? undefined : urlOf(left, consts, depth + 1);
    return head === undefined ? undefined : append(head, "{}");
  }
  if (node.type === "TemplateLiteral" && Array.isArray(node.quasis) && Array.isArray(node.expressions)) {
    const parts = node.quasis.map((quasi: unknown) => cooked(quasi));
    const [start = "", ...rest] = parts;
    const firstExpression = node.expressions[0];
    if (start === "" && isNode(firstExpression)) {
      const head = urlOf(firstExpression, consts, depth + 1);
      if (head === undefined) return undefined;
      return append(head, rest.join("{}"));
    }
    return start === "" ? undefined : { literal: parts.join("{}") };
  }
  return undefined;
}

function append(url: Url, tail: string): Url {
  if ("literal" in url) return { literal: `${url.literal}${tail}` };
  return { env: url.env, path: `${url.path ?? ""}${tail}` };
}

function cooked(quasi: unknown): string {
  if (!isNode(quasi)) return "";
  const value = quasi.value;
  return typeof value === "object" && value !== null && "cooked" in value && typeof value.cooked === "string"
    ? value.cooked
    : "";
}

function methodOf(options: Node): string | undefined {
  if (!Array.isArray(options.properties)) return undefined;
  for (const prop of options.properties) {
    if (!isNode(prop) || prop.type !== "Property" || nameOf(child(prop, "key")) !== "method") continue;
    return stringOf(child(prop, "value"))?.toUpperCase();
  }
  return undefined;
}

/** `process.env.X`, `process.env["X"]`, `import.meta.env.X`: the variable's name. */
function envName(node: Node): string | undefined {
  if (node.type !== "MemberExpression") return undefined;
  const object = child(node, "object");
  if (object === undefined || !isEnvObject(object)) return undefined;
  if (node.computed === true) return stringOf(child(node, "property"));
  return nameOf(child(node, "property"));
}

function isEnvObject(node: Node): boolean {
  if (node.type !== "MemberExpression" || memberName(node) !== "env") return false;
  const owner = child(node, "object");
  return nameOf(owner) === "process" || owner?.type === "MetaProperty";
}

function envReads(node: Node, configLike: boolean, parsed: Parsed): FactOf<"env">[] {
  const at = { file: parsed.file, line: parsed.line(node.start) };
  const direct = envName(node);
  if (direct !== undefined) return [{ fact: "env", name: direct, at }];
  if (!configLike) return [];
  if (node.type === "MemberExpression" && node.computed !== true) {
    const object = child(node, "object");
    const name = nameOf(child(node, "property"));
    if (object !== undefined && !isEnvObject(object) && name !== undefined && ENV_NAME.test(name)) {
      return [{ fact: "env", name, at }];
    }
  }
  if (node.type === "Property" && node.computed !== true) {
    const key = child(node, "key");
    const name = nameOf(key) ?? stringOf(key);
    if (name !== undefined && ENV_NAME.test(name)) return [{ fact: "env", name, at }];
  }
  return [];
}
