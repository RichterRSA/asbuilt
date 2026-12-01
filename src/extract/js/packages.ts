import { posix } from "node:path";
import { z } from "zod";
import type { ExtractInput } from "../extractor.ts";

const PackageJson = z.object({
  name: z.string().optional(),
  dependencies: z.record(z.string(), z.unknown()).optional(),
  devDependencies: z.record(z.string(), z.unknown()).optional(),
  peerDependencies: z.record(z.string(), z.unknown()).optional(),
});

/** A package of the repository: its folder (with a trailing `/`, or `""` for the root), name and dependencies. */
export type RepoPackage = { dir: string; name?: string; dependencies: Set<string> };

/** Every `package.json` outside `node_modules`, read. One that isn't valid JSON is left out. */
export async function repoPackages(input: ExtractInput): Promise<RepoPackage[]> {
  const found: RepoPackage[] = [];
  for (const file of input.files) {
    if (posix.basename(file) !== "package.json" || file.includes("node_modules/")) continue;
    let json: unknown;
    try {
      json = JSON.parse(await input.read(file));
    } catch {
      continue;
    }
    const parsed = PackageJson.safeParse(json);
    if (!parsed.success) continue;
    const { name, dependencies = {}, devDependencies = {}, peerDependencies = {} } = parsed.data;
    const dir = posix.dirname(file) === "." ? "" : `${posix.dirname(file)}/`;
    const pkg: RepoPackage = {
      dir,
      dependencies: new Set([
        ...Object.keys(dependencies),
        ...Object.keys(devDependencies),
        ...Object.keys(peerDependencies),
      ]),
    };
    if (name !== undefined) pkg.name = name;
    found.push(pkg);
  }
  return found.sort((a, b) => (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0));
}

/** The folders of the packages that depend on `name`. */
export async function dependents(input: ExtractInput, name: string): Promise<string[]> {
  return (await repoPackages(input)).filter((pkg) => pkg.dependencies.has(name)).map((pkg) => pkg.dir);
}

/** The files under `dir` a JavaScript extractor reads: no `node_modules`, and none of another package nested inside. */
export function filesOf(input: ExtractInput, dir: string, nested: readonly string[] = []): string[] {
  const inner = nested.filter((other) => other !== dir && other.startsWith(dir));
  return input.files.filter(
    (file) => file.startsWith(dir) && !file.includes("node_modules/") && !inner.some((other) => file.startsWith(other)),
  );
}

/**
 * The folders a JavaScript extractor can say it looked through: each package's. The repository's own root package
 * counts only when it is the only one: in a monorepo, the root holds tooling, and its folder is everyone's, including
 * code in other languages that no JavaScript extractor reads.
 */
export function coveredRoots(packages: readonly RepoPackage[]): string[] {
  const dirs = packages.map((pkg) => pkg.dir);
  return dirs.length > 1 ? dirs.filter((dir) => dir !== "") : dirs;
}
