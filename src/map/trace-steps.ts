import { child, isNode, memberName, nameOf, walk } from "../extract/js/parse.ts";
import type { SymbolTracer } from "./trace-symbols.ts";
import { tracePageUiSteps } from "./trace-ui-steps.ts";

export type MapFlowStepKind = "guard" | "validate" | "db" | "external" | "call" | "ui";

export type MapFlowStep = {
  kind: MapFlowStepKind;
  label: string;
  detail?: string;
  op?: string;
  target?: string;
  file?: string;
  line?: number;
  onError?: boolean;
  children?: MapFlowStep[];
};

export type StepDataEntry = {
  table: string;
  op: string;
  line: number;
  read?: string[] | undefined;
  write?: string[] | undefined;
  filter?: string[] | undefined;
};

export type StepExtEntry = { target: string; line: number };
export type KnownFlowTarget = { trigger: string; value: string; name: string };

const AUTH_GUARD = /^(withAuth|require(?:Auth|Admin|Tutor|Student|User|Session)|getSession|authenticate|isAdmin)\b/i;
const GUARD_NAME = /^(require(?!d?Env\b)[A-Z_]|assert[A-Z]|verify[A-Z]|check[A-Z]|ensure[A-Z])/;
const TRIVIAL_UTIL =
  /^(cn|clsx|cx|twMerge|formatDate|formatDateTime|formatCurrency|log|logger|debug|info|warn|error|getLogger|nextResponse|jsonResponse|errorResponse|ok|fail|badRequest|notFound|forbidden|unauthorized|serverError|conflict|created|noContent|withErrorHandling|withErrorHandler|useFetch|useSession|useRouter|useParams|useSearchParams|useState|useEffect|useCallback|useMemo|useRef)$/i;

type TraceCtx = {
  tracer: SymbolTracer;
  dataByFile: ReadonlyMap<string, readonly StepDataEntry[]>;
  externalsByFile: ReadonlyMap<string, readonly StepExtEntry[]>;
  filePkgExternals: ReadonlyMap<string, ReadonlySet<string>>;
  actionFiles: ReadonlySet<string>;
  visiting: Set<string>;
  emittedData: Set<string>;
  authGuards: Set<string>;
};

/** Traces an ordered step-by-step execution sequence (or UI + SSR steps for pages) and hoisted auth guards. */
export function traceEndpointSteps(
  file: string,
  trigger: string,
  value: string,
  handlerName: string | undefined,
  startLine: number,
  endLine: number | undefined,
  tracer: SymbolTracer,
  dataByFile: ReadonlyMap<string, readonly StepDataEntry[]>,
  externalsByFile: ReadonlyMap<string, readonly StepExtEntry[]>,
  filePkgExternals: ReadonlyMap<string, ReadonlySet<string>>,
  actionFiles: ReadonlySet<string>,
  knownFlows: readonly KnownFlowTarget[],
): { steps: MapFlowStep[]; auth: string[] } {
  const path = trigger === "route" && value.includes(" ") ? value.slice(value.indexOf(" ") + 1) : value;
  const ctx: TraceCtx = {
    tracer,
    dataByFile,
    externalsByFile,
    filePkgExternals,
    actionFiles,
    visiting: new Set(),
    emittedData: new Set(),
    authGuards: new Set(),
  };

  if (trigger === "route" && !path.startsWith("/api")) {
    const uiSteps = tracePageUiSteps(file, tracer, knownFlows);
    const ssrFn = tracer.findEntryFn(file, handlerName, startLine, endLine);
    const ssrSteps = ssrFn !== undefined ? traceFnSteps(file, ssrFn, 0, ctx, true) : [];
    return { steps: dedupeSteps([...ssrSteps, ...uiSteps]).slice(0, 40), auth: [...ctx.authGuards] };
  }

  const fnName = tracer.findEntryFn(file, handlerName, startLine, endLine);
  if (fnName === undefined) return { steps: [], auth: [] };
  const steps = traceFnSteps(file, fnName, 0, ctx, false);
  return { steps: dedupeSteps(steps).slice(0, 40), auth: [...ctx.authGuards] };
}

