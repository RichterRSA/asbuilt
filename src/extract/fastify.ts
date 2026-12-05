import type { Fact, FactOf } from "../facts/fact.ts";
import type { Coverage, Extracted, ExtractInput, Extractor } from "./extractor.ts";
import { type Hints, resolveHandler, schemaShape, withShapes } from "./js/handler-shapes.ts";
import { filesOf, repoPackages } from "./js/packages.ts";
import { child, isNode, JS_FILE, memberName, type Node, nameOf, type Parsed, stringOf, walk } from "./js/parse.ts";
import { type Scope, scopeLoader } from "./js/scope.ts";
import { typeShape } from "./js/type-shape.ts";

/**
 * Fastify: the routes a server registers. An app is a package that depends on `fastify`; its routes are calls of
 * `<anything>.get(path, …)` (and `post`, `put`, `patch`, `delete`, `head`, `options`, `all`) whose path is a string
 * starting with `/` or `*` and whose handler is written in the call: a function as the last argument, or an options
 * object with a `handler`. `<anything>.route({ method, url, handler })` counts too. The receiver isn't checked, so an
 * instance passed to a function as a parameter counts the same as the one `fastify()` made.
 *
 * Paths are written the design's way: `:id` becomes `{id}`, a trailing `*` the catch-all `{...}`. A prefix given to
 * `register` isn't applied.
 */
export const fastify: Extractor = { id: "fastify", extract };

const METHODS: Record<string, string> = {
  get: "GET",
  head: "HEAD",
  post: "POST",
  put: "PUT",
  patch: "PATCH",
  delete: "DELETE",
  options: "OPTIONS",
  all: "ANY",
};

