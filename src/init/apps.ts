import type { Coverage } from "../extract/extractor.ts";
import { TEST_FILE } from "../extract/js/parse.ts";
import type { Fact } from "../facts/fact.ts";

/** An app's root, and the roots of the libraries only it uses, which are part of its service. */
export type App = { root: string; libraries: string[] };

/**
 * The roots of the apps in a repository. A root an extractor covered is an app when that extractor found facts under
 * it. Roots inside another root are part of it, as are those of a repository whose own root holds such facts outside
 * the others. When no root is an app, the repository is one.
 */
export function appRoots(facts: readonly Fact[], covers: readonly Coverage[]): string[] {
  const roots = [...new Set(covers.map((cover) => cover.root))].sort();
  const nested = (root: string) => roots.some((other) => other !== "" && other !== root && root.startsWith(other));
  const outer = roots.filter((root) => root !== "" && !nested(root));
  const within = (file: string, list: readonly string[]) => list.some((root) => file.startsWith(root));
  // A fact counts for a root when the extractor that found it covered the root; one with no extractor named counts.
  const counts = (fact: Fact, root: string) =>
    fact.by === undefined ||
    covers.some((cover) => cover.root === root && (cover.by === undefined || cover.by === fact.by));
  if (roots.includes("") && facts.some((fact) => counts(fact, "") && !within(fact.at.file, outer))) return [""];
  const apps = outer.filter((root) => facts.some((fact) => fact.at.file.startsWith(root) && counts(fact, root)));
  return apps.length > 0 ? apps : [""];
}

/**
 * The apps of a repository, with their libraries. A root that another root imports is a library, not an app; a
 * library that only one app uses, directly or through other libraries, is part of that app. A library that several
 * apps use is one of its own. When every root is imported by another, each is its own app. Imports in test files
 * don't count: a test may reach into an app to check a library.
 */
export function appsOf(facts: readonly Fact[], covers: readonly Coverage[]): App[] {
  const roots = appRoots(facts, covers);
  const rootOf = (file: string) => roots.find((root) => file.startsWith(root));
  const importers = new Map<string, Set<string>>();
  for (const fact of facts) {
    if (fact.fact !== "import" || TEST_FILE.test(fact.at.file)) continue;
    const from = rootOf(fact.at.file);
    const to = rootOf(fact.to);
    if (from === undefined || to === undefined || from === to) continue;
    importers.set(to, (importers.get(to) ?? new Set()).add(from));
  }
  const apps = roots.filter((root) => !importers.has(root));
  if (apps.length === 0) return roots.map((root) => ({ root, libraries: [] }));

  const usedBy = (library: string): Set<string> => {
    const found = new Set<string>();
    const seen = new Set<string>();
    const stack = [library];
    for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
      if (seen.has(next)) continue;
      seen.add(next);
      if (!importers.has(next)) found.add(next);
      stack.push(...(importers.get(next) ?? []));
    }
    return found;
  };
  const byApp = new Map<string, App>(apps.map((root) => [root, { root, libraries: [] }]));
  const shared: App[] = [];
  for (const library of roots.filter((root) => importers.has(root))) {
    const users = [...usedBy(library)];
    const app = users.length === 1 && users[0] !== undefined ? byApp.get(users[0]) : undefined;
    if (app === undefined) shared.push({ root: library, libraries: [] });
    else app.libraries.push(library);
  }
  return [...byApp.values(), ...shared].sort((a, b) => (a.root < b.root ? -1 : 1));
}
