import type { Fact, FactOf } from "../facts/fact.ts";
import { type ExpressFile, type Ref, readExpressFile } from "./express-read.ts";
import type { Coverage, Extracted, ExtractInput, Extractor } from "./extractor.ts";
import { designPath } from "./fastify.ts";
import { resolveHandler, withShapes } from "./js/handler-shapes.ts";
import { filesOf, repoPackages } from "./js/packages.ts";
import { JS_FILE, parse, TEST_FILE } from "./js/parse.ts";
import { type Aliases, readAliases } from "./js/resolve.ts";
import { type ScopeLoader, scopeLoader } from "./js/scope.ts";

/**
 * Express: the routes an app serves, at their full paths. An app is a package that depends on `express`. A route is
 * `<router>.get(path, …handlers)` (and the other methods, `all` as `ANY`), or `<router>.route(path).get(…)`, where the
 * router is a name the file assigns `express()` or `Router()`, or one named like a router (`app`, `router`, `server`,
 * `…Router`, `…App`). `<router>.use(prefix, …, other)` mounts another router under the prefix, and the extractor
 * follows it through `require`, `import`, `module.exports` and `export`, across the app's files. A router mounted
 * nowhere it can follow reports its routes at the paths written, with a warning. Mounts in test files don't count.
 */
export const express: Extractor = { id: "express", extract };

