import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { repoPackages } from "../extract/js/packages.ts";
import { child, isNode, JS_FILE, type Node, nameOf, type Parsed, parse, stringOf, walk } from "../extract/js/parse.ts";
import { type Aliases, readAliases, resolveImport } from "../extract/js/resolve.ts";
import type { Fact } from "../facts/fact.ts";

export type ReachableSpan = { file: string; startLine: number; endLine: number };

export type FnInfo = { startLine: number; endLine: number; refs: Set<string>; node: Node };
export type ImportRef = { file: string; exportedName: string };
export type FileInfo = {
  parsed: Parsed;
  functions: Map<string, FnInfo>;
  imports: Map<string, ImportRef>;
  reexports: Map<string, ImportRef>;
};

export type SymbolTracer = {
  reachableSpans: (
    entryFile: string,
    handlerName: string | undefined,
    startLine: number,
    endLine: number | undefined,
    skipFiles?: ReadonlySet<string>,
  ) => ReachableSpan[];
  getFileInfo: (file: string) => FileInfo | undefined;
  findEntryFn: (
    file: string,
    handlerName: string | undefined,
    startLine: number,
    endLine: number | undefined,
  ) => string | undefined;
  callerSummary?: (file: string, fnName: string) => { callers: number; via: string[] };
};

const MAX_LINE = 1_000_000;

/** Builds a symbol-level call-graph tracer over the JS/TS files touched by `facts`. */
export async function buildSymbolTracer(
  root: string,
  files: readonly string[],
  facts: readonly Fact[],
): Promise<SymbolTracer> {
  const read = (file: string) => readFile(join(root, file), "utf8");
  const input = { root, files: [...files], read };
  const packages = await repoPackages(input);
  const dirs = packages.map((p) => p.dir).sort((a, b) => b.length - a.length);
  const aliasesByDir = new Map<string, Aliases>();
  for (const dir of dirs) aliasesByDir.set(dir, await readAliases(input, dir));

  const known = new Set(files);
  const candidates = new Set<string>();
  for (const f of facts) {
    if (JS_FILE.test(f.at.file)) candidates.add(f.at.file);
    if (f.fact === "import" && JS_FILE.test(f.to)) candidates.add(f.to);
  }

  const fileInfos = new Map<string, FileInfo>();
  for (const file of candidates) {
    if (file.includes("node_modules/") || file.endsWith(".d.ts")) continue;
    const text = await read(file).catch(() => "");
    if (text === "") continue;
    const dir = dirs.find((d) => file.startsWith(d));
    const aliases = (dir === undefined ? undefined : aliasesByDir.get(dir)) ?? [];
    fileInfos.set(file, analyzeFile(parse(file, text), known, aliases));
  }

  return {
    reachableSpans(entryFile, handlerName, startLine, endLine, skipFiles) {
      return traceReachable(fileInfos, entryFile, handlerName, startLine, endLine, skipFiles);
    },
    getFileInfo(file) {
      return fileInfos.get(file);
    },
    findEntryFn(file, handlerName, startLine, endLine) {
      const info = fileInfos.get(file);
      return info === undefined ? undefined : findEntryFn(info, handlerName, startLine, endLine);
    },
    callerSummary(file, fnName) {
      return summarizeCallers(fileInfos, file, fnName);
    },
  };
}

