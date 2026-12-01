import { posix } from "node:path";
import { z } from "zod";
import type { Fact, FactOf } from "../facts/fact.ts";
import type { Coverage, Extracted, ExtractInput, Extractor } from "./extractor.ts";
import { child, directives, JS_FILE, type Node, nameOf, type Parsed, parse, walk } from "./js/parse.ts";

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
  for (const app of apps) {
    covers.push({ kind: "route", root: app }, { kind: "action", root: app });
    const inApp = input.files.filter((file) => file.startsWith(app) && !file.includes("/node_modules/"));
    const appDir = firstDir(inApp, [`${app}app/`, `${app}src/app/`]);
    const pagesDir = firstDir(inApp, [`${app}pages/`, `${app}src/pages/`]);
    for (const file of inApp) {
      if (appDir !== undefined && file.startsWith(appDir)) {
        facts.push(...(await appRouterFacts(input, file, file.slice(appDir.length))));
      } else if (pagesDir !== undefined && file.startsWith(pagesDir)) {
        facts.push(...(await pagesRouterFacts(input, file, file.slice(pagesDir.length))));
      }
      if (JS_FILE.test(file)) facts.push(...(await actionFacts(input, file)));
    }
  }
  return { facts, covers };
}

/** The folders (with a trailing `/`, or `""` for the root) that hold a Next.js app. */
async function findApps(input: ExtractInput): Promise<string[]> {
  const apps = new Set<string>();
  for (const file of input.files) {
    if (file.includes("node_modules/")) continue;
    const base = posix.basename(file);
    const dir = posix.dirname(file) === "." ? "" : `${posix.dirname(file)}/`;
    if (/^next\.config\.[cm]?[jt]s$/.test(base)) apps.add(dir);
    else if (base === "package.json" && dependsOnNext(await input.read(file))) apps.add(dir);
  }
  return [...apps].sort();
}

const PackageJson = z.object({
  dependencies: z.record(z.string(), z.unknown()).optional(),
  devDependencies: z.record(z.string(), z.unknown()).optional(),
});

function dependsOnNext(text: string): boolean {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return false;
  }
  const parsed = PackageJson.safeParse(json);
  if (!parsed.success) return false;
  const { dependencies = {}, devDependencies = {} } = parsed.data;
  return Object.hasOwn(dependencies, "next") || Object.hasOwn(devDependencies, "next");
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

async function appRouterFacts(input: ExtractInput, file: string, rel: string): Promise<Fact[]> {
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
  const parsed = parse(file, await input.read(file));
  const facts: Fact[] = [];
  for (const entry of parsed.result.module.staticExports.flatMap((exp) => exp.entries)) {
    const name = entry.exportName.name;
    if (entry.isType || name === null || !METHODS.has(name)) continue;
    const local = entry.localName.name;
    const handler = local !== null && local !== name ? local : undefined;
    facts.push(route(name, path, file, parsed.line(entry.start), handler));
  }
  return facts;
}

async function pagesRouterFacts(input: ExtractInput, file: string, rel: string): Promise<Fact[]> {
  if (!JS_FILE.test(rel) || PAGES_SPECIAL.test(rel)) return [];
  const folders = rel.split("/");
  const base = (folders.pop() ?? "").replace(JS_FILE, "");
  if (base !== "index") folders.push(base);
  const path = urlPath(folders);
  if (path === undefined) return [];
  const parsed = parse(file, await input.read(file));
  const handler = defaultExportName(parsed);
  return [route(folders[0] === "api" ? "ANY" : "GET", path, file, 1, handler)];
}

function defaultExportName(parsed: Parsed): string | undefined {
  for (const entry of parsed.result.module.staticExports.flatMap((exp) => exp.entries)) {
    if (entry.exportName.kind === "Default" && entry.localName.name !== null && entry.localName.name !== "default") {
      return entry.localName.name;
    }
  }
  return undefined;
}

function route(method: string, path: string, file: string, line: number, handler?: string): FactOf<"route"> {
  return { fact: "route", method, path, at: { file, line }, ...(handler === undefined ? {} : { handler }) };
}

/**
 * Server actions: every exported value of a file that starts with `"use server"`, and every named function whose body
 * starts with it.
 */
async function actionFacts(input: ExtractInput, file: string): Promise<Fact[]> {
  const text = await input.read(file);
  if (!text.includes("use server")) return [];
  const parsed = parse(file, text);
  const facts: Fact[] = [];
  const action = (name: string, offset: number): Fact => ({
    fact: "action",
    name,
    file,
    at: { file, line: parsed.line(offset) },
  });
  if (directives(parsed.result.program.body).includes("use server")) {
    for (const entry of parsed.result.module.staticExports.flatMap((exp) => exp.entries)) {
      const name = entry.exportName.name;
      if (!entry.isType && name !== null && entry.exportName.kind === "Name") facts.push(action(name, entry.start));
    }
  }
  const exported = new Set(facts.map((fact) => (fact.fact === "action" ? fact.name : "")));
  walk(parsed.result.program, (node) => {
    const name = inlineActionName(node);
    if (name !== undefined && !exported.has(name)) facts.push(action(name, node.start));
  });
  return facts;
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
