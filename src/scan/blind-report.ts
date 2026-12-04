import type { Fact } from "../facts/fact.ts";
import type { SymbolTracer } from "../map/trace-symbols.ts";
import type { BlindCall, BlindImports, ServiceBlind } from "./blind.ts";

export function collectUnreadCalls(facts: readonly Fact[]): BlindCall[] {
  const seen = new Set<string>();
  const calls: BlindCall[] = [];
  for (const f of facts) {
    if (f.fact !== "unread" || f.kind === "import") continue;
    const key = `${f.at.file}:${f.at.line}:${f.detail}`;
    if (seen.has(key)) continue;
    seen.add(key);
    calls.push({
      kind: f.kind,
      file: f.at.file,
      line: f.at.line,
      detail: f.detail,
      ...(f.reason !== undefined ? { reason: f.reason } : {}),
      ...(f.fn !== undefined ? { fn: f.fn } : {}),
      ...(f.param !== undefined ? { param: f.param } : {}),
    });
  }
  return calls.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

export function collectUnresolvedImports(facts: readonly Fact[]): BlindImports | undefined {
  const specs: string[] = [];
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const f of facts) {
    if (f.fact !== "unread" || f.kind !== "import") continue;
    specs.push(f.detail);
    if (!seen.has(f.detail)) {
      seen.add(f.detail);
      if (unique.length < 5) unique.push(f.detail);
    }
  }
  return specs.length === 0 ? undefined : { count: specs.length, examples: unique };
}

/** Enriches parameter-based `unread` calls with caller counts and wrapper names using a `SymbolTracer`. */
export function enrichBlindCalls(
  services: Readonly<Record<string, { blind?: ServiceBlind }>>,
  tracer: SymbolTracer,
): void {
  if (tracer.callerSummary === undefined) return;
  for (const svc of Object.values(services)) {
    for (const call of svc.blind?.unreadCalls ?? []) {
      if (call.reason !== "parameter" || call.fn === undefined) continue;
      const summary = tracer.callerSummary(call.file, call.fn);
      if (summary.callers > 0) {
        call.callers = summary.callers;
        if (summary.via.length > 0) call.via = summary.via;
      }
    }
  }
}

/** Formats per-service blind-spot warnings for CLI diff/check reports. */
export function blindReportLines(
  blind: Readonly<Record<string, ServiceBlind>>,
  baseBlind?: Readonly<Record<string, ServiceBlind>>,
): string[] {
  const lines: string[] = [];
  for (const id of Object.keys(blind).sort()) {
    const b = blind[id];
    if (b === undefined) continue;
    const pct = Math.round(b.coverage * 100);
    const prev = baseBlind?.[id];
    const delta =
      prev !== undefined && Math.round(prev.coverage * 100) !== pct ? ` (was ${Math.round(prev.coverage * 100)}%)` : "";
    if (b.roots !== undefined && b.roots.length > 0) {
      for (const root of b.roots) {
        lines.push(
          `${id}: ${root.file} starts ${root.files} files (${root.lines} lines); none is an entry point asbuilt knows (${pct}% of ${b.lines} lines reachable${delta}).`,
        );
      }
    } else if (b.lines >= 150 && b.coverage < 0.5) {
      lines.push(`${id}: ${pct}% of ${b.lines} lines reachable from known entry points${delta}.`);
    }
    for (const lang of b.unreadCode ?? []) {
      lines.push(`${id}: ${lang.lines} lines of ${lang.language} (${lang.files} files) that no extractor reads.`);
    }
    if (b.unreadCalls !== undefined && b.unreadCalls.length > 0) {
      for (const call of b.unreadCalls.slice(0, 5)) {
        const why = call.reason ?? "unread";
        const callers =
          call.callers !== undefined && call.callers > 0
            ? `, reached from ${call.callers} calls${call.via ? ` through ${call.via.join(", ")}` : ""}`
            : "";
        lines.push(`${id}: ${call.file}:${call.line} ${call.detail} (${why}${callers}).`);
      }
      if (b.unreadCalls.length > 5) lines.push(`${id}: (+${b.unreadCalls.length - 5} more unread calls)`);
    }
    if (b.unresolvedImports !== undefined) {
      lines.push(
        `${id}: ${b.unresolvedImports.count} unresolved imports (e.g. ${b.unresolvedImports.examples.join(", ")}).`,
      );
    }
  }
  return lines;
}