function summarizeCallers(
  fileInfos: ReadonlyMap<string, FileInfo>,
  targetFile: string,
  targetFn: string,
): { callers: number; via: string[] } {
  const direct = (file: string, fnName: string): { file: string; fn: string }[] => {
    const out: { file: string; fn: string }[] = [];
    for (const [callerFile, info] of fileInfos) {
      const localNames = new Set<string>();
      if (callerFile === file) localNames.add(fnName);
      for (const [local, imp] of info.imports) {
        if (imp.file === file && (imp.exportedName === fnName || imp.exportedName === "default")) {
          localNames.add(local);
        }
      }
      if (localNames.size === 0) continue;
      for (const [callerFn, fnInfo] of info.functions) {
        if (callerFile === file && callerFn === fnName) continue;
        for (const name of localNames) {
          if (fnInfo.refs.has(name)) {
            out.push({ file: callerFile, fn: callerFn });
            break;
          }
        }
      }
    }
    return out;
  };
  const seen = new Set<string>([`${targetFile}\u0000${targetFn}`]);
  const hop1 = direct(targetFile, targetFn);
  const via: string[] = [];
  const queue: { file: string; fn: string; depth: number }[] = [];
  for (const c of hop1) {
    const k = `${c.file}\u0000${c.fn}`;
    if (seen.has(k)) continue;
    seen.add(k);
    if (via.length < 4 && !via.includes(c.fn)) via.push(c.fn);
    queue.push({ ...c, depth: 1 });
  }
  let total = hop1.length;
  for (const cur of queue) {
    if (cur.depth >= 2) continue;
    for (const c of direct(cur.file, cur.fn)) {
      const k = `${c.file}\u0000${c.fn}`;
      if (seen.has(k)) continue;
      seen.add(k);
      total++;
    }
  }
  return { callers: total, via };
}

function analyzeFile(parsed: Parsed, known: ReadonlySet<string>, aliases: Aliases): FileInfo {
  const functions = new Map<string, FnInfo>();
  const imports = new Map<string, ImportRef>();
  const reexports = new Map<string, ImportRef>();

  for (const stmt of parsed.result.program.body) {
    if (!isNode(stmt)) continue;
    if (stmt.type === "ImportDeclaration") {
      const source = stringOf(child(stmt, "source"));
      const target = source === undefined ? undefined : resolveImport(parsed.file, source, known, aliases);
      if (target === undefined || !Array.isArray(stmt.specifiers)) continue;
      for (const spec of stmt.specifiers) {
        if (!isNode(spec)) continue;
        const local = nameOf(child(spec, "local"));
        if (local === undefined) continue;
        if (spec.type === "ImportDefaultSpecifier") {
          imports.set(local, { file: target, exportedName: "default" });
        } else if (spec.type === "ImportSpecifier") {
          const imp = nameOf(child(spec, "imported")) ?? local;
          imports.set(local, { file: target, exportedName: imp });
        }
      }
      continue;
    }

    if (stmt.type === "ExportNamedDeclaration") {
      const source = stringOf(child(stmt, "source"));
      if (source !== undefined) {
        const target = resolveImport(parsed.file, source, known, aliases);
        if (target !== undefined && Array.isArray(stmt.specifiers)) {
          for (const spec of stmt.specifiers) {
            if (!isNode(spec)) continue;
            const exp = nameOf(child(spec, "exported"));
            const loc = nameOf(child(spec, "local")) ?? exp;
            if (exp !== undefined && loc !== undefined) reexports.set(exp, { file: target, exportedName: loc });
          }
        }
        continue;
      }
      if (isNode(stmt.declaration)) recordDecl(stmt.declaration, parsed, functions);
      continue;
    }

    if (stmt.type === "ExportDefaultDeclaration") {
      const decl = child(stmt, "declaration");
      if (decl !== undefined) {
        const info: FnInfo = {
          startLine: parsed.line(decl.start),
          endLine: parsed.line(decl.end),
          refs: collectRefs(decl),
          node: decl,
        };
        functions.set("default", info);
        const name = nameOf(child(decl, "id"));
        if (name !== undefined) functions.set(name, info);
      }
      continue;
    }

    recordDecl(stmt, parsed, functions);
  }

  return { parsed, functions, imports, reexports };
}

function recordDecl(stmt: Node, parsed: Parsed, functions: Map<string, FnInfo>): void {
  if (stmt.type === "FunctionDeclaration") {
    const name = nameOf(child(stmt, "id"));
    if (name !== undefined) {
      functions.set(name, {
        startLine: parsed.line(stmt.start),
        endLine: parsed.line(stmt.end),
        refs: collectRefs(stmt),
        node: stmt,
      });
    }
  } else if (stmt.type === "VariableDeclaration" && Array.isArray(stmt.declarations)) {
    for (const d of stmt.declarations) {
      if (!isNode(d)) continue;
      const name = nameOf(child(d, "id"));
      const init = child(d, "init");
      if (name !== undefined && init !== undefined) {
        functions.set(name, {
          startLine: parsed.line(d.start),
          endLine: parsed.line(d.end),
          refs: collectRefs(init),
          node: init,
        });
      }
    }
  }
}

