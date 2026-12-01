import { execFileSync } from "node:child_process";
import { lstat, readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { Design } from "../design/check.ts";
import { type Located, loadDesign } from "../design/load.ts";
import type { Coverage, Extractor } from "../extract/extractor.ts";
import { fastify } from "../extract/fastify.ts";
import { imports } from "../extract/imports.ts";
import { kysely } from "../extract/kysely.ts";
import { nextjs } from "../extract/nextjs.ts";
import { outbound } from "../extract/outbound.ts";
import { prisma } from "../extract/prisma.ts";
import { type Fact, sortFacts } from "../facts/fact.ts";
import { guardedReader, MAX_FILE_BYTES } from "../files.ts";
import { type Diff, diff } from "./diff.ts";
import { buildScan, type Scan } from "./scan.ts";

/** The extractors that ship with asbuilt. Each reports nothing for code it doesn't recognise. */
export const BUILT_INS: readonly Extractor[] = [nextjs, prisma, fastify, kysely, imports, outbound];

export type Extraction = { files: string[]; facts: Fact[]; covers: Coverage[]; commit?: string };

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
  for (const extractor of extractors) {
    const result = await extractor.extract({ root, files, read });
    for (const fact of result.facts) facts.push({ ...fact, by: fact.by ?? extractor.id });
    covers.push(...result.covers);
  }
  const commit = git(root, ["rev-parse", "--short", "HEAD"]);
  const extraction: Extraction = { files, facts: sortFacts(facts), covers };
  if (commit !== undefined) extraction.commit = commit.trim();
  return extraction;
}

/** Extracts a repository's facts and builds its scan against a design. */
export async function scanRepo(root: string, design: Design, extractors?: readonly Extractor[]): Promise<Scan> {
  const { files, facts, covers, commit } = await extractRepo(root, extractors);
  const scan = buildScan(design, files, facts, covers);
  if (commit !== undefined) scan.commit = commit;
  return scan;
}

export type Checked = { ok: false; problems: Located[] } | { ok: true; design: Design; scan: Scan; diff: Diff };

/**
 * Loads a repository's design and compares its code with it: what a program embedding asbuilt calls. The design is
 * read as untrusted, like the code (`loadDesign`'s `within`). `design`: its folder, from the root; `docs/design` by
 * default.
 */
export async function checkRepo(
  root: string,
  options: { design?: string; extractors?: readonly Extractor[] } = {},
): Promise<Checked> {
  const loaded = await loadDesign(join(root, options.design ?? "docs/design"), { within: root });
  if (!loaded.ok) return loaded;
  const scan = await scanRepo(root, loaded.design, options.extractors);
  return { ok: true, design: loaded.design, scan, diff: diff(loaded.design, scan) };
}

async function listFiles(root: string): Promise<string[]> {
  const listed = git(root, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"]);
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

function git(root: string, args: string[]): string | undefined {
  try {
    // A repository's own config can name programs for git to run (core.fsmonitor); none of them is wanted here.
    return execFileSync("git", ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 1 << 28,
    });
  } catch {
    return undefined;
  }
}
