import { lstat, readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { Design } from "../design/check.ts";
import { type Located, loadDesign } from "../design/load.ts";
import { al } from "../extract/al.ts";
import { azureFunctions } from "../extract/azure-functions.ts";
import { express } from "../extract/express.ts";
import type { Coverage, Extractor } from "../extract/extractor.ts";
import { fastify } from "../extract/fastify.ts";
import { imports } from "../extract/imports.ts";
import { kysely } from "../extract/kysely.ts";
import { mongodb } from "../extract/mongodb.ts";
import { nextjs } from "../extract/nextjs.ts";
import { outbound } from "../extract/outbound.ts";
import { prisma } from "../extract/prisma.ts";
import { ExtractorFailed, programExtractors } from "../extract/program.ts";
import { python } from "../extract/python.ts";
import { pythonAzureFunctions } from "../extract/python-azure-functions.ts";
import { type Fact, sortFacts } from "../facts/fact.ts";
import { guardedReader, MAX_FILE_BYTES } from "../files.ts";
import { tryGit } from "../git.ts";
import { isSourceFile } from "./blind.ts";
import { type Diff, diff } from "./diff.ts";
import { otherRepos, underRepo } from "./repos.ts";
import { buildScan, type Scan } from "./scan.ts";

/** The extractors that ship with asbuilt. Each reports nothing for code it doesn't recognise. */
export const BUILT_INS: readonly Extractor[] = [
  nextjs,
  prisma,
  fastify,
  express,
  azureFunctions,
  pythonAzureFunctions,
  python,
  al,
  kysely,
  mongodb,
  imports,
  outbound,
];

export type Extraction = {
  files: string[];
  facts: Fact[];
  covers: Coverage[];
  warnings: string[];
  lines?: Record<string, number>;
  commit?: string;
};

/**
 * Which extractors run: the given ones (the built-ins by default), and with `programs`, those the design declares.
 * `repos`: the folder each other repo of the design is checked out in, by id (see `checkouts`); a repo without one
 * isn't read, and its services are unchecked.
 */
export type ExtractOptions = {
  extractors?: readonly Extractor[];
  programs?: boolean;
  repos?: Readonly<Record<string, string>>;
};

/**
 * The extractors for a design. The design's programs are the repository's own code, so they run only when asked for;
 * one may not take a built-in extractor's id, which would make its facts look like the built-in's.
 */
export function extractorsFor(design: Design | undefined, options: ExtractOptions = {}): readonly Extractor[] {
  const given = options.extractors ?? BUILT_INS;
  if (options.programs !== true || design === undefined) return given;
  const programs = programExtractors(design);
  for (const program of programs) {
    if (BUILT_INS.some((built) => built.id === program.id)) {
      throw new ExtractorFailed(`Extractor ${program.id}: that id is a built-in extractor's.`);
    }
  }
  return [...given, ...programs];
}

/**
 * Runs the extractors over a repository's files: those git tracks or would track, or every file outside git. Only
 * regular files are read (see `guardedReader`); links and files over the size limit are left out.
 */
export async function extractRepo(root: string, extractors: readonly Extractor[] = BUILT_INS): Promise<Extraction> {
  const guarded = await guardedReader(root);
  const files: string[] = [];
  for (const file of await listFiles(root)) {
    const info = await lstat(join(root, file)).catch(() => undefined);
    if (info?.isFile() === true && info.size <= MAX_FILE_BYTES) files.push(file);
  }
  const cache = new Map<string, Promise<string>>();
  const read = (file: string) => {
    let text = cache.get(file);
    if (text === undefined) {
      text = guarded(file);
      cache.set(file, text);
    }
    return text;
  };
  const facts: Fact[] = [];
  const covers: Coverage[] = [];
  const warnings: string[] = [];
  for (const extractor of extractors) {
    const result = await extractor.extract({ root, files, read });
    for (const fact of result.facts) facts.push({ ...fact, by: fact.by ?? extractor.id });
    for (const cover of result.covers) covers.push({ ...cover, by: cover.by ?? extractor.id });
    warnings.push(...(result.warnings ?? []));
  }
  const lines: Record<string, number> = {};
  for (const file of files) {
    if (!cache.has(file) && !isSourceFile(file)) continue;
    const text = await read(file).catch(() => "");
    lines[file] = text.length === 0 ? 0 : text.split("\n").length;
  }
  const commit = tryGit(root, ["rev-parse", "--short", "HEAD"]);
  const extraction: Extraction = { files, facts: sortFacts(facts), covers, warnings, lines };
  if (commit !== undefined) extraction.commit = commit.trim();
  return extraction;
}

/**
 * Extracts a repository's facts and builds its scan against a design. `options` as for `extractorsFor`; an array is
 * the extractors to run.
 */
export async function scanRepo(
  root: string,
  design: Design,
  options: ExtractOptions | readonly Extractor[] = {},
): Promise<Scan> {
  const chosen: ExtractOptions = isExtractors(options) ? { extractors: options } : options;
  const { files, facts, covers, commit, warnings, absent, lines } = await extractRepos(root, design, chosen);
  const scan = buildScan(design, files, facts, covers, lines);
  if (commit !== undefined) scan.commit = commit;
  if (absent.length > 0) scan.absent = absent;
  if (warnings.length > 0) scan.warnings = warnings;
  return scan;
}

/**
 * Extracts the primary repository and each other repo of the design that has a checkout in `options.repos`, as one
 * tree (see `repos.ts`). The design's programs run in the primary repository only: they are its code. `absent`: the
 * other repos not read.
 */
export async function extractRepos(
  root: string,
  design: Design,
  options: ExtractOptions = {},
): Promise<Extraction & { absent: string[] }> {
  const primary = await extractRepo(root, extractorsFor(design, options));
  const files = [...primary.files];
  const facts = [...primary.facts];
  const covers = [...primary.covers];
  const warnings = [...primary.warnings];
  const lines: Record<string, number> = { ...primary.lines };
  const absent: string[] = [];
  for (const id of otherRepos(design)) {
    const dir = options.repos?.[id];
    if (dir === undefined || !(await isFolder(dir))) {
      absent.push(id);
      if (dir !== undefined) warnings.push(`Repo ${id}: no folder at ${dir}, so its services aren't checked.`);
      continue;
    }
    const other = underRepo(id, await extractRepo(dir, options.extractors ?? BUILT_INS));
    files.push(...other.files);
    facts.push(...other.facts);
    covers.push(...other.covers);
    Object.assign(lines, other.lines);
    warnings.push(...other.warnings.map((warning) => `Repo ${id}: ${warning}`));
  }
  const extraction = { files, facts: sortFacts(facts), covers, warnings, lines, absent };
  return primary.commit === undefined ? extraction : { ...extraction, commit: primary.commit };
}

const isFolder = (dir: string) =>
  lstat(dir).then(
    (info) => info.isDirectory(),
    () => false,
  );

function isExtractors(options: ExtractOptions | readonly Extractor[]): options is readonly Extractor[] {
  return Array.isArray(options);
}

export type Checked = { ok: false; problems: Located[] } | { ok: true; design: Design; scan: Scan; diff: Diff };

/**
 * Loads a repository's design and compares its code with it: what a program embedding asbuilt calls. The design is
 * read as untrusted, like the code (`loadDesign`'s `within`), and the extractor programs it declares run only with
 * `programs: true`. `design`: its folder, from the root; `docs/design` by default. Other repos of the design are read
 * only from the folders `repos` gives, never from the design's own `path`s.
 */
export async function checkRepo(root: string, options: { design?: string } & ExtractOptions = {}): Promise<Checked> {
  const loaded = await loadDesign(join(root, options.design ?? "docs/design"), { within: root });
  if (!loaded.ok) return loaded;
  const scan = await scanRepo(root, loaded.design, options);
  return { ok: true, design: loaded.design, scan, diff: diff(loaded.design, scan) };
}

async function listFiles(root: string): Promise<string[]> {
  const listed = tryGit(root, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"]);
  if (listed !== undefined) return [...new Set(listed.split("\0").filter((file) => file !== ""))].sort();
  const files: string[] = [];
  const visit = async (dir: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) files.push(relative(root, path).split(sep).join("/"));
    }
  };
  await visit(root);
  return files.sort();
}
