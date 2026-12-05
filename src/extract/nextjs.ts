import { posix } from "node:path";
import type { Fact, FactOf } from "../facts/fact.ts";
import type { Coverage, Extracted, ExtractInput, Extractor } from "./extractor.ts";
import { resolveHandler, withShapes } from "./js/handler-shapes.ts";
import { dependents, repoPackages } from "./js/packages.ts";
import { child, directives, isNode, JS_FILE, type Node, nameOf, type Parsed, parse, walk } from "./js/parse.ts";
import { lookup, type Scope, type ScopeLoader, scopeLoader } from "./js/scope.ts";

/**
 * Next.js: route handlers and pages of the App Router, API routes and pages of the Pages Router, and server actions.
 *
 * An app is a folder with a `next.config.*`, or with a `package.json` that depends on `next`. Its routes come from
 * the file system: `app/` or `src/app/`, and `pages/` or `src/pages/`. Route groups `(name)` and slots `@name` drop
 * out of the path; `[id]` is a parameter, `[...rest]` and `[[...rest]]` a catch-all, written `{...rest}`.
 */
export const nextjs: Extractor = { id: "nextjs", extract };

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const ROUTE_FILE = /^route\.(?:[cm]?[jt]s|[jt]sx)$/;
const PAGE_FILE = /^page\.(?:[jt]sx?|mdx?)$/;
const PAGES_SPECIAL = /^_(?:app|document|error|middleware)\./;

async function extract(input: ExtractInput): Promise<Extracted> {
  const apps = await findApps(input);
  const facts: Fact[] = [];
  const covers: Coverage[] = [];
  const scopes = scopeLoader(input, await repoPackages(input));
  for (const app of apps) {
    covers.push({ kind: "route", root: app }, { kind: "action", root: app });
    const inApp = input.files.filter((file) => file.startsWith(app) && !file.includes("/node_modules/"));
    const appDir = firstDir(inApp, [`${app}app/`, `${app}src/app/`]);
    const pagesDir = firstDir(inApp, [`${app}pages/`, `${app}src/pages/`]);
    for (const file of inApp) {
      if (appDir !== undefined && file.startsWith(appDir)) {
        facts.push(...(await appRouterFacts(input, scopes, file, file.slice(appDir.length))));
      } else if (pagesDir !== undefined && file.startsWith(pagesDir)) {
        facts.push(...(await pagesRouterFacts(input, scopes, file, file.slice(pagesDir.length))));
      }
      if (JS_FILE.test(file)) facts.push(...(await actionFacts(input, file)));
    }
  }
  return { facts, covers };
}

/** The folders (with a trailing `/`, or `""` for the root) that hold a Next.js app. */
async function findApps(input: ExtractInput): Promise<string[]> {
  const apps = new Set(await dependents(input, "next"));
  for (const file of input.files) {
    if (file.includes("node_modules/")) continue;
    const dir = posix.dirname(file) === "." ? "" : `${posix.dirname(file)}/`;
    if (/^next\.config\.[cm]?[jt]s$/.test(posix.basename(file))) apps.add(dir);
  }
  return [...apps].sort();
}

function firstDir(files: string[], dirs: string[]): string | undefined {
  return dirs.find((dir) => files.some((file) => file.startsWith(dir)));
}

/** The URL path of a folder under `app/` or `pages/`, or undefined when the folder is private or intercepts. */
function urlPath(folders: string[]): string | undefined {
  const parts: string[] = [];
  for (const folder of folders) {
    if (folder.startsWith("_")) return undefined;
    if (/^\(\.{1,3}\)/.test(folder)) return undefined;
    if (/^\(.*\)$/.test(folder) || folder.startsWith("@")) continue;
    const catchAll = /^\[\[?\.\.\.([^\]]+)\]\]?$/.exec(folder);
    const param = /^\[([^\]]+)\]$/.exec(folder);
    parts.push(catchAll ? `{...${catchAll[1]}}` : param ? `{${param[1]}}` : folder);
  }
  return `/${parts.join("/")}`;
}

async function appRouterFacts(input: ExtractInput, scopes: ScopeLoader, file: string, rel: string): Promise<Fact[]> {
  const folders = rel.split("/");
  const base = folders.pop() ?? "";
  const isRoute = ROUTE_FILE.test(base);
  if (!isRoute && !PAGE_FILE.test(base)) return [];
  const path = urlPath(folders);
  if (path === undefined) return [];
  if (!isRoute) {
    const parsed = JS_FILE.test(base) ? parse(file, await input.read(file)) : undefined;
    return [route("GET", path, file, 1, parsed === undefined ? undefined : defaultExportName(parsed))];
  }
  const text = await input.read(file);
  const scope = await scopes(file, text);
  const parsed = scope?.parsed ?? parse(file, text);
  const spans = declSpans(parsed);
  const facts: Fact[] = [];
  for (const entry of parsed.result.module.staticExports.flatMap((exp) => exp.entries)) {
    const name = entry.exportName.name;
    if (entry.isType || name === null || !METHODS.has(name)) continue;
    const local = entry.localName.name;
    const handler = local !== null && local !== name ? local : undefined;
    const span = spans.get(local ?? name);
    const fact = route(name, path, file, parsed.line(entry.start), handler, span?.endLine);
    const declared = scope === undefined ? undefined : lookup(scope, local ?? name);
    facts.push(
      ...(scope === undefined || declared === undefined
        ? [fact]
        : withShapes(fact, handlerOf(declared.node, declared.scope), "fetch", scope)),
    );
  }
  return facts;
}

