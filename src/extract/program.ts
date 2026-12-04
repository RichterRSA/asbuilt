import { spawn } from "node:child_process";
import type { Design } from "../design/check.ts";
import type { ExtractorProgram } from "../design/schema.ts";
import { COVERAGE_KINDS, FACT_KINDS, FACTS_PROTOCOL, Fact, type FactKind } from "../facts/fact.ts";
import type { Coverage, Extracted, Extractor, Store } from "./extractor.ts";

/** Thrown when an extractor program can't be started, exits non-zero or writes something that isn't the protocol. */
export class ExtractorFailed extends Error {}

/** Output past this size fails the extractor: no repository's facts come near it. */
const MAX_OUTPUT_BYTES = 1 << 28;

/**
 * The extractor programs a design declares (`extractors` in system.yaml), as extractors. Running one runs the
 * repository's own code, so callers reading an untrusted repository leave them out.
 */
export function programExtractors(design: Design): Extractor[] {
  const repo =
    Object.entries(design.system.repos ?? {}).find(([, r]) => r.primary === true)?.[0] ?? design.system.system;
  return Object.entries(design.system.extractors ?? {}).map(([id, program]) => programExtractor(id, program, repo));
}

/** An extractor that runs a program speaking the facts protocol (see spec/facts.md). */
export function programExtractor(id: string, program: ExtractorProgram, repo: string): Extractor {
  return {
    id,
    extract: async ({ root, files }) => {
      const input = { protocol: FACTS_PROTOCOL, root, repo, files, options: program.options ?? {} };
      const output = await run(id, program.run, root, `${JSON.stringify(input)}\n`);
      return parseOutput(id, output, new Set(files));
    },
  };
}

function run(id: string, argv: string[], cwd: string, input: string): Promise<string> {
  const [command = "", ...args] = argv;
  // What ran, for people: the design's `run`, in the folder it ran in.
  const shown = `ran ${JSON.stringify(argv)} in ${cwd}`;
  return new Promise((resolve, reject) => {
    // Standard error is a log for people, so it goes where ours does.
    const child = spawn(command, args, { cwd, stdio: ["pipe", "pipe", "inherit"], shell: false });
    const chunks: Buffer[] = [];
    let size = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT_BYTES) {
        child.kill();
        reject(new ExtractorFailed(`Extractor ${id} wrote more than ${MAX_OUTPUT_BYTES} bytes.`));
      } else chunks.push(chunk);
    });
    child.on("error", (error) =>
      reject(new ExtractorFailed(`Extractor ${id} didn't start (${shown}): ${error.message}`)),
    );
    child.on("close", (code, signal) => {
      if (code === 0) resolve(Buffer.concat(chunks).toString("utf8"));
      else reject(new ExtractorFailed(`Extractor ${id} exited with ${code ?? signal ?? "nothing"} (${shown}).`));
    });
    // A program that exits without reading its input is fine; the broken pipe isn't an error of ours.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

/** Reads a program's JSON Lines: facts and coverage. Kinds this core doesn't know are skipped with a warning. */
export function parseOutput(id: string, output: string, files: ReadonlySet<string>): Extracted {
  const facts: Fact[] = [];
  const covers: Coverage[] = [];
  const warnings: string[] = [];
  const fail = (line: number, message: string) => new ExtractorFailed(`Extractor ${id}, line ${line}: ${message}`);
  output.split("\n").forEach((text, index) => {
    const line = index + 1;
    if (text.trim() === "") return;
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw fail(line, "not JSON.");
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw fail(line, "not an object.");
    if ("covers" in value) {
      const cover = coverage(value.covers);
      if (cover === undefined) throw fail(line, 'a coverage line is {"covers":{"kind","root","store"?}}.');
      if (isCoverageKind(cover.kind)) covers.push({ ...cover, kind: cover.kind });
      else warnings.push(`Extractor ${id} covers a kind of fact asbuilt doesn't know: ${cover.kind}.`);
      return;
    }
    if (!("fact" in value)) throw fail(line, "neither a fact nor a coverage line.");
    if (typeof value.fact === "string" && !isKind(value.fact)) {
      warnings.push(`Extractor ${id} reports a kind of fact asbuilt doesn't know: ${value.fact}.`);
      return;
    }
    const parsed = Fact.safeParse(value);
    if (!parsed.success) throw fail(line, parsed.error.issues.map((issue) => issue.message).join("; "));
    if (!files.has(parsed.data.at.file))
      throw fail(line, `${parsed.data.at.file} isn't one of the files it was given.`);
    facts.push({ ...parsed.data, by: id });
  });
  return { facts, covers: sortCovers(covers), warnings };
}

function coverage(value: unknown): { kind: string; root: string; store?: Store } | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  if (!("kind" in value) || typeof value.kind !== "string") return undefined;
  if (!("root" in value) || typeof value.root !== "string") return undefined;
  // A root is a folder: `web` and `web/` are the same, and `web` mustn't cover `website/`.
  const root = value.root === "" || value.root.endsWith("/") ? value.root : `${value.root}/`;
  if (!("store" in value) || value.store === undefined) return { kind: value.kind, root };
  const store = value.store;
  if (typeof store !== "object" || store === null) return undefined;
  if ("package" in store && typeof store.package === "string")
    return { kind: value.kind, root, store: { package: store.package } };
  if ("env" in store && typeof store.env === "string") return { kind: value.kind, root, store: { env: store.env } };
  return undefined;
}

function isKind(kind: string): kind is FactKind {
  return (FACT_KINDS as readonly string[]).includes(kind);
}

function isCoverageKind(kind: string): kind is FactKind {
  return (COVERAGE_KINDS as readonly string[]).includes(kind);
}

function sortCovers(covers: Coverage[]): Coverage[] {
  const unique = new Map(covers.map((cover) => [JSON.stringify(cover), cover] as const));
  return [...unique.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, cover]) => cover);
}