function traceFnSteps(file: string, fnName: string, depth: number, ctx: TraceCtx, isPage: boolean): MapFlowStep[] {
  const visitKey = `${file}\u0000${fnName}`;
  if (depth > 5 || ctx.visiting.has(visitKey)) return [];
  if (isPage && ctx.actionFiles.has(file)) return [];
  const info = ctx.tracer.getFileInfo(file);
  if (info === undefined) return [];

  const reexp = info.reexports.get(fnName);
  if (reexp !== undefined) return traceFnSteps(reexp.file, reexp.exportedName, depth, ctx, isPage);
  const fn = info.functions.get(fnName);
  if (fn === undefined) return [];

  ctx.visiting.add(visitKey);
  const steps: MapFlowStep[] = [];

  for (const pkgExt of ctx.filePkgExternals.get(file) ?? []) {
    const key = `pkg:${file}:${pkgExt}`;
    if (!ctx.emittedData.has(key)) {
      ctx.emittedData.add(key);
      steps.push({
        kind: "external",
        label: `Call ${pkgExt.replace(/^external:/, "")}`,
        target: pkgExt,
        file,
        line: fn.startLine,
      });
    }
  }

  const catchRanges: [number, number][] = [];
  walk(fn.node, (n) => {
    if (n.type === "CatchClause") catchRanges.push([info.parsed.line(n.start), info.parsed.line(n.end)]);
  });
  const inCatch = (ln: number) => catchRanges.some(([s, e]) => ln >= s && ln <= e);

  const dataLines = new Map<number, StepDataEntry[]>();
  for (const d of ctx.dataByFile.get(file) ?? []) {
    if (d.line < fn.startLine || d.line > fn.endLine) continue;
    const list = dataLines.get(d.line) ?? [];
    list.push(d);
    dataLines.set(d.line, list);
  }
  const extLines = new Map<number, StepExtEntry[]>();
  for (const e of ctx.externalsByFile.get(file) ?? []) {
    if (e.line < fn.startLine || e.line > fn.endLine) continue;
    const list = extLines.get(e.line) ?? [];
    list.push(e);
    extLines.set(e.line, list);
  }

  walk(fn.node, (node) => {
    if (node.type !== "CallExpression") return;
    const line = info.parsed.line(node.start);
    const onErr = inCatch(line);

    const dataHits = dataLines.get(line);
    if (dataHits !== undefined && !ctx.emittedData.has(`${file}:${line}`)) {
      ctx.emittedData.add(`${file}:${line}`);
      for (const d of dataHits) {
        const s = formatDbStep(d, file);
        if (onErr) s.onError = true;
        steps.push(s);
      }
      return;
    }

    const extHits = extLines.get(line);
    if (extHits !== undefined && !ctx.emittedData.has(`ext:${file}:${line}`)) {
      ctx.emittedData.add(`ext:${file}:${line}`);
      for (const e of extHits) {
        const s: MapFlowStep = {
          kind: "external",
          label: `Call ${e.target.replace(/^(external:|service:)/, "")}`,
          target: e.target,
          file,
          line,
        };
        if (onErr) s.onError = true;
        steps.push(s);
      }
    }

    const callee = child(node, "callee");
    const method = memberName(callee);
    const directName = nameOf(callee);

    if (method === "parse" || method === "safeParse") {
      const obj = callee === undefined ? "input" : (nameOf(child(callee, "object")) ?? "input");
      steps.push({ kind: "validate", label: `Validate ${obj}`, file, line, ...(onErr ? { onError: true } : {}) });
      return;
    }

    const callName = directName ?? method;
    if (callName !== undefined && AUTH_GUARD.test(callName)) {
      ctx.authGuards.add(callName);
      if (Array.isArray(node.arguments)) {
        for (const arg of node.arguments) {
          if (!isNode(arg)) continue;
          const argName = nameOf(arg);
          if (argName !== undefined && info.functions.has(argName)) {
            steps.push(...traceFnSteps(file, argName, depth, ctx, isPage));
          }
        }
      }
      return;
    }

    if (callName !== undefined && GUARD_NAME.test(callName)) {
      steps.push({ kind: "guard", label: callName, file, line, ...(onErr ? { onError: true } : {}) });
    }

    // Unwrap HOF-wrapped handlers (e.g. export const POST = withWrapper(handlePost))
    if (Array.isArray(node.arguments)) {
      for (const arg of node.arguments) {
        if (!isNode(arg)) continue;
        const argName = nameOf(arg);
        if (argName !== undefined && info.functions.has(argName)) {
          steps.push(...traceFnSteps(file, argName, depth, ctx, isPage));
        }
      }
    }

    if (directName !== undefined && !TRIVIAL_UTIL.test(directName)) {
      if (info.functions.has(directName)) {
        const sub = traceFnSteps(file, directName, depth + 1, ctx, isPage);
        pushCallSteps(steps, directName, file, line, depth, sub, onErr);
      } else {
        const imp = info.imports.get(directName);
        if (imp !== undefined && ctx.tracer.getFileInfo(imp.file) !== undefined) {
          if (isPage && ctx.actionFiles.has(imp.file)) return;
          const sub = traceFnSteps(imp.file, imp.exportedName, depth + 1, ctx, isPage);
          pushCallSteps(steps, directName, imp.file, line, depth, sub, onErr);
        }
      }
    }
  });

  ctx.visiting.delete(visitKey);
  return steps;
}

function pushCallSteps(
  steps: MapFlowStep[],
  name: string,
  file: string,
  line: number,
  depth: number,
  sub: MapFlowStep[],
  onError: boolean,
): void {
  if (GUARD_NAME.test(name)) {
    steps.push(...sub);
    return;
  }
  if (sub.length > 0) {
    if (depth === 0) {
      steps.push({
        kind: "call",
        label: name,
        file,
        line,
        ...(onError ? { onError: true } : {}),
        children: dedupeSteps(sub).slice(0, 40),
      });
    } else {
      steps.push(...sub);
    }
  } else if (depth === 0) {
    steps.push({ kind: "call", label: name, file, line, ...(onError ? { onError: true } : {}) });
  }
}

function formatDbStep(d: StepDataEntry, file: string): MapFlowStep {
  const verb =
    d.op === "delete"
      ? "Delete"
      : d.op === "read"
        ? "Read"
        : d.filter !== undefined && d.filter.length > 0
          ? "Update"
          : "Create";
  const parts: string[] = [];
  if (d.write !== undefined && d.write.length > 0) parts.push(`sets: ${d.write.join(", ")}`);
  if (d.read !== undefined && d.read.length > 0) parts.push(`reads: ${d.read.join(", ")}`);
  if (d.filter !== undefined && d.filter.length > 0) parts.push(`by: ${d.filter.join(", ")}`);
  const step: MapFlowStep = { kind: "db", label: `${verb} ${d.table}`, op: d.op, target: d.table, file, line: d.line };
  if (parts.length > 0) step.detail = parts.join(" · ");
  return step;
}

function dedupeSteps(steps: MapFlowStep[]): MapFlowStep[] {
  const out: MapFlowStep[] = [];
  for (const s of steps) {
    const prev = out[out.length - 1];
    if (prev !== undefined && prev.kind === s.kind && prev.label === s.label && prev.detail === s.detail) continue;
    out.push(s);
  }
  return out;
}
