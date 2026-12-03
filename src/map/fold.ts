import type { MapFlow } from "./flows.ts";
import type { MapFlowStep } from "./trace-steps.ts";

export type FoldOptions = {
  /** Minimum number of distinct flows calling a sub-process before it folds as `shared` (default 4). */
  sharedMinFlows?: number;
  /** Minimum fraction of a service's flows calling a sub-process before it folds as `shared` (default 0.25). */
  sharedFraction?: number;
};

type FoldContext = {
  calleeKeys: WeakMap<MapFlowStep, string> | undefined;
  sharedCount: (key: string) => number | undefined;
};

/**
 * Post-processes traced flows to fold shared plumbing, read-only prep subtrees, and boundary-call wrappers.
 * Never deletes steps: folded steps remain accessible inside `children`.
 */
export function foldFlows(flows: MapFlow[], calleeKeys?: WeakMap<MapFlowStep, string>, options?: FoldOptions): void {
  const sharedMinFlows = options?.sharedMinFlows ?? 4;
  const sharedFraction = options?.sharedFraction ?? 0.25;

  const overallCounts = new Map<string, number>();
  const serviceCounts = new Map<string, Map<string, number>>();
  const serviceFlowTotals = new Map<string, number>();

  for (const flow of flows) {
    serviceFlowTotals.set(flow.service, (serviceFlowTotals.get(flow.service) ?? 0) + 1);
    const seenInFlow = new Set<string>();
    collectCallKeys(flow.steps ?? [], calleeKeys, seenInFlow);
    let svcMap = serviceCounts.get(flow.service);
    if (svcMap === undefined) {
      svcMap = new Map();
      serviceCounts.set(flow.service, svcMap);
    }
    for (const key of seenInFlow) {
      overallCounts.set(key, (overallCounts.get(key) ?? 0) + 1);
      svcMap.set(key, (svcMap.get(key) ?? 0) + 1);
    }
  }

  for (const flow of flows) {
    if (flow.steps === undefined || flow.steps.length === 0) continue;
    const svcTotal = serviceFlowTotals.get(flow.service) ?? 0;
    const svcMap = serviceCounts.get(flow.service);
    const ctx: FoldContext = {
      calleeKeys,
      sharedCount(key: string): number | undefined {
        const overall = overallCounts.get(key) ?? 0;
        const inSvc = svcMap?.get(key) ?? 0;
        if (overall >= sharedMinFlows) return overall;
        if (svcTotal >= 4 && inSvc >= 2 && inSvc / svcTotal >= sharedFraction) return overall;
        return undefined;
      },
    };
    flow.steps = foldStepList(flow.steps, ctx);
  }
}

function collectCallKeys(
  steps: readonly MapFlowStep[],
  calleeKeys: WeakMap<MapFlowStep, string> | undefined,
  out: Set<string>,
): void {
  for (const step of steps) {
    if (step.kind === "call") out.add(calleeKeys?.get(step) ?? step.label);
    if (step.children !== undefined) collectCallKeys(step.children, calleeKeys, out);
  }
}

function foldStepList(steps: readonly MapFlowStep[], ctx: FoldContext): MapFlowStep[] {
  const transformed: MapFlowStep[] = [];
  for (const step of steps) {
    const children = step.children !== undefined ? foldStepList(step.children, ctx) : undefined;
    let current: MapFlowStep = children !== undefined ? { ...step, children } : { ...step };

    if (current.kind === "call") {
      const key = ctx.calleeKeys?.get(step) ?? step.label;
      const count = ctx.sharedCount(key);
      if (count !== undefined && !hasWriteOrDelete(children ?? [])) {
        current.folded = true;
        current.foldReason = "shared";
        current.sharedFlowCount = count;
      } else if (children !== undefined) {
        const absorbed = tryAbsorbBoundary(current, children);
        if (absorbed !== undefined) {
          current = absorbed;
        } else if (isReadOnlyPrepSubtree(children)) {
          current.folded = true;
          current.foldReason = "prep";
        }
      }
    }
    transformed.push(current);
  }
  return mergeAdjacentPrep(absorbAdjacentErrorGuards(transformed));
}

const HTTP_STATUS_GUARD = /\b(status_code|response\.ok|is_retryable|should_raise|400|401|403|429|500)\b/i;
const ETAG_GUARD = /\b(etag|if_match|match_condition|concurrency_?conflict|optimistic_?lock|resource_?modified)\b/i;

function isHttpStatusGuard(s: MapFlowStep): boolean {
  return (
    (s.kind === "guard" || s.kind === "validate") &&
    (HTTP_STATUS_GUARD.test(s.label) || HTTP_STATUS_GUARD.test(s.detail ?? ""))
  );
}

function isEtagGuard(s: MapFlowStep): boolean {
  return (s.kind === "guard" || s.kind === "validate") && (ETAG_GUARD.test(s.label) || ETAG_GUARD.test(s.detail ?? ""));
}

