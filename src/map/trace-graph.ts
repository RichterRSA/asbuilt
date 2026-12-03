import type { MapFlowStep, StepDataEntry, StepExtEntry } from "./trace-steps.ts";
import type { ReachableSpan } from "./trace-symbols.ts";

/**
 * A call graph of code the JS/TS tracer doesn't read (Python, AL): each function's lines, and the calls in it whose
 * target is known. Built from syntax only, so a call through a value whose type the code doesn't make plain (a
 * parameter, a dictionary) isn't followed.
 */
export type GraphEffect = {
  line: number;
  kind: "guard" | "validate" | "ui";
  label: string;
  detail?: string;
  target?: string;
  onError?: boolean;
};

export type GraphCall = { line: number; label: string; to: string; boolArgs?: Record<number, boolean> };
export type BoolBranch = { param: string; expect: boolean; startLine: number; endLine: number };
export type GraphFn = {
  key: string;
  file: string;
  name: string;
  startLine: number;
  endLine: number;
  calls: GraphCall[];
  effects?: GraphEffect[];
  errorRanges?: [number, number][];
  params?: string[];
  boolBranches?: BoolBranch[];
};
export type CodeGraph = { fns: Map<string, GraphFn>; byFile: Map<string, GraphFn[]> };

export const DEFAULT_MAX_DEPTH = 4;

export function isTestFile(file: string): boolean {
  return /(^|\/|:)(tests?|__tests__)\/|(^|\/|:)test_[^/]+\.py$|_test\.py$/i.test(file);
}

export function emptyGraph(): CodeGraph {
  return { fns: new Map(), byFile: new Map() };
}

export function addFn(graph: CodeGraph, fn: GraphFn): void {
  graph.fns.set(fn.key, fn);
  const list = graph.byFile.get(fn.file) ?? [];
  list.push(fn);
  graph.byFile.set(fn.file, list);
}

/** A repo's graph as part of a scan of several: its files and keys under `<id>:` (see scan/repos.ts). */
export function graphUnder(id: string, graph: CodeGraph): CodeGraph {
  const moved = emptyGraph();
  for (const fn of graph.fns.values()) {
    addFn(moved, {
      ...fn,
      key: `${id}:${fn.key}`,
      file: `${id}:${fn.file}`,
      calls: fn.calls.map((call) => ({ ...call, to: `${id}:${call.to}` })),
    });
  }
  return moved;
}

/** Joins graphs of different files. */
export function joinGraphs(graphs: readonly CodeGraph[]): CodeGraph {
  const joined = emptyGraph();
  for (const graph of graphs) for (const fn of graph.fns.values()) addFn(joined, fn);
  return joined;
}

/**
 * The function an entry point is: the innermost one around its line, else the first that starts within its lines (an
 * action's `OnAction` trigger, a decorated Python function below its decorators).
 */
export function entryFn(
  graph: CodeGraph,
  file: string,
  line: number,
  endLine: number | undefined,
): GraphFn | undefined {
  const fns = graph.byFile.get(file) ?? [];
  const around = fns
    .filter((fn) => fn.startLine <= line && line <= fn.endLine)
    .sort((a, b) => b.startLine - a.startLine || a.endLine - b.endLine)[0];
  if (around !== undefined) return around;
  const last = endLine ?? line;
  return fns.filter((fn) => fn.startLine >= line && fn.startLine <= last).sort((a, b) => a.startLine - b.startLine)[0];
}

/** The lines a flow reaches from its entry function, through the calls the graph knows. */
export function graphSpans(graph: CodeGraph, entry: GraphFn, maxDepth = DEFAULT_MAX_DEPTH): ReachableSpan[] {
  const spans: ReachableSpan[] = [];
  const seen = new Set<string>();
  const queue: { fn: GraphFn; depth: number }[] = [{ fn: entry, depth: 0 }];
  for (let head = 0; head < queue.length && spans.length < 80; head++) {
    const item = queue[head];
    if (item === undefined || seen.has(item.fn.key) || item.depth > maxDepth) continue;
    seen.add(item.fn.key);
    spans.push({ file: item.fn.file, startLine: item.fn.startLine, endLine: item.fn.endLine });
    for (const call of item.fn.calls) {
      const next = graph.fns.get(call.to);
      if (next !== undefined) queue.push({ fn: next, depth: item.depth + 1 });
    }
  }
  return spans;
}

type StepSources = {
  dataByFile: ReadonlyMap<string, readonly StepDataEntry[]>;
  externalsByFile: ReadonlyMap<string, readonly StepExtEntry[]>;
  formatDb: (entry: StepDataEntry, file: string) => MapFlowStep;
  formatExt?: (entry: StepExtEntry, file: string) => MapFlowStep;
  calleeKeys?: WeakMap<MapFlowStep, string>;
};

