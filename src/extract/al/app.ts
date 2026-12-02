import { posix } from "node:path";
import type { Fact } from "../../facts/fact.ts";

/** An AL app: the folder of an `app.json` (`""` for the repository's root, else ending in `/`) and its `.al` files. */
export type App = { dir: string; files: string[] };

const FOREIGN = /(?:^|\/)node_modules\//;

/**
 * The AL apps among a repository's files: each folder with an `app.json` and at least one `.al` file under it. A file
 * belongs to the app of the nearest `app.json` above it, so an app inside another's folder is its own.
 */
export function findApps(files: readonly string[]): App[] {
  const dirs = files
    .filter((file) => posix.basename(file) === "app.json" && !FOREIGN.test(file))
    .map((file) => (posix.dirname(file) === "." ? "" : `${posix.dirname(file)}/`));
  const apps: App[] = [];
  for (const dir of dirs) {
    const inner = dirs.filter((other) => other !== dir && other.startsWith(dir));
    const owned = files.filter(
      (file) =>
        file.startsWith(dir) &&
        file.toLowerCase().endsWith(".al") &&
        !FOREIGN.test(file) &&
        !inner.some((other) => file.startsWith(other)),
    );
    if (owned.length > 0) apps.push({ dir, files: owned });
  }
  return apps;
}

/** A name as a package URL's segment: lower case words joined by hyphens. */
const slug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** The package URL an app is known by to its dependents: `pkg:generic/{publisher}/{name}` from its `app.json`. */
export function packageOf(publisher: string, name: string): string | undefined {
  const [by, called] = [slug(publisher), slug(name)];
  return by === "" || called === "" ? undefined : `pkg:generic/${by}/${called}`;
}

/** The app's own package URL, from the `publisher` and `name` of its `app.json`; `undefined` when it has neither. */
export function ownPackage(text: string): string | undefined {
  try {
    const manifest: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
    if (typeof manifest !== "object" || manifest === null) return undefined;
    const [publisher, name]: unknown[] = [Reflect.get(manifest, "publisher"), Reflect.get(manifest, "name")];
    return typeof publisher === "string" && typeof name === "string" ? packageOf(publisher, name) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A `package` for each of the app's `dependencies`, as `pkg:generic/{publisher}/{name}` with each in lower case
 * words: AL dependencies have no package URL of their own. The fact is at the dependency's `name` in `app.json`.
 */
export function packageFacts(app: App, text: string, warnings: string[]): Fact[] {
  const file = `${app.dir}app.json`;
  let manifest: unknown;
  try {
    manifest = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    warnings.push(`${file}:1: app.json isn't valid JSON, so the app's dependencies aren't reported.`);
    return [];
  }
  const dependencies = typeof manifest === "object" && manifest !== null ? Reflect.get(manifest, "dependencies") : [];
  if (!Array.isArray(dependencies)) return [];
  const lines = text.split("\n");
  const start = Math.max(
    0,
    lines.findIndex((line) => line.includes('"dependencies"')),
  );
  const facts: Fact[] = [];
  for (const dependency of dependencies) {
    const name: unknown = typeof dependency === "object" && dependency !== null ? Reflect.get(dependency, "name") : 0;
    const publisher: unknown =
      typeof dependency === "object" && dependency !== null ? Reflect.get(dependency, "publisher") : 0;
    if (typeof name !== "string" || typeof publisher !== "string") continue;
    const purl = packageOf(publisher, name);
    if (purl === undefined) continue;
    const found = lines.findIndex((line, index) => index >= start && line.includes(JSON.stringify(name)));
    facts.push({
      fact: "package",
      package: purl,
      at: { file, line: found < 0 ? 1 : found + 1 },
    });
  }
  return facts;
}
