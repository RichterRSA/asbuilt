import { posix } from "node:path";
import type { Design } from "../design/check.ts";
import type { Coverage } from "../extract/extractor.ts";
import type { Fact } from "../facts/fact.ts";
import { collectUnreadCalls, collectUnresolvedImports } from "./blind-report.ts";
import type { Place } from "./place.ts";
import { covered, type InRepo } from "./repos.ts";

export type BlindRoot = { file: string; files: number; lines: number };
export type BlindLanguage = { language: string; files: number; lines: number };

export type BlindCall = {
  kind: string;
  file: string;
  line: number;
  detail: string;
  reason?: string;
  fn?: string;
  param?: string;
  callers?: number;
  via?: string[];
};

export type BlindImports = { count: number; examples: string[] };

export type ServiceBlind = {
  lines: number;
  reachableLines: number;
  coverage: number;
  roots?: BlindRoot[];
  unreadCode?: BlindLanguage[];
  unreadCalls?: BlindCall[];
  unresolvedImports?: BlindImports;
};

export const SOURCE_LANGUAGES: Readonly<Record<string, string>> = {
  ".ts": "TypeScript",
  ".tsx": "TypeScript",
  ".mts": "TypeScript",
  ".cts": "TypeScript",
  ".js": "JavaScript",
  ".jsx": "JavaScript",
  ".mjs": "JavaScript",
  ".cjs": "JavaScript",
  ".py": "Python",
  ".al": "AL",
  ".rs": "Rust",
  ".go": "Go",
  ".cs": "C#",
  ".java": "Java",
  ".kt": "Kotlin",
  ".kts": "Kotlin",
  ".rb": "Ruby",
  ".php": "PHP",
  ".swift": "Swift",
  ".c": "C",
  ".h": "C",
  ".cc": "C++",
  ".cpp": "C++",
  ".hpp": "C++",
  ".scala": "Scala",
  ".ex": "Elixir",
  ".exs": "Elixir",
  ".vue": "Vue",
  ".svelte": "Svelte",
  ".astro": "Astro",
  ".dart": "Dart",
  ".zig": "Zig",
  ".lua": "Lua",
  ".proto": "Protobuf",
  ".graphql": "GraphQL",
  ".gql": "GraphQL",
};

const JS_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
const BUILTIN_IDS = new Set([
  "nextjs",
  "prisma",
  "fastify",
  "express",
  "azure-functions",
  "python-azure-functions",
  "python",
  "al",
  "kysely",
  "mongodb",
  "imports",
  "outbound",
]);
const ENTRY_KINDS = new Set(["route", "schedule", "subscribe", "action"]);
const COVER_READ_KINDS = new Set(["import", "route", "action", "schedule", "subscribe", "data"]);

export function isTestOrGenerated(file: string): boolean {
  return (
    /(?:^|\/)(?:__tests__|__mocks__|testing)\//.test(file) ||
    /\.(?:test|spec)\.[^/]+$/i.test(file) ||
    /\.d\.ts$/i.test(file) ||
    /_test\.go$/i.test(file) ||
    /(?:^|\/)test_[^/]+\.py$/i.test(file) ||
    /_test\.py$/i.test(file)
  );
}

export function isSourceFile(file: string): boolean {
  return Object.hasOwn(SOURCE_LANGUAGES, posix.extname(file).toLowerCase());
}

/**
 * Computes per-service blind-spot diagnostics from placed files, facts, coverage, and line counts:
 * unexplained start roots, unread source-code languages, dropped (`unread`) calls, and unresolved imports.
 */
