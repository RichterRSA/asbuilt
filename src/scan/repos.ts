import { resolve } from "node:path";
import type { Design } from "../design/check.ts";
import type { Coverage } from "../extract/extractor.ts";
import type { Fact } from "../facts/fact.ts";

/**
 * A scan of several repos reads them as one tree: the primary repo's files at their paths, and each other repo's under
 * `<id>:`, so `billing:src/app.ts` is `src/app.ts` of the repo `billing`. A service's globs are matched against the
 * paths of its own repo's files.
 */

/** The primary repo's id: the one holding the design, or undefined when the design names no repos. */
export function primaryRepo(design: Design): string | undefined {
  return Object.entries(design.system.repos ?? {}).find(([, repo]) => repo.primary === true)?.[0];
}

/** The repos besides the primary one whose code is scanned: every other repo without `scan: false`. */
export function otherRepos(design: Design): string[] {
  const primary = primaryRepo(design);
  return Object.entries(design.system.repos ?? {})
    .filter(([id, repo]) => id !== primary && repo.scan !== false)
    .map(([id]) => id)
    .sort();
}

/** The repo a service's files are in, as the scan names it: undefined for the primary repo. */
export function repoOfService(design: Design, service: string): string | undefined {
  const repo = design.system.services[service]?.repo;
  return repo === undefined || repo === primaryRepo(design) ? undefined : repo;
}

export type InRepo = { repo: string | undefined; path: string };

/** Splits a scanned file into its repo (undefined for the primary) and its path there. */
export function repoSplitter(design: Design): (file: string) => InRepo {
  const others = new Set(otherRepos(design));
  return (file) => {
    const colon = file.indexOf(":");
    const repo = colon > 0 ? file.slice(0, colon) : undefined;
    return repo !== undefined && others.has(repo)
      ? { repo, path: file.slice(colon + 1) }
      : { repo: undefined, path: file };
  };
}

/** Whether a file is under a coverage's root, in the same repo. */
export function covered(split: (file: string) => InRepo, cover: Coverage, file: string): boolean {
  const root = split(cover.root);
  const at = split(file);
  return root.repo === at.repo && at.path.startsWith(root.path);
}

/** A repo's extraction as part of a scan of several: its files, facts and coverage under `<id>:`. */
export function underRepo<
  T extends { files: string[]; facts: Fact[]; covers: Coverage[]; lines?: Record<string, number> },
>(id: string, found: T): T {
  const under = (path: string) => `${id}:${path}`;
  const movedLines =
    found.lines === undefined
      ? undefined
      : Object.fromEntries(Object.entries(found.lines).map(([file, count]) => [under(file), count]));
  return {
    ...found,
    files: found.files.map(under),
    facts: found.facts.map((fact) => {
      const moved = { ...fact, at: { ...fact.at, file: under(fact.at.file) } };
      return moved.fact === "import" ? { ...moved, to: under(moved.to) } : moved;
    }),
    covers: found.covers.map((cover) => ({ ...cover, root: under(cover.root) })),
    ...(movedLines !== undefined ? { lines: movedLines } : {}),
  };
}

/**
 * Where each other repo is checked out: the folder given for it, else its `path` from the primary repo's root. A repo
 * with neither isn't read. Only a trusted design's paths are followed: `checkRepo` takes the folders it is given.
 */
export function checkouts(
  root: string,
  design: Design,
  given: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const dirs: Record<string, string> = {};
  for (const id of otherRepos(design)) {
    const path = given[id] ?? design.system.repos?.[id]?.path;
    if (path !== undefined) dirs[id] = given[id] === undefined ? resolve(root, path) : path;
  }
  return dirs;
}