const MENTION = /\.\s*(?:get|head|post|put|patch|delete|options|all|route)\s*[(<]/;

async function extract(input: ExtractInput): Promise<Extracted> {
  const packages = await repoPackages(input);
  const apps = packages.filter((pkg) => pkg.dependencies.has("fastify")).map((pkg) => pkg.dir);
  const nested = packages.map((pkg) => pkg.dir);
  const load = scopeLoader(input, packages);
  const facts: Fact[] = [];
  const covers: Coverage[] = [];
  for (const app of apps) {
    covers.push({ kind: "route", root: app });
    for (const file of filesOf(input, app, nested)) {
      if (!JS_FILE.test(file) || file.endsWith(".d.ts")) continue;
      const text = await input.read(file);
      if (!MENTION.test(text)) continue;
      const scope = await load(file, text);
      if (scope === undefined) continue;
      const parsed = scope.parsed;
      walk(parsed.result.program, (node) => {
        facts.push(...routes(node, parsed, scope));
      });
    }
  }
  return { facts, covers };
}

function routes(node: Node, parsed: Parsed, scope: Scope): Fact[] {
  if (node.type !== "CallExpression" || !Array.isArray(node.arguments)) return [];
  const args: Node[] = node.arguments.filter(isNode);
  const name = memberName(child(node, "callee"));
  const at = { file: parsed.file, line: parsed.line(node.start) };
  if (name === "route") {
    const options = args[0];
    if (args.length !== 1 || options?.type !== "ObjectExpression") return [];
    const handler = property(options, "handler");
    const url = stringOf(property(options, "url") ?? property(options, "path"));
    if (handler === undefined || url === undefined || !isPath(url)) return [];
    return methodsOf(property(options, "method")).flatMap((method) =>
      withShapes(
        withHandler({ fact: "route", method, path: designPath(url), at }, handler),
        resolveHandler(handler, scope),
        "fastify",
        scope,
        hintsOf(node, options, scope),
      ),
    );
  }
  const method = name === undefined ? undefined : METHODS[name];
  const path = stringOf(args[0]);
  if (method === undefined || path === undefined || !isPath(path) || args.length < 2) return [];
  const last = args[args.length - 1];
  const options = args.slice(1).find((arg) => arg.type === "ObjectExpression");
  const handler = isFunction(last) ? last : options === undefined ? undefined : property(options, "handler");
  if (handler === undefined) return [];
  return withShapes(
    withHandler({ fact: "route", method, path: designPath(path), at }, handler),
    resolveHandler(handler, scope),
    "fastify",
    scope,
    hintsOf(node, options, scope),
  );
}

function withHandler(fact: FactOf<"route">, handler: Node): FactOf<"route"> {
  const name = nameOf(handler) ?? nameOf(child(handler, "id"));
  return name === undefined ? fact : { ...fact, handler: name };
}

/**
 * What a route says of its body and answer outside the handler: the `Body` and `Reply` of its type arguments
 * (`app.post<{ Body: Order }>`), or the `body` and `response` of its `schema` option.
 */
function hintsOf(call: Node, options: Node | undefined, scope: Scope): Hints {
  const hints: Hints = {};
  const generics = child(call, "typeArguments");
  const literal = Array.isArray(generics?.params) ? generics.params.filter(isNode)[0] : undefined;
  for (const member of literal?.type === "TSTypeLiteral" && Array.isArray(literal.members) ? literal.members : []) {
    if (!isNode(member)) continue;
    const name = nameOf(child(member, "key"));
    const shape = typeShape(child(member, "typeAnnotation"), scope);
    if (shape === undefined) continue;
    if (name === "Body") hints.request = shape;
    if (name === "Reply" && shape.type === "object" && !isStatusMap(shape)) hints.response = shape;
  }
  const schema = options === undefined ? undefined : property(options, "schema");
  const body = schema === undefined ? undefined : schemaShape(property(schema, "body"), scope);
  if (body !== undefined) hints.request = body;
  const responses = schema === undefined ? undefined : property(schema, "response");
  const ok = responses === undefined ? undefined : (property(responses, "200") ?? property(responses, "201"));
  const response = ok === undefined ? undefined : schemaShape(ok, scope);
  if (response !== undefined) hints.response = response;
  return hints;
}

/** A `Reply` of status codes (`{ 200: A; 404: B }`) is several shapes, not one. */
function isStatusMap(shape: { properties?: Record<string, unknown> | undefined }): boolean {
  const names = Object.keys(shape.properties ?? {});
  return names.length > 0 && names.every((name) => /^\d{3}$/.test(name) || /^\dxx$/i.test(name));
}

function isFunction(node: Node | undefined): boolean {
  return node?.type === "ArrowFunctionExpression" || node?.type === "FunctionExpression";
}

function isPath(path: string): boolean {
  return path.startsWith("/") || path === "*";
}

/** `:id` as `{id}`, a regular expression after a parameter dropped, and a trailing `*` as `{...}`. */
export function designPath(path: string): string {
  const segments = (path.startsWith("/") ? path.slice(1) : path).split("/");
  const written = segments.map((segment) => {
    if (segment === "*") return "{...}";
    return segment.replace(/:([A-Za-z_][\w-]*)(\([^)]*\))?\??/g, "{$1}");
  });
  return `/${written.join("/")}`;
}

function methodsOf(node: Node | undefined): string[] {
  const values = node?.type === "ArrayExpression" && Array.isArray(node.elements) ? node.elements : [node];
  const methods: string[] = [];
  for (const value of values) {
    const text = isNode(value) ? stringOf(value) : undefined;
    if (text !== undefined) methods.push(text.toUpperCase());
  }
  return methods;
}

/** An object literal's property, by a plain or quoted key. */
function property(object: Node, key: string): Node | undefined {
  if (!Array.isArray(object.properties)) return undefined;
  for (const prop of object.properties) {
    if (!isNode(prop) || prop.type !== "Property" || prop.computed === true) continue;
    const name = child(prop, "key");
    const literal = name?.type === "Literal" ? String(name.value) : undefined;
    if (nameOf(name) === key || stringOf(name) === key || literal === key) return child(prop, "value");
  }
  return undefined;
}
