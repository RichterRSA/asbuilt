import { readdir, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { type Document, isMap, isNode, isScalar, isSeq, LineCounter, parseDocument } from "yaml";
import type { z } from "zod";
import { guardedReader, NotReadable } from "../files.ts";
import { checkDesign, type Design, type Problem } from "./check.ts";
import { ServiceFile, SystemFile } from "./schema.ts";

/** A problem with the line it is on, when the file could be parsed far enough to know. */
export type Located = Problem & { line?: number };

export type Loaded = { ok: true; design: Design } | { ok: false; problems: Located[] };

type Read = (file: string) => Promise<string>;

/**
 * Reads and checks a design folder (`docs/design/`): `system.yaml` and `services/<id>.yaml`. With `within`, the
 * repository the folder is in, a file is read only if it is a regular file inside it (see `guardedReader`), for a
 * design that comes with untrusted code.
 */
export async function loadDesign(dir: string, options: { within?: string } = {}): Promise<Loaded> {
  let read: Read = (file) => readFile(join(dir, file), "utf8");
  if (options.within !== undefined) {
    const guarded = await guardedReader(options.within);
    const prefix = relative(options.within, dir);
    read = (file) => guarded(join(prefix, file));
  }
  const problems: Located[] = [];
  const system = await readYaml(read, "system.yaml", SystemFile, problems);

  const services: Record<string, ServiceFile> = {};
  for (const name of await yamlFiles(join(dir, "services"), options.within)) {
    const file = await readYaml(read, `services/${name}`, ServiceFile, problems);
    if (file !== undefined) services[name.replace(/\.ya?ml$/, "")] = file;
  }
  if (system === undefined || problems.length > 0) return { ok: false, problems };

  const design = { system, services };
  const checked = checkDesign(design);
  if (checked.length > 0) return { ok: false, problems: await locate(read, checked) };
  return { ok: true, design };
}

/** The YAML files of a folder; none when it is missing, or, with `within`, outside that repository. */
async function yamlFiles(dir: string, within: string | undefined): Promise<string[]> {
  try {
    if (within !== undefined) {
      const inside = relative(await realpath(within), await realpath(dir));
      if (inside.startsWith("..") || isAbsolute(inside)) return [];
    }
    const names = await readdir(dir);
    return names.filter((name) => /\.ya?ml$/.test(name)).sort();
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
}

async function readYaml<S extends z.ZodType>(
  read: Read,
  file: string,
  schema: S,
  problems: Located[],
): Promise<z.output<S> | undefined> {
  let text: string;
  try {
    text = await read(file);
  } catch (error) {
    if (error instanceof NotReadable) {
      problems.push({ file, path: [], message: error.message });
      return undefined;
    }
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
    problems.push({ file, path, message: issueMessage(issue), ...lineOf(doc, lines, path) });
  }
  return undefined;
}

/** Adds line numbers to problems found after parsing, by reading their files again. */
async function locate(read: Read, problems: Problem[]): Promise<Located[]> {
  return Promise.all(
    problems.map(async (problem) => {
      const lines = new LineCounter();
      const doc = parseDocument(await read(problem.file), { lineCounter: lines });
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

/** An issue for people: a bad key names the key and says what a key must be, which zod's own message doesn't. */
function issueMessage(issue: z.core.$ZodIssue): string {
  if (issue.code !== "invalid_key") return issue.message;
  const key = issue.path.at(-1);
  const why = issue.issues.map((inner) => inner.message).join("; ");
  return `The key "${String(key)}": ${why}`;
}