export function analyzeBlindSpots(
  design: Design,
  files: readonly string[],
  facts: readonly Fact[],
  covers: readonly Coverage[],
  lines: Readonly<Record<string, number>> | undefined,
  place: (file: string) => Place | undefined,
  split: (file: string) => InRepo,
): Record<string, ServiceBlind> {
  const result: Record<string, ServiceBlind> = {};
  const serviceFiles = new Map<string, string[]>();
  const serviceFacts = new Map<string, Fact[]>();

  for (const file of files) {
    if (isTestOrGenerated(file)) continue;
    const where = place(file);
    if (where === undefined) continue;
    const list = serviceFiles.get(where.service) ?? [];
    list.push(file);
    serviceFiles.set(where.service, list);
  }
  const importedServices = new Set<string>();
  for (const fact of facts) {
    const where = place(fact.at.file);
    if (where === undefined) continue;
    const list = serviceFacts.get(where.service) ?? [];
    list.push(fact);
    serviceFacts.set(where.service, list);
    if (fact.fact === "import") {
      const target = place(fact.to);
      if (target !== undefined && target.service !== where.service) {
        importedServices.add(target.service);
      }
    }
  }

  for (const [id, svc] of Object.entries(design.system.services)) {
    const svcFiles = serviceFiles.get(id) ?? [];
    const svcFacts = serviceFacts.get(id) ?? [];
    const factExts = new Set(svcFacts.map((f) => posix.extname(f.at.file).toLowerCase()));
    const readFiles: string[] = [];
    const unreadByLang = new Map<string, { files: number; lines: number }>();

    for (const file of svcFiles) {
      const ext = posix.extname(file).toLowerCase();
      const lang = SOURCE_LANGUAGES[ext];
      if (lang === undefined) continue;
      if (isFileRead(file, ext, covers, factExts, split)) {
        readFiles.push(file);
      } else {
        const cur = unreadByLang.get(lang) ?? { files: 0, lines: 0 };
        cur.files++;
        cur.lines += lines?.[file] ?? 0;
        unreadByLang.set(lang, cur);
      }
    }

    const totalLines = readFiles.reduce((sum, f) => sum + (lines?.[f] ?? 0), 0);
    const unreadCode = [...unreadByLang.entries()]
      .map(([language, stats]) => ({ language, ...stats }))
      .filter((entry) => entry.lines >= 50 || totalLines === 0)
      .sort((a, b) => b.lines - a.lines || a.language.localeCompare(b.language));

    const hasEntryPoints = svcFacts.some((f) => ENTRY_KINDS.has(f.fact));
    const isLibraryLike = svc.kind === "library" || (!hasEntryPoints && importedServices.has(id));

    let reachableLines = totalLines;
    let coverage = 1;
    let roots: BlindRoot[] = [];

    if (!isLibraryLike && readFiles.length > 0 && lines !== undefined) {
      const analysis = analyzeReachability(readFiles, svcFacts, lines, totalLines);
      reachableLines = analysis.reachableLines;
      coverage = analysis.coverage;
      roots = analysis.roots;
    }

    const unreadCalls = collectUnreadCalls(svcFacts);
    const unresolvedImports = collectUnresolvedImports(svcFacts);

    const hasSignal =
      (!isLibraryLike && ((totalLines >= 150 && coverage < 0.5) || roots.length > 0)) ||
      unreadCode.length > 0 ||
      unreadCalls.length > 0 ||
      unresolvedImports !== undefined;

    if (!hasSignal) continue;
    const entry: ServiceBlind = { lines: totalLines, reachableLines, coverage };
    if (roots.length > 0) entry.roots = roots;
    if (unreadCode.length > 0) entry.unreadCode = unreadCode;
    if (unreadCalls.length > 0) entry.unreadCalls = unreadCalls;
    if (unresolvedImports !== undefined) entry.unresolvedImports = unresolvedImports;
    result[id] = entry;
  }

  return result;
}

function isFileRead(
  file: string,
  ext: string,
  covers: readonly Coverage[],
  factExts: ReadonlySet<string>,
  split: (file: string) => InRepo,
): boolean {
  if (factExts.has(ext)) return true;
  for (const cover of covers) {
    if (!COVER_READ_KINDS.has(cover.kind) || !covered(split, cover, file)) continue;
    if (cover.by !== undefined && !BUILTIN_IDS.has(cover.by)) return true;
    if (JS_EXTS.has(ext) && (cover.by === undefined || cover.by !== "python")) return true;
    if (ext === ".py" && (cover.by === "python" || cover.by === "python-azure-functions")) return true;
    if (ext === ".al" && cover.by === "al") return true;
  }
  return false;
}

