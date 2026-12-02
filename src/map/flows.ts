import type { Design } from "../design/check.ts";
import type { DataOp, Fact } from "../facts/fact.ts";
import { targetsOf } from "../scan/detect.ts";
import { placement } from "../scan/place.ts";
import { type KnownFlowTarget, type MapFlowStep, traceEndpointSteps } from "./trace-steps.ts";
import type { ReachableSpan, SymbolTracer } from "./trace-symbols.ts";

export type MapFlowTable = {
  table: string;
  ops: string[];
  reads?: string[];
  writes?: string[];
  filters?: string[];
};

export type MapFlow = {
  id: string;
  service: string;
  domain: string;
  trigger: string;
  value: string;
  file: string;
  line: number;
  modules: string[];
  tables: MapFlowTable[];
  externals: string[];
  auth?: string[];
  steps?: MapFlowStep[];
};

export type MapTableImpact = { reads: string[]; writes: string[]; deletes: string[] };

export type TracedFlows = { flows: MapFlow[]; tableImpact: Record<string, MapTableImpact> };

const ASSET_EXT = /\.(?:css|scss|sass|less|png|jpe?g|gif|svg|ico|webp|woff2?|ttf|eot|json)$/i;

/** Assigns a deterministic domain/feature name to an endpoint based on its route path or file location. */
export function domainOf(trigger: string, value: string, file: string, knownDomains?: ReadonlySet<string>): string {
  if (trigger === "route") {
    const path = value.includes(" ") ? value.slice(value.indexOf(" ") + 1) : value;
    const segs = path.split("/").filter(Boolean);
    if (segs[0] === "api") {
      if ((segs[1] === "admin" || segs[1] === "internal") && segs[2] !== undefined) {
        return `${segs[1]}/${segs[2]}`;
      }
      return segs[1] ?? "api";
    }
    const first = segs[0];
    if (first !== undefined && knownDomains?.has(first) === true) return first;
    return "pages";
  }
  const parts = file.split("/");
  const srcIdx = parts.indexOf("src");
  const base = srcIdx >= 0 ? parts.slice(srcIdx + 1) : parts;
  if ((base[0] === "lib" || base[0] === "app") && base[1] !== undefined && !base[1].includes(".")) {
    return base[1];
  }
  return trigger === "schedule" ? "jobs" : "actions";
}

type DataEntry = {
  table: string;
  op: DataOp;
  line: number;
  read?: string[] | undefined;
  write?: string[] | undefined;
  filter?: string[] | undefined;
};

type ExtEntry = { target: string; line: number };

