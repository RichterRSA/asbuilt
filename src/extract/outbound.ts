import type { Fact, FactOf } from "../facts/fact.ts";
import type { Coverage, Extracted, ExtractInput, Extractor } from "./extractor.ts";
import { coveredRoots, repoPackages } from "./js/packages.ts";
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
  for (const file of input.files) {
    if (!JS_FILE.test(file) || file.includes("node_modules/") || file.endsWith(".d.ts") || TEST_FILE.test(file))
      continue;
    const text = await input.read(file);
    const hasFetch = text.includes("fetch(");
    const hasEnv = /\benv\b|ProcessEnv/.test(text);
    if (!hasFetch && !hasEnv && !/=\s*["'`][a-z]+:\/\//.test(text)) continue;
    const parsed = parse(file, text);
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
    walk(parsed.result.program, (node) => {
      if (hasFetch) {
        const call = fetchCall(node, consts, parsed);
        if (call !== undefined) facts.push(call);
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

function fetchCall(node: Node, consts: Map<string, Node>, parsed: Parsed): FactOf<"http"> | undefined {
  if (node.type !== "CallExpression" || !Array.isArray(node.arguments)) return undefined;
  const callee = child(node, "callee");
  if (nameOf(callee) !== "fetch" && memberName(callee) !== "fetch") return undefined;
  const [first, options] = node.arguments;
  if (!isNode(first)) return undefined;
  const url = urlOf(first, consts, 0);
  if (url === undefined) return undefined;
  const method = isNode(options) && options.type === "ObjectExpression" ? methodOf(options) : undefined;
  return {
    fact: "http",
    method: method ?? "GET",
    url,
    at: { file: parsed.file, line: parsed.line(node.start) },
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