/** A file worth reading for routes and mounts; others are read only when a mount leads to them. */
const MENTION = /\b(?:express|Router)\b|\.\s*(?:get|head|post|put|patch|delete|options|all|use|route)\s*\(\s*['"`[]/;

/** How far a name is followed through bindings and exports before giving up. */
const MAX_DEPTH = 32;

/** How many paths one router may be mounted at, after which the rest are left out. */
const MAX_PREFIXES = 64;

async function extract(input: ExtractInput): Promise<Extracted> {
  const packages = await repoPackages(input);
  const nested = packages.map((pkg) => pkg.dir);
  const facts: Fact[] = [];
  const covers: Coverage[] = [];
  const unmounted: string[] = [];
  const scopes = scopeLoader(input, packages);
  for (const pkg of packages) {
    if (!pkg.dependencies.has("express")) continue;
    covers.push({ kind: "route", root: pkg.dir });
    const files = filesOf(input, pkg.dir, nested).filter((file) => JS_FILE.test(file) && !file.endsWith(".d.ts"));
    const app = await readApp(input, files, await readAliases(input, pkg.dir), scopes);
    facts.push(...app.facts);
    unmounted.push(...app.unmounted);
  }
  if (unmounted.length === 0) return { facts, covers };
  const list = [...new Set(unmounted)].sort();
  const warning =
    `express: ${list.length} ${list.length === 1 ? "file makes a router" : "files make routers"} mounted nowhere ` +
    `asbuilt can follow, so their routes are at the paths written: ${list.join(", ")}.`;
  return { facts, covers, warnings: [warning] };
}

type App = { facts: Fact[]; unmounted: string[] };

async function readApp(input: ExtractInput, files: string[], aliases: Aliases, scopes: ScopeLoader): Promise<App> {
  const known = new Set(files);
  const read = new Map<string, ExpressFile | undefined>();
  const load = async (file: string): Promise<ExpressFile | undefined> => {
    if (read.has(file)) return read.get(file);
    const text = known.has(file) ? await input.read(file) : undefined;
    const result = text === undefined ? undefined : readExpressFile(parse(file, text), known, aliases);
    read.set(file, result);
    return result;
  };
  const resolve = (ref: Ref, depth = 0): Promise<string | undefined> => follow(ref, load, depth);
  const main: ExpressFile[] = [];
  for (const file of files) {
    const text = await input.read(file);
    if (!MENTION.test(text)) continue;
    const result = readExpressFile(parse(file, text), known, aliases);
    read.set(file, result);
    if (result.routes.length > 0 || result.mounts.length > 0) main.push(result);
  }

  /** A router's key, `file#name`, found by following its name to where it is made. */
  const routerKey = async (file: ExpressFile, name: string) =>
    (await resolve({ file: file.file, local: name, path: [] })) ?? key(file.file, name);
  const routers = new Map<string, "app" | "router" | undefined>();
  for (const file of main) {
    for (const site of [...file.routes, ...file.mounts]) routers.set(await routerKey(file, site.receiver), undefined);
  }
  for (const file of read.values()) {
    for (const [name, made] of file?.made ?? []) routers.set(key(file?.file ?? "", name), made);
  }

  const parents = new Map<string, { parent: string; prefixes: string[] }[]>();
  for (const file of main) {
    if (TEST_FILE.test(file.file)) continue;
    for (const mount of file.mounts) {
      const parent = await routerKey(file, mount.receiver);
      for (const target of mount.targets) {
        const router = await resolve(target);
        if (router === undefined || router === parent || !routers.has(router)) continue;
        const list = parents.get(router) ?? [];
        list.push({ parent, prefixes: mount.prefixes });
        parents.set(router, list);
      }
    }
  }

  const memo = new Map<string, string[]>();
  const prefixesOf = (router: string, seen: ReadonlySet<string>): string[] => {
    const known = memo.get(router);
    if (known !== undefined) return known;
    const found = new Set<string>();
    for (const edge of parents.get(router) ?? []) {
      if (seen.has(edge.parent)) continue;
      for (const above of prefixesOf(edge.parent, new Set([...seen, router]))) {
        for (const prefix of edge.prefixes) found.add(joinPath(above, prefix));
      }
    }
    const list = found.size === 0 ? [""] : [...found].sort().slice(0, MAX_PREFIXES);
    if (seen.size === 0) memo.set(router, list);
    return list;
  };

  const facts: Fact[] = [];
  const unmounted: string[] = [];
  const emitted = new Set<string>();
  for (const file of main) {
    for (const route of file.routes) {
      const router = await routerKey(file, route.receiver);
      for (const top of topsOf(router, parents)) {
        const where = top.slice(0, top.lastIndexOf("#"));
        if (routers.get(top) === "router" && !TEST_FILE.test(where)) unmounted.push(where);
      }
      for (const prefix of prefixesOf(router, new Set())) {
        const path = designPath(expressPath(joinPath(prefix, route.path)));
        const id = `${file.file}:${route.line}:${route.method}:${path}`;
        if (emitted.has(id)) continue;
        emitted.add(id);
        const at = { file: file.file, line: route.line };
        const { method, handler } = route;
        const fact: FactOf<"route"> =
          handler === undefined ? { fact: "route", method, path, at } : { fact: "route", method, path, handler, at };
        const scope = route.node === undefined || TEST_FILE.test(file.file) ? undefined : await scopes(file.file);
        facts.push(
          ...(scope === undefined ? [fact] : withShapes(fact, resolveHandler(route.node, scope), "express", scope)),
        );
      }
    }
  }
  return { facts, unmounted };
}

/** The routers at the top of the mounts above a router, mounted by nothing: the router itself when nothing mounts it. */
function topsOf(router: string, parents: ReadonlyMap<string, readonly { parent: string }[]>): string[] {
  const tops = new Set<string>();
  const seen = new Set<string>();
  const stack = [router];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    if (seen.has(next)) continue;
    seen.add(next);
    const above = parents.get(next) ?? [];
    if (above.length === 0) tops.add(next);
    for (const edge of above) stack.push(edge.parent);
  }
  return [...tops];
}

/**
 * Where a name leads: through the file's bindings, a module's exports and properties, to a local name that isn't
 * bound to anything else, as `file#name`. Undefined when the trail leaves the app or runs out.
 */
async function follow(
  ref: Ref,
  load: (file: string) => Promise<ExpressFile | undefined>,
  depth: number,
): Promise<string | undefined> {
  if (depth > MAX_DEPTH) return undefined;
  if ("module" in ref) {
    const module = await load(ref.module);
    if (module === undefined) return undefined;
    const [head, ...rest] = ref.path;
    const exported = module.exports.get(head ?? "default");
    if (exported !== undefined) return follow({ ...exported, path: [...exported.path, ...rest] }, load, depth + 1);
    // An ES default import of a CommonJS module whose exports are an object: `routes.convos` is its `convos`.
    if (head === "default" && rest.length > 0) return follow({ module: ref.module, path: rest }, load, depth + 1);
    return undefined;
  }
  const file = await load(ref.file);
  const bound = file?.bindings.get(ref.local);
  if (bound !== undefined && !file?.made.has(ref.local)) {
    return follow({ ...bound, path: [...bound.path, ...ref.path] }, load, depth + 1);
  }
  const [head, ...rest] = ref.path;
  const returned = head === "()" ? file?.returns.get(ref.local) : undefined;
  if (returned !== undefined) return follow({ file: ref.file, local: returned, path: rest }, load, depth + 1);
  return ref.path.length === 0 ? key(ref.file, ref.local) : undefined;
}

function key(file: string, name: string): string {
  return `${file}#${name}`;
}

/** A mount's prefix and a path under it, as one path: `/api` and `/` are `/api`. */
function joinPath(prefix: string, path: string): string {
  const joined = `${prefix}/${path}`.replace(/\/{2,}/g, "/");
  return joined.length > 1 && joined.endsWith("/") ? joined.slice(0, -1) : joined || "/";
}

/** Express 5's named wildcard (`/*splat`) as a plain `*`, which the design writes `{...}`. */
function expressPath(path: string): string {
  return path.replace(/(^|\/)\*[A-Za-z_]\w*(?=\/|$)/g, "$1*");
}