/**
 * A flow's steps from its entry function: its guards, validations, reads, writes, UI opens, and outbound calls in
 * line order, with each call to a function the graph knows as a nested `call` step whose children are what that
 * function does. Lines of a function inside another (a nested Python function) are the inner one's.
 */
export function graphSteps(
  graph: CodeGraph,
  entry: GraphFn,
  sources: StepSources,
  maxDepth = DEFAULT_MAX_DEPTH,
): MapFlowStep[] {
  const visiting = new Set<string>();
  const formatExt =
    sources.formatExt ??
    ((e: StepExtEntry, file: string): MapFlowStep => ({
      kind: "external",
      label: `Call ${e.target.replace(/^(external:|service:)/, "")}`,
      target: e.target,
      file,
      line: e.line,
    }));
  const walk = (fn: GraphFn, depth: number, constParams: ReadonlyMap<string, boolean>): MapFlowStep[] => {
    if (depth > maxDepth || visiting.has(fn.key)) return [];
    visiting.add(fn.key);
    const inner = (graph.byFile.get(fn.file) ?? []).filter(
      (other) => other !== fn && other.startLine > fn.startLine && other.endLine <= fn.endLine,
    );
    const dead = (line: number) =>
      (fn.boolBranches ?? []).some(
        (b) => line >= b.startLine && line <= b.endLine && constParams.get(b.param) === !b.expect,
      );
    const own = (line: number) =>
      line >= fn.startLine &&
      line <= fn.endLine &&
      !inner.some((o) => line >= o.startLine && line <= o.endLine) &&
      !dead(line);
    const inError = (line: number) => (fn.errorRanges ?? []).some(([s, e]) => line >= s && line <= e);
    const items: { line: number; steps: MapFlowStep[] }[] = [];
    for (const eff of fn.effects ?? []) {
      if (!own(eff.line)) continue;
      const step: MapFlowStep = {
        kind: eff.kind,
        label: eff.label,
        file: fn.file,
        line: eff.line,
        ...(eff.detail !== undefined ? { detail: eff.detail } : {}),
        ...(eff.target !== undefined ? { target: eff.target } : {}),
        ...(eff.onError === true || inError(eff.line) ? { onError: true } : {}),
      };
      items.push({ line: eff.line, steps: [step] });
    }
    for (const d of sources.dataByFile.get(fn.file) ?? []) {
      if (!own(d.line)) continue;
      const step = sources.formatDb(d, fn.file);
      if (inError(d.line)) step.onError = true;
      items.push({ line: d.line, steps: [step] });
    }
    for (const e of sources.externalsByFile.get(fn.file) ?? []) {
      if (!own(e.line)) continue;
      const step = formatExt(e, fn.file);
      if (inError(e.line)) step.onError = true;
      items.push({ line: e.line, steps: [step] });
    }
    for (const call of fn.calls) {
      const target = graph.fns.get(call.to);
      if (target === undefined || !own(call.line)) continue;
      const nextParams = bindBoolArgs(target.params, call.boolArgs);
      const sub = walk(target, depth + 1, nextParams);
      const onErr = inError(call.line);
      if (sub.length > 0) {
        const step: MapFlowStep = {
          kind: "call",
          label: call.label,
          file: fn.file,
          line: call.line,
          ...(onErr ? { onError: true } : {}),
          children: dedupe(sub).slice(0, 40),
        };
        sources.calleeKeys?.set(step, target.key);
        items.push({ line: call.line, steps: [step] });
      } else if (depth === 0) {
        const step: MapFlowStep = {
          kind: "call",
          label: call.label,
          file: fn.file,
          line: call.line,
          ...(onErr ? { onError: true } : {}),
        };
        sources.calleeKeys?.set(step, target.key);
        items.push({ line: call.line, steps: [step] });
      }
    }
    visiting.delete(fn.key);
    return items.sort((a, b) => a.line - b.line).flatMap((item) => item.steps);
  };
  return dedupe(walk(entry, 0, new Map())).slice(0, 40);
}

function bindBoolArgs(
  params: readonly string[] | undefined,
  boolArgs: Readonly<Record<number, boolean>> | undefined,
): Map<string, boolean> {
  const bound = new Map<string, boolean>();
  if (params === undefined || boolArgs === undefined) return bound;
  for (const [idxStr, val] of Object.entries(boolArgs)) {
    const p = params[Number(idxStr)];
    if (p !== undefined) bound.set(p, val);
  }
  return bound;
}

function dedupe(steps: MapFlowStep[]): MapFlowStep[] {
  const out: MapFlowStep[] = [];
  for (const s of steps) {
    const prev = out[out.length - 1];
    if (prev !== undefined && prev.kind === s.kind && prev.label === s.label && prev.detail === s.detail) continue;
    out.push(s);
  }
  return out;
}
