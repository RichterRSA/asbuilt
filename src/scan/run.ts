import { execFileSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { Design } from "../design/check.ts";
import type { Coverage, Extractor } from "../extract/extractor.ts";
import { fastify } from "../extract/fastify.ts";
import { imports } from "../extract/imports.ts";
import { kysely } from "../extract/kysely.ts";
import { nextjs } from "../extract/nextjs.ts";
import { outbound } from "../extract/outbound.ts";
import { prisma } from "../extract/prisma.ts";
import { type Fact, sortFacts } from "../facts/fact.ts";
import { buildScan, type Scan } from "./scan.ts";

/** The extractors that ship with asbuilt. Each reports nothing for code it doesn't recognise. */
export const BUILT_INS: readonly Extractor[] = [nextjs, prisma, fastify, kysely, imports, outbound];

export type Extraction = { files: string[]; facts: Fact[]; covers: Coverage[]; commit?: string };

/** Runs the extractors over a repository's files: those git tracks or would track, or every file outside git. */
export async function extractRepo(root: string, extractors: readonly Extractor[] = BUILT_INS): Promise<Extraction> {
  const files = await listFiles(root);
  const cache = new Map<string, Promise<string>>();
  const read = (file: string) => {
    let text = cache.get(file);
    if (text === undefined) {
      text = readFile(join(root, file), "utf8");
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
    return execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 1 << 28,
    });
  } catch {
    return undefined;
  }
}