/** Traces each endpoint's reachable symbols/imports to compute modules, tables with fields, externals, and impact. */
export function traceFlows(design: Design, facts: readonly Fact[], tracer?: SymbolTracer): TracedFlows {
  const { place } = placement(design);
  const importsByFile = new Map<string, Set<string>>();
  const dataByFile = new Map<string, DataEntry[]>();
  const lineHttpExternals = new Map<string, ExtEntry[]>();
  const filePkgExternals = new Map<string, Set<string>>();
  const actionFiles = new Set<string>();

  const addData = (file: string, entry: DataEntry) => {
    let list = dataByFile.get(file);
    if (list === undefined) {
      list = [];
      dataByFile.set(file, list);
    }
    list.push(entry);
  };

  for (const fact of facts) {
    if (fact.fact === "import") {
      if (ASSET_EXT.test(fact.to)) continue;
      let set = importsByFile.get(fact.at.file);
      if (set === undefined) {
        set = new Set();
        importsByFile.set(fact.at.file, set);
      }
      set.add(fact.to);
    } else if (fact.fact === "data") {
      addData(fact.at.file, {
        table: fact.collection,
        op: fact.op ?? "read",
        line: fact.at.line,
        read: fact.fields?.read,
        write: fact.fields?.write,
        filter: fact.fields?.filter,
      });
    } else if (fact.fact === "publish" || fact.fact === "subscribe") {
      addData(fact.at.file, {
        table: fact.topic,
        op: fact.fact === "publish" ? "write" : "read",
        line: fact.at.line,
      });
    } else if (fact.fact === "package" || fact.fact === "http") {
      const where = place(fact.at.file);
      if (where === undefined) continue;
      for (const target of targetsOf(design, fact, where.service)) {
        if (fact.fact === "package") {
          let set = filePkgExternals.get(fact.at.file);
          if (set === undefined) {
            set = new Set();
            filePkgExternals.set(fact.at.file, set);
          }
          set.add(target);
        } else {
          let list = lineHttpExternals.get(fact.at.file);
          if (list === undefined) {
            list = [];
            lineHttpExternals.set(fact.at.file, list);
          }
          list.push({ target, line: fact.at.line });
        }
      }
    }
    if (fact.fact === "action") actionFiles.add(fact.at.file);
  }

  const endpointFacts = facts.filter(
    (f) => f.fact === "route" || f.fact === "action" || f.fact === "schedule" || f.fact === "subscribe",
  );
  const knownDomains = new Set<string>();
  for (const f of endpointFacts) {
    if (f.fact !== "route") continue;
    const d = domainOf("route", `${f.method} ${f.path}`, f.at.file);
    if (d !== "pages" && d !== "api") knownDomains.add(d);
  }

  const seenFlow = new Set<string>();
  const flows: MapFlow[] = [];
  const flowMeta: { handlerName: string | undefined; endLine: number | undefined; flow: MapFlow }[] = [];
  const impactSets = new Map<string, { reads: Set<string>; writes: Set<string>; deletes: Set<string> }>();

  for (const f of endpointFacts) {
    const where = place(f.at.file);
    if (where === undefined) continue;
    const trigger = f.fact === "subscribe" ? "topic" : f.fact;
    const value = f.fact === "route" ? `${f.method} ${f.path}` : f.fact === "subscribe" ? f.topic : f.name;
    const key = `${where.service}\u0000${trigger}\u0000${value}`;
    if (seenFlow.has(key)) continue;
    seenFlow.add(key);

    const path = trigger === "route" && value.includes(" ") ? value.slice(value.indexOf(" ") + 1) : value;
    const isPage = trigger === "route" && !path.startsWith("/api");

    const handlerName = f.fact === "route" ? (f.handler ?? f.method) : f.fact === "action" ? f.name : undefined;
    const spans: ReachableSpan[] =
      tracer !== undefined
        ? tracer.reachableSpans(f.at.file, handlerName, f.at.line, f.at.endLine, isPage ? actionFiles : undefined)
        : fallbackSpans(f.at.file, f.at.line, f.at.endLine, importsByFile);

    const modules = [
      ...new Set(spans.map((s) => s.file).filter((file) => file !== f.at.file && !ASSET_EXT.test(file))),
    ];
    const tableAcc = new Map<
      string,
      { ops: Set<DataOp>; reads: Set<string>; writes: Set<string>; filters: Set<string> }
    >();
    const externals = new Set<string>();

    for (const span of spans) {
      if (isPage && span.file !== f.at.file && actionFiles.has(span.file)) continue;
      for (const d of dataByFile.get(span.file) ?? []) {
        if (d.line < span.startLine || d.line > span.endLine) continue;
        let acc = tableAcc.get(d.table);
        if (acc === undefined) {
          acc = { ops: new Set(), reads: new Set(), writes: new Set(), filters: new Set() };
          tableAcc.set(d.table, acc);
        }
        acc.ops.add(d.op);
        for (const r of d.read ?? []) acc.reads.add(r);
        for (const w of d.write ?? []) acc.writes.add(w);
        for (const fl of d.filter ?? []) acc.filters.add(fl);
      }
      for (const pkg of filePkgExternals.get(span.file) ?? []) externals.add(pkg);
      for (const ext of lineHttpExternals.get(span.file) ?? []) {
        if (ext.line >= span.startLine && ext.line <= span.endLine) externals.add(ext.target);
      }
    }

    const tables: MapFlowTable[] = [...tableAcc.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([table, acc]) => {
        const entry: MapFlowTable = { table, ops: [...acc.ops].sort() };
        if (acc.reads.size > 0) entry.reads = [...acc.reads].sort();
        if (acc.writes.size > 0) entry.writes = [...acc.writes].sort();
        if (acc.filters.size > 0) entry.filters = [...acc.filters].sort();
        return entry;
      });

    for (const { table, ops } of tables) {
      let imp = impactSets.get(table);
      if (imp === undefined) {
        imp = { reads: new Set(), writes: new Set(), deletes: new Set() };
        impactSets.set(table, imp);
      }
      if (ops.includes("read")) imp.reads.add(value);
      if (ops.includes("write")) imp.writes.add(value);
      if (ops.includes("delete")) imp.deletes.add(value);
    }

    const flow: MapFlow = {
      id: `f${flows.length}`,
      service: where.service,
      domain: domainOf(trigger, value, f.at.file, knownDomains),
      trigger,
      value,
      file: f.at.file,
      line: f.at.line,
      modules,
      tables,
      externals: [...externals].sort(),
    };
    flows.push(flow);
    flowMeta.push({ handlerName, endLine: f.at.endLine, flow });
  }

  if (tracer !== undefined) {
    const knownTargets: KnownFlowTarget[] = flows.map((fl) => ({
      trigger: fl.trigger,
      value: fl.value,
      name: fl.value,
    }));
    for (const { handlerName, endLine, flow } of flowMeta) {
      const traced = traceEndpointSteps(
        flow.file,
        flow.trigger,
        flow.value,
        handlerName,
        flow.line,
        endLine,
        tracer,
        dataByFile,
        lineHttpExternals,
        filePkgExternals,
        actionFiles,
        knownTargets,
      );
      if (traced.steps.length > 0) flow.steps = traced.steps;
      if (traced.auth.length > 0) flow.auth = traced.auth;
    }
  }

  flows.sort((a, b) => a.domain.localeCompare(b.domain) || a.value.localeCompare(b.value));
  const tableImpact: Record<string, MapTableImpact> = {};
  for (const [table, imp] of impactSets) {
    tableImpact[table] = {
      reads: [...imp.reads].sort(),
      writes: [...imp.writes].sort(),
      deletes: [...imp.deletes].sort(),
    };
  }
  return { flows, tableImpact };
}

function fallbackSpans(
  start: string,
  line: number,
  endLine: number | undefined,
  importsByFile: ReadonlyMap<string, ReadonlySet<string>>,
): ReachableSpan[] {
  const spans: ReachableSpan[] = [
    { file: start, startLine: endLine !== undefined ? line : 1, endLine: endLine ?? 1_000_000 },
  ];
  const seen = new Set<string>([start]);
  const queue: { file: string; depth: number }[] = [{ file: start, depth: 0 }];
  let head = 0;

  while (head < queue.length && spans.length < 40) {
    const item = queue[head++];
    if (item === undefined || item.depth >= 6) continue;
    for (const next of importsByFile.get(item.file) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      spans.push({ file: next, startLine: 1, endLine: 1_000_000 });
      queue.push({ file: next, depth: item.depth + 1 });
      if (spans.length >= 40) break;
    }
  }
  return spans;
}
