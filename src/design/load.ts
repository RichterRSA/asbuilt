import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Document, isMap, isNode, isScalar, isSeq, LineCounter, parseDocument } from "yaml";
import type { z } from "zod";
import { checkDesign, type Design, type Problem } from "./check.ts";
import { ServiceFile, SystemFile } from "./schema.ts";

/** A problem with the line it is on, when the file could be parsed far enough to know. */
export type Located = Problem & { line?: number };

export type Loaded = { ok: true; design: Design } | { ok: false; problems: Located[] };

/** Reads and checks a design folder (`docs/design/`): `system.yaml` and `services/<id>.yaml`. */
export async function loadDesign(dir: string): Promise<Loaded> {
  const problems: Located[] = [];
  const system = await readYaml(dir, "system.yaml", SystemFile, problems);

  const services: Record<string, ServiceFile> = {};
  for (const name of await yamlFiles(join(dir, "services"))) {
    const file = await readYaml(dir, `services/${name}`, ServiceFile, problems);
    if (file !== undefined) services[name.replace(/\.ya?ml$/, "")] = file;
  }
  if (system === undefined || problems.length > 0) return { ok: false, problems };

  const design = { system, services };
  const checked = checkDesign(design);
  if (checked.length > 0) return { ok: false, problems: await locate(dir, checked) };
  return { ok: true, design };
}

async function yamlFiles(dir: string): Promise<string[]> {
  try {
    const names = await readdir(dir);
    return names.filter((name) => /\.ya?ml$/.test(name)).sort();
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
}

async function readYaml<S extends z.ZodType>(
  dir: string,
  file: string,
  schema: S,
  problems: Located[],
): Promise<z.output<S> | undefined> {
  let text: string;
  try {
    text = await readFile(join(dir, file), "utf8");
  } catch (error) {
    if (!isMissing(error)) throw error;
    problems.push({ file, path: [], message: `${file} is missing.` });
    return undefined;
  }
  const lines = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lines, uniqueKeys: true });
  if (doc.errors.length > 0) {
    for (const error of doc.errors) {
      problems.push({ file, path: [], message: error.message, line: error.linePos?.[0].line ?? 1 });
    }
    return undefined;
  }
  const parsed = schema.safeParse(doc.toJS());
  if (parsed.success) return parsed.data;
  for (const issue of parsed.error.issues) {
    const path = issue.path.filter((key) => typeof key !== "symbol");
    problems.push({ file, path, message: issue.message, ...lineOf(doc, lines, path) });
  }
  return undefined;
}

/** Adds line numbers to problems found after parsing, by reading their files again. */
async function locate(dir: string, problems: Problem[]): Promise<Located[]> {
  return Promise.all(
    problems.map(async (problem) => {
      const lines = new LineCounter();
      const doc = parseDocument(await readFile(join(dir, problem.file), "utf8"), { lineCounter: lines });
      return { ...problem, ...lineOf(doc, lines, problem.path) };
    }),
  );
}

/** The line of the deepest point along `path` that the document has: a map's key, a list's item, or the document. */
function lineOf(doc: Document, lines: LineCounter, path: (string | number)[]) {
  for (let depth = path.length; depth >= 1; depth--) {
    const parent = depth === 1 ? doc.contents : doc.getIn(path.slice(0, depth - 1), true);
    const step = path[depth - 1];
    let node: unknown;
    if (isMap(parent)) node = parent.items.find((pair) => isScalar(pair.key) && pair.key.value === step)?.key;
    else if (isSeq(parent) && typeof step === "number") node = parent.items[step];
    const offset = isNode(node) ? node.range?.[0] : undefined;
    if (offset !== undefined) return { line: lines.linePos(offset).line };
  }
  return { line: 1 };
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