function absorbAdjacentErrorGuards(steps: readonly MapFlowStep[]): MapFlowStep[] {
  const out: MapFlowStep[] = [];
  for (let i = 0; i < steps.length; i++) {
    const cur = steps[i];
    if (cur === undefined) continue;
    if (cur.kind === "external") {
      const absorbed: MapFlowStep[] = [];
      while (i + 1 < steps.length) {
        const next = steps[i + 1];
        if (next === undefined || !isHttpStatusGuard(next)) break;
        absorbed.push({ ...next, folded: true, foldReason: "absorbed" });
        i++;
      }
      if (absorbed.length > 0) {
        out.push({
          ...cur,
          handlesErrors: true,
          children: [...(cur.children ?? []), ...absorbed],
        });
        continue;
      }
    }
    if (cur.kind === "db" && (cur.op === "write" || cur.op === "delete")) {
      const absorbed: MapFlowStep[] = [];
      while (i + 1 < steps.length) {
        const next = steps[i + 1];
        if (next === undefined || !isEtagGuard(next)) break;
        absorbed.push({ ...next, folded: true, foldReason: "absorbed" });
        i++;
      }
      if (absorbed.length > 0) {
        out.push({
          ...cur,
          handlesErrors: true,
          children: [...(cur.children ?? []), ...absorbed],
        });
        continue;
      }
    }
    if (isEtagGuard(cur) && i + 1 < steps.length) {
      const next = steps[i + 1];
      if (next !== undefined && next.kind === "db" && (next.op === "write" || next.op === "delete")) {
        const absorbed: MapFlowStep[] = [{ ...cur, folded: true, foldReason: "absorbed" }];
        i++;
        out.push({
          ...next,
          handlesErrors: true,
          children: [...(next.children ?? []), ...absorbed],
        });
        continue;
      }
    }
    out.push(cur);
  }
  return out;
}

function tryAbsorbBoundary(parent: MapFlowStep, children: readonly MapFlowStep[]): MapFlowStep | undefined {
  const externals = children.filter((c) => c.kind === "external");
  if (externals.length !== 1) return undefined;
  const primary = externals[0];
  if (primary === undefined) return undefined;
  const others = children.filter((c) => c !== primary);
  if (others.length === 0 || hasMutationOrUi(others)) return undefined;

  const surfaced: MapFlowStep = { ...primary };
  if (others.some((o) => isHttpStatusGuard(o))) surfaced.handlesErrors = true;
  const existingChildren = primary.children ?? [];
  if (others.length === 1 && others[0] !== undefined && others[0].kind === "call") {
    const absorbedChild: MapFlowStep = { ...others[0], folded: true, foldReason: "absorbed" };
    surfaced.children = [...existingChildren, absorbedChild];
  } else {
    const wrapper: MapFlowStep = {
      kind: "call",
      label: absorbedLabel(others),
      ...(parent.file !== undefined ? { file: parent.file } : {}),
      ...(parent.line !== undefined ? { line: parent.line } : {}),
      folded: true,
      foldReason: "absorbed",
      children: [...others],
    };
    surfaced.children = [...existingChildren, wrapper];
  }
  return surfaced;
}

function absorbedLabel(others: readonly MapFlowStep[]): string {
  if (others.length === 1 && others[0] !== undefined) return others[0].label;
  return `${others.length} prep/auth steps`;
}

function hasWriteOrDelete(steps: readonly MapFlowStep[]): boolean {
  for (const s of steps) {
    if (s.kind === "db" && (s.op === "write" || s.op === "delete")) return true;
    if (s.children !== undefined && hasWriteOrDelete(s.children)) return true;
  }
  return false;
}

function hasMutationOrUi(steps: readonly MapFlowStep[]): boolean {
  for (const s of steps) {
    if (s.kind === "ui") return true;
    if (s.kind === "db" && (s.op === "write" || s.op === "delete")) return true;
    if (s.children !== undefined && hasMutationOrUi(s.children)) return true;
  }
  return false;
}

function isReadOnlyPrepSubtree(steps: readonly MapFlowStep[]): boolean {
  if (steps.length === 0) return false;
  for (const s of steps) {
    if (s.kind === "guard" || s.kind === "external" || s.kind === "ui") return false;
    if (s.kind === "db" && (s.op === "write" || s.op === "delete")) return false;
    if (s.children !== undefined && !isReadOnlyPrepSubtree(s.children)) return false;
  }
  return true;
}

function isPurePrepOrRead(s: MapFlowStep): boolean {
  if (s.folded === true && s.foldReason === "prep") return true;
  return (
    s.kind === "db" && (s.op === "read" || s.op === undefined) && (s.children === undefined || s.children.length === 0)
  );
}

function mergeAdjacentPrep(steps: readonly MapFlowStep[]): MapFlowStep[] {
  const out: MapFlowStep[] = [];
  let run: MapFlowStep[] = [];
  const flush = () => {
    if (run.length === 0) return;
    if (run.length === 1 && run[0] !== undefined) {
      out.push(run[0]);
    } else {
      const first = run[0];
      out.push({
        kind: "call",
        label: `${run.length} prep/read steps`,
        ...(first?.file !== undefined ? { file: first.file } : {}),
        ...(first?.line !== undefined ? { line: first.line } : {}),
        folded: true,
        foldReason: "prep",
        children: run,
      });
    }
    run = [];
  };
  for (const s of steps) {
    if (isPurePrepOrRead(s)) {
      run.push(s);
    } else {
      flush();
      out.push(s);
    }
  }
  flush();
  return out;
}