function analyzeReachability(
  readFiles: readonly string[],
  facts: readonly Fact[],
  lines: Readonly<Record<string, number>>,
  totalLines: number,
): { reachableLines: number; coverage: number; roots: BlindRoot[] } {
  const fileSet = new Set(readFiles);
  const adj = new Map<string, string[]>();
  const entryFiles = new Set<string>();
  for (const f of readFiles) adj.set(f, []);
  for (const fact of facts) {
    if (!fileSet.has(fact.at.file)) continue;
    if (ENTRY_KINDS.has(fact.fact)) entryFiles.add(fact.at.file);
    if (fact.fact === "import" && fileSet.has(fact.to)) {
      adj.get(fact.at.file)?.push(fact.to);
    }
  }

  const explained = bfs(entryFiles, adj);
  const reachableLines = [...explained].reduce((sum, f) => sum + (lines[f] ?? 0), 0);
  const coverage = totalLines > 0 ? reachableLines / totalLines : 1;

  const sccs = sourceSccs(readFiles, adj);
  const candidates: BlindRoot[] = [];
  for (const scc of sccs) {
    const fullReach = bfs(scc, adj);
    let touchesEntry = false;
    for (const f of fullReach) {
      if (entryFiles.has(f)) {
        touchesEntry = true;
        break;
      }
    }
    if (touchesEntry) continue;
    const uncoveredReach = bfs(scc, adj, explained);
    const rep = pickRootRepresentative(scc);
    const rootLines = [...uncoveredReach].reduce((sum, f) => sum + (lines[f] ?? 0), 0);
    candidates.push({ file: rep, files: uncoveredReach.size, lines: rootLines });
  }

  let roots = filterRoots(candidates, totalLines, coverage);

  if (roots.length === 0 && coverage < 0.7) {
    const canReachEntry = new Set<string>(explained);
    for (const f of readFiles) {
      if (canReachEntry.has(f)) continue;
      for (const r of bfs([f], adj)) {
        if (entryFiles.has(r)) {
          canReachEntry.add(f);
          break;
        }
      }
    }
    const frontier = new Set<string>();
    for (const f of canReachEntry) {
      for (const to of adj.get(f) ?? []) {
        if (!canReachEntry.has(to)) frontier.add(to);
      }
    }
    const hybridCandidates: BlindRoot[] = [];
    for (const f of frontier) {
      const reach = bfs([f], adj, canReachEntry);
      const rootLines = [...reach].reduce((sum, x) => sum + (lines[x] ?? 0), 0);
      hybridCandidates.push({ file: f, files: reach.size, lines: rootLines });
    }
    roots = filterRoots(hybridCandidates, totalLines, coverage);
  }

  return { reachableLines, coverage, roots };
}

function filterRoots(candidates: readonly BlindRoot[], totalLines: number, coverage: number): BlindRoot[] {
  const sorted = [...candidates].sort((a, b) => b.lines - a.lines || a.file.localeCompare(b.file));
  const major = sorted.filter((r) => r.lines >= 150 && (totalLines === 0 || r.lines / totalLines >= 0.1));
  if (major.length > 0) return major.slice(0, 5);
  if (coverage === 0 && totalLines >= 150 && sorted[0] !== undefined) return [sorted[0]];
  return [];
}

function bfs(
  starts: Iterable<string>,
  adj: ReadonlyMap<string, readonly string[]>,
  blocked?: ReadonlySet<string>,
): Set<string> {
  const seen = new Set<string>();
  const queue: string[] = [];
  for (const s of starts) {
    if (blocked?.has(s) === true || seen.has(s)) continue;
    seen.add(s);
    queue.push(s);
  }
  for (let i = 0; i < queue.length; i++) {
    const cur = queue[i];
    if (cur === undefined) continue;
    for (const next of adj.get(cur) ?? []) {
      if (blocked?.has(next) === true || seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return seen;
}

/** Tarjan's SCCs with in-degree 0 in the condensation DAG. */
function sourceSccs(nodes: readonly string[], adj: ReadonlyMap<string, readonly string[]>): string[][] {
  let index = 0;
  const indices = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];
  const compOf = new Map<string, number>();

  const visit = (v: string) => {
    indices.set(v, index);
    low.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);
    for (const w of adj.get(v) ?? []) {
      if (!indices.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v) ?? 0, low.get(w) ?? 0));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v) ?? 0, indices.get(w) ?? 0));
      }
    }
    if (low.get(v) === indices.get(v)) {
      const comp: string[] = [];
      const cid = sccs.length;
      while (true) {
        const w = stack.pop();
        if (w === undefined) break;
        onStack.delete(w);
        compOf.set(w, cid);
        comp.push(w);
        if (w === v) break;
      }
      sccs.push(comp);
    }
  };

  for (const n of nodes) {
    if (!indices.has(n)) visit(n);
  }
  const hasIncoming = new Set<number>();
  for (const v of nodes) {
    const cv = compOf.get(v);
    for (const w of adj.get(v) ?? []) {
      const cw = compOf.get(w);
      if (cw !== undefined && cw !== cv) hasIncoming.add(cw);
    }
  }
  return sccs.filter((_, i) => !hasIncoming.has(i));
}

function pickRootRepresentative(scc: readonly string[]): string {
  const sorted = [...scc].sort();
  const preferred = sorted.find((f) => /(?:^|\/)(?:main|index|app|cli|server|worker)\.[^/]+$/i.test(f));
  return preferred ?? sorted[0] ?? "";
}
