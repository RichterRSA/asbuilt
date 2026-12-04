import { posix } from "node:path";
import { z } from "zod";
import type { ExtractInput } from "../extractor.ts";

const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

/**
 * A package's path aliases, from `compilerOptions.paths`, longest prefix first. A key with `*` (`~/*`) matches any
 * specifier between its prefix and suffix, and `*` in each target, a path in the repository, stands for what it
 * matched; a key without one matches only itself.
 */
export type Aliases = readonly Alias[];
type Alias = { prefix: string; suffix: string; wildcard: boolean; targets: readonly string[] };

/**
 * The file an import in `from` names, the way TypeScript and bundlers find it: as written, by extension, or as a
 * folder index. A relative specifier is read from `from`'s folder; any other through the aliases, when one matches.
 * Undefined for a package, or a file that isn't among `known`.
 */
export function resolveImport(
  from: string,
  specifier: string,
  known: ReadonlySet<string>,
  aliases: Aliases = [],
): string | undefined {
  const clean = specifier.split(/[?#]/)[0] ?? specifier;
  if (clean.startsWith(".")) return fileAt(posix.join(posix.dirname(from), clean), known);
  for (const alias of aliases) {
    const matched = matchOf(alias, clean);
    if (matched === undefined) continue;
    for (const target of alias.targets) {
      const found = fileAt(target.replace("*", matched), known);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/**
 * Whether a specifier names a path through one of the aliases, rather than a package: an alias with a prefix (`~/*`,
 * `@/*`, `@log`) matches it. A bare `*`, which every specifier matches, says only where to look first.
 */
export function isAliased(specifier: string, aliases: Aliases): boolean {
  return aliases.some((alias) => (alias.prefix !== "" || !alias.wildcard) && matchOf(alias, specifier) !== undefined);
}

/** What a specifier matches of an alias's `*`: `""` for an exact key; undefined when it doesn't match. */
function matchOf(alias: Alias, specifier: string): string | undefined {
  if (!alias.wildcard) return specifier === alias.prefix ? "" : undefined;
  const { prefix, suffix } = alias;
  if (specifier.length < prefix.length + suffix.length) return undefined;
  if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) return undefined;
  return specifier.slice(prefix.length, specifier.length - suffix.length);
}

function fileAt(path: string, known: ReadonlySet<string>): string | undefined {
  if (path.startsWith("../")) return undefined;
  if (known.has(path)) return path;
  const stem = path.replace(/\.(?:[cm]?js|jsx)$/, "");
  for (const extension of EXTENSIONS) if (known.has(`${stem}${extension}`)) return `${stem}${extension}`;
  for (const extension of EXTENSIONS) if (known.has(`${path}/index${extension}`)) return `${path}/index${extension}`;
  return undefined;
}

const Config = z.object({
  extends: z.unknown().optional(),
  references: z.array(z.object({ path: z.string() })).optional(),
  compilerOptions: z
    .object({ baseUrl: z.string().optional(), paths: z.record(z.string(), z.array(z.string())).optional() })
    .optional(),
});

/**
 * The aliases of the package in `dir` (`""` for the root): `compilerOptions.paths` of its `tsconfig.json`, else its
 * `jsconfig.json`, or of a file either extends or references by a relative path. A config with `baseUrl` and no `paths`
 * adds a catch-all `*` alias under `baseUrl`. A key without `*` matches only itself.
 */
export async function readAliases(input: ExtractInput, dir: string): Promise<Aliases> {
  const files = new Set(input.files);
  const config = [`${dir}tsconfig.json`, `${dir}jsconfig.json`].find((file) => files.has(file));
  if (config === undefined) return [];
  const aliases = await readConfigAliases(input, files, config, 0, new Set());
  return [...aliases].sort((a, b) => b.prefix.length - a.prefix.length);
}

async function readConfigAliases(
  input: ExtractInput,
  files: ReadonlySet<string>,
  config: string,
  depth: number,
  seen: Set<string>,
): Promise<Alias[]> {
  if (depth >= 8 || seen.has(config)) return [];
  seen.add(config);
  const parsed = Config.safeParse(parseJsonc(await input.read(config)));
  if (!parsed.success) return [];
  const { paths, baseUrl } = parsed.data.compilerOptions ?? {};
  const folder = posix.dirname(config);
  const base = posix.join(folder, baseUrl ?? ".");
  if (paths !== undefined) return [...aliasesOf(paths, base)];

  const collected: Alias[] = [];
  const next = parsed.data.extends;
  if (typeof next === "string" && next.startsWith(".")) {
    const path = posix.join(folder, next);
    const target = [path, `${path}.json`].find((file) => files.has(file));
    if (target !== undefined) collected.push(...(await readConfigAliases(input, files, target, depth + 1, seen)));
  }
  for (const ref of parsed.data.references ?? []) {
    const path = posix.join(folder, ref.path);
    const target = [path, `${path}.json`, posix.join(path, "tsconfig.json")].find((file) => files.has(file));
    if (target !== undefined) collected.push(...(await readConfigAliases(input, files, target, depth + 1, seen)));
  }
  if (baseUrl !== undefined) {
    collected.push({ prefix: "", suffix: "", wildcard: true, targets: [posix.join(base, "*")] });
  }
  return collected;
}

function aliasesOf(paths: Record<string, string[]>, base: string): Aliases {
  const aliases = Object.entries(paths).map(([key, targets]): Alias => {
    const star = key.indexOf("*");
    return {
      prefix: star === -1 ? key : key.slice(0, star),
      suffix: star === -1 ? "" : key.slice(star + 1),
      wildcard: star !== -1,
      targets: targets.map((target) => posix.join(base, target)),
    };
  });
  return aliases.sort((a, b) => b.prefix.length - a.prefix.length);
}

/** JSON with comments and trailing commas, as `tsconfig.json` is written; undefined when it isn't that either. */
export function parseJsonc(text: string): unknown {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      const end = stringEnd(text, i);
      out += text.slice(i, end);
      i = end - 1;
    } else if (char === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (char === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? text.length : end + 1;
    } else {
      out += char;
    }
  }
  try {
    return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
  } catch {
    return undefined;
  }
}

function stringEnd(text: string, start: number): number {
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === '"') return i + 1;
  }
  return text.length;
}