function collectRefs(root: Node): Set<string> {
  const refs = new Set<string>();
  walk(root, (node) => {
    if (node.type === "Identifier" && typeof node.name === "string") refs.add(node.name);
  });
  return refs;
}

function traceReachable(
  fileInfos: ReadonlyMap<string, FileInfo>,
  entryFile: string,
  handlerName: string | undefined,
  startLine: number,
  endLine: number | undefined,
  skipFiles?: ReadonlySet<string>,
): ReachableSpan[] {
  const entryInfo = fileInfos.get(entryFile);
  // A file this tracer can't read (not JS or TS): the handler's own lines where the fact says where it ends.
  if (entryInfo === undefined) {
    return [{ file: entryFile, startLine: endLine === undefined ? 1 : startLine, endLine: endLine ?? MAX_LINE }];
  }

  const entryFn = findEntryFn(entryInfo, handlerName, startLine, endLine);
  const spans: ReachableSpan[] = [];
  const seenKey = new Set<string>();
  const queue: { file: string; fnName: string | undefined; depth: number }[] = [];

  if (entryFn !== undefined) {
    queue.push({ file: entryFile, fnName: entryFn, depth: 0 });
  } else {
    // Fallback for pages or files without a matched function: seed from all file imports & keep entry span.
    spans.push({ file: entryFile, startLine: 1, endLine: MAX_LINE });
    for (const imp of entryInfo.imports.values()) {
      queue.push({ file: imp.file, fnName: imp.exportedName, depth: 1 });
    }
  }

  let head = 0;
  while (head < queue.length && spans.length < 60) {
    const cur = queue[head++];
    if (cur === undefined || cur.depth > 8) continue;
    if (cur.file !== entryFile && skipFiles?.has(cur.file) === true) continue;
    const key = `${cur.file}\u0000${cur.fnName ?? "*"}`;
    if (seenKey.has(key)) continue;
    seenKey.add(key);

    const info = fileInfos.get(cur.file);
    if (info === undefined) {
      spans.push({ file: cur.file, startLine: 1, endLine: MAX_LINE });
      continue;
    }

    if (cur.fnName !== undefined) {
      const reexp = info.reexports.get(cur.fnName);
      if (reexp !== undefined) {
        queue.push({ file: reexp.file, fnName: reexp.exportedName, depth: cur.depth });
        continue;
      }
      const fn = info.functions.get(cur.fnName);
      if (fn !== undefined) {
        spans.push({ file: cur.file, startLine: fn.startLine, endLine: fn.endLine });
        for (const ref of fn.refs) {
          if (info.functions.has(ref)) queue.push({ file: cur.file, fnName: ref, depth: cur.depth + 1 });
          const imp = info.imports.get(ref);
          if (imp !== undefined) queue.push({ file: imp.file, fnName: imp.exportedName, depth: cur.depth + 1 });
        }
        continue;
      }
    }

    spans.push({ file: cur.file, startLine: 1, endLine: MAX_LINE });
    for (const imp of info.imports.values()) {
      queue.push({ file: imp.file, fnName: imp.exportedName, depth: cur.depth + 1 });
    }
  }

  return spans;
}

function findEntryFn(
  info: FileInfo,
  handlerName: string | undefined,
  startLine: number,
  endLine: number | undefined,
): string | undefined {
  if (handlerName !== undefined && info.functions.has(handlerName)) return handlerName;
  if (endLine !== undefined) {
    for (const [name, fn] of info.functions) {
      if (startLine >= fn.startLine && startLine <= fn.endLine) return name;
    }
  }
  return undefined;
}