async function pagesRouterFacts(input: ExtractInput, scopes: ScopeLoader, file: string, rel: string): Promise<Fact[]> {
  if (!JS_FILE.test(rel) || PAGES_SPECIAL.test(rel)) return [];
  const folders = rel.split("/");
  const base = (folders.pop() ?? "").replace(JS_FILE, "");
  if (base !== "index") folders.push(base);
  const path = urlPath(folders);
  if (path === undefined) return [];
  const text = await input.read(file);
  const scope = await scopes(file, text);
  const parsed = scope?.parsed ?? parse(file, text);
  const handler = defaultExportName(parsed);
  const fact = route(folders[0] === "api" ? "ANY" : "GET", path, file, 1, handler);
  // Only an API route has a body and an answer in JSON; a page is a component.
  if (scope === undefined || folders[0] !== "api") return [fact];
  const exported = parsed.result.program.body.find((statement) => statement.type === "ExportDefaultDeclaration");
  const written = isNode(exported) ? child(exported, "declaration") : undefined;
  return withShapes(fact, resolveHandler(written, scope), "express", scope);
}

/** The function a declaration of a route handler is: a function, or a name that holds one. */
function handlerOf(node: Node, scope: Scope): Node | undefined {
  return node.type === "FunctionDeclaration" ? node : resolveHandler(child(node, "init"), scope);
}

function defaultExportName(parsed: Parsed): string | undefined {
  for (const entry of parsed.result.module.staticExports.flatMap((exp) => exp.entries)) {
    if (entry.exportName.kind === "Default" && entry.localName.name !== null && entry.localName.name !== "default") {
      return entry.localName.name;
    }
  }
  return undefined;
}

function route(
  method: string,
  path: string,
  file: string,
  line: number,
  handler?: string,
  endLine?: number,
): FactOf<"route"> {
  return {
    fact: "route",
    method,
    path,
    at: { file, line, ...(endLine === undefined ? {} : { endLine }) },
    ...(handler === undefined ? {} : { handler }),
  };
}

/**
 * Server actions: every exported value of a file that starts with `"use server"`, and every named function whose body
 * starts with it.
 */
async function actionFacts(input: ExtractInput, file: string): Promise<Fact[]> {
  const text = await input.read(file);
  if (!text.includes("use server")) return [];
  const parsed = parse(file, text);
  const spans = declSpans(parsed);
  const facts: Fact[] = [];
  const action = (name: string, offset: number, endLine?: number): Fact => ({
    fact: "action",
    name,
    file,
    at: { file, line: parsed.line(offset), ...(endLine === undefined ? {} : { endLine }) },
  });
  if (directives(parsed.result.program.body).includes("use server")) {
    for (const entry of parsed.result.module.staticExports.flatMap((exp) => exp.entries)) {
      const name = entry.exportName.name;
      if (!entry.isType && name !== null && entry.exportName.kind === "Name") {
        const span = spans.get(entry.localName.name ?? name);
        facts.push(action(name, entry.start, span?.endLine));
      }
    }
  }
  const exported = new Set(facts.map((fact) => (fact.fact === "action" ? fact.name : "")));
  walk(parsed.result.program, (node) => {
    const name = inlineActionName(node);
    if (name !== undefined && !exported.has(name)) facts.push(action(name, node.start, parsed.line(node.end)));
  });
  return facts;
}

function declSpans(parsed: Parsed): Map<string, { startLine: number; endLine: number }> {
  const spans = new Map<string, { startLine: number; endLine: number }>();
  for (const stmt of parsed.result.program.body) {
    const decl = stmt.type === "ExportNamedDeclaration" ? stmt.declaration : stmt;
    if (!isNode(decl)) continue;
    if (decl.type === "FunctionDeclaration") {
      const name = nameOf(child(decl, "id"));
      if (name !== undefined) spans.set(name, { startLine: parsed.line(decl.start), endLine: parsed.line(decl.end) });
    } else if (decl.type === "VariableDeclaration" && Array.isArray(decl.declarations)) {
      for (const d of decl.declarations) {
        if (!isNode(d)) continue;
        const name = nameOf(child(d, "id"));
        if (name !== undefined) spans.set(name, { startLine: parsed.line(d.start), endLine: parsed.line(d.end) });
      }
    }
  }
  return spans;
}

/** The name of a function declared with `"use server"` at the start of its own body. */
function inlineActionName(node: Node): string | undefined {
  if (node.type === "FunctionDeclaration") {
    return serverBody(node) ? nameOf(child(node, "id")) : undefined;
  }
  if (node.type === "VariableDeclarator") {
    const init = child(node, "init");
    if (init === undefined || !["ArrowFunctionExpression", "FunctionExpression"].includes(init.type)) return undefined;
    return serverBody(init) ? nameOf(child(node, "id")) : undefined;
  }
  return undefined;
}

function serverBody(fn: Node): boolean {
  const body = child(fn, "body");
  return body?.type === "BlockStatement" && directives(body.body).includes("use server");
}
