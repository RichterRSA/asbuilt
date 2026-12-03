import type { Design } from "../design/check.ts";
import type { DataOp, Fact } from "../facts/fact.ts";
import { targetsOf } from "../scan/detect.ts";
import { placement } from "../scan/place.ts";
import { datastoreFor, queuesFor } from "../scan/scan.ts";
import { type FoldOptions, foldFlows } from "./fold.ts";
import { resolveSettingName } from "./settings.ts";
import { domainOf, fallbackSpans, formatDbStep, httpEntry, stitchExternals, synthesizeApiPageSteps } from "./stitch.ts";

import {
  type CodeGraph,
  DEFAULT_MAX_DEPTH,
  entryFn,
  type GraphFn,
  graphSpans,
  graphSteps,
  isTestFile,
} from "./trace-graph.ts";
import {
  formatExtStep,
  type KnownFlowTarget,
  type MapFlowStep,
  type StepExtEntry,
  spanSteps,
  traceEndpointSteps,
} from "./trace-steps.ts";
import type { ReachableSpan, SymbolTracer } from "./trace-symbols.ts";

export type MapFlowTable = {
  table: string;
  /** The datastore the table is in, by id: what a viewer opens it in. */
  store?: string;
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
  /** For a topic: what delivers its messages, as the code says (`event` for an event subscriber). */
  source?: string;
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

export type TraceOptions = {
  maxDepth?: number | undefined;
  fold?: FoldOptions | false | undefined;
  settings?: ReadonlyMap<string, string> | undefined;
};

const ASSET_EXT = /\.(?:css|scss|sass|less|png|jpe?g|gif|svg|ico|webp|woff2?|ttf|eot|json)$/i;

type DataEntry = {
  table: string;
  store?: string | undefined;
  op: DataOp;
  verb?: string | undefined;
  line: number;
  read?: string[] | undefined;
  write?: string[] | undefined;
  filter?: string[] | undefined;
};

/** Traces each endpoint's reachable symbols/imports to compute modules, tables with fields, externals, and impact. */
export function traceFlows(
  design: Design,
  facts: readonly Fact[],
  tracer?: SymbolTracer,
  graph?: CodeGraph,
  options?: TraceOptions,
): TracedFlows {
  const maxDepth = options?.maxDepth ?? DEFAULT_MAX_DEPTH;
  const settings = options?.settings;
  const { place } = placement(design);
  const importsByFile = new Map<string, Set<string>>();
  const dataByFile = new Map<string, DataEntry[]>();
  const publishByFile = new Map<string, DataEntry[]>();
  const lineHttpExternals = new Map<string, StepExtEntry[]>();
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
        store: datastoreFor(design, fact.store),
        op: fact.op ?? "read",
        verb: fact.verb,
        line: fact.at.line,
        read: fact.fields?.read,
        write: fact.fields?.write,
        filter: fact.fields?.filter,
      });
    } else if (fact.fact === "publish") {
      // A subscription is what starts a flow, not something a flow does; steps draw the queue handoff once.
      let pubList = publishByFile.get(fact.at.file);
      if (pubList === undefined) {
        pubList = [];
        publishByFile.set(fact.at.file, pubList);
      }
      pubList.push({ table: fact.topic, store: queuesFor(design, fact)[0], op: "write", line: fact.at.line });
      let list = lineHttpExternals.get(fact.at.file);
      if (list === undefined) {
        list = [];
        lineHttpExternals.set(fact.at.file, list);
      }
      list.push({ target: `queue:${fact.topic}`, line: fact.at.line, topic: fact.topic });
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
          list.push(httpEntry(fact, target));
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
  const graphMeta: { entry: GraphFn; flow: MapFlow }[] = [];
  const flowMeta: { handlerName: string | undefined; endLine: number | undefined; flow: MapFlow }[] = [];
  const impactSets = new Map<string, { reads: Set<string>; writes: Set<string>; deletes: Set<string> }>();

  for (const f of endpointFacts) {
    const where = place(f.at.file);
    if (where === undefined) continue;
    const trigger = f.fact === "subscribe" ? "topic" : f.fact;
    const value =
      f.fact === "route"
        ? `${f.method} ${f.path}`
        : f.fact === "subscribe"
          ? resolveSettingName(f.topic, settings)
          : f.name;
    const key = `${where.service}\u0000${trigger}\u0000${value}`;
    if (seenFlow.has(key)) continue;
    seenFlow.add(key);

    const path = trigger === "route" && value.includes(" ") ? value.slice(value.indexOf(" ") + 1) : value;
    const isPage = trigger === "route" && !path.startsWith("/api");

    const handlerName = f.fact === "route" ? (f.handler ?? f.method) : f.fact === "action" ? f.name : undefined;
    // Code the JS tracer can't read is followed through the call graph, where it knows the entry's function.
    const entry =
      graph !== undefined && tracer?.getFileInfo(f.at.file) === undefined
        ? entryFn(graph, f.at.file, f.at.line, f.at.endLine)
        : undefined;
    const spans: ReachableSpan[] =
      graph !== undefined && entry !== undefined
        ? graphSpans(graph, entry, maxDepth)
        : tracer !== undefined
          ? tracer.reachableSpans(f.at.file, handlerName, f.at.line, f.at.endLine, isPage ? actionFiles : undefined)
          : fallbackSpans(f.at.file, f.at.line, f.at.endLine, importsByFile, maxDepth);

    const modules = [
      ...new Set(
        spans
          .map((s) => s.file)
          .filter(
            (file) => file !== f.at.file && !ASSET_EXT.test(file) && (isTestFile(f.at.file) || !isTestFile(file)),
          ),
      ),
    ];
    const tableAcc = new Map<
      string,
      {
        table: string;
        store: string | undefined;
        ops: Set<DataOp>;
        reads: Set<string>;
        writes: Set<string>;
        filters: Set<string>;
      }
    >();
    const accFor = (table: string, store: string | undefined) => {
      const resolved = resolveSettingName(table, settings);
      const key = `${store ?? ""}\u0000${resolved}`;
      let acc = tableAcc.get(key);
      if (acc === undefined) {
        acc = { table: resolved, store, ops: new Set(), reads: new Set(), writes: new Set(), filters: new Set() };
        tableAcc.set(key, acc);
      }
      return acc;
    };
    // A topic flow takes its messages from its queue, where the design has one for it.
    if (f.fact === "subscribe" && f.source !== "event") {
      for (const store of queuesFor(design, f)) accFor(f.topic, store).ops.add("read");
    }
    const externals = new Set<string>();

    for (const span of spans) {
      if (isPage && span.file !== f.at.file && actionFiles.has(span.file)) continue;
      for (const d of [...(dataByFile.get(span.file) ?? []), ...(publishByFile.get(span.file) ?? [])]) {
        if (d.line < span.startLine || d.line > span.endLine) continue;
        const acc = accFor(d.table, d.store);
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

    const tables: MapFlowTable[] = [...tableAcc.values()]
      .sort((a, b) => a.table.localeCompare(b.table) || (a.store ?? "").localeCompare(b.store ?? ""))
      .map((acc) => {
        const entry: MapFlowTable = { table: acc.table, ops: [...acc.ops].sort() };
        if (acc.store !== undefined) entry.store = acc.store;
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
      domain: domainOf(trigger, value, f.at.file, knownDomains, f.fact === "subscribe" ? f.source : undefined),
      trigger,
      value,
      ...(f.fact === "subscribe" && f.source !== undefined ? { source: f.source } : {}),
      file: f.at.file,
      line: f.at.line,
      modules,
      tables,
      externals: [...externals].sort(),
    };
    flows.push(flow);
    if (graph !== undefined && entry !== undefined) {
      graphMeta.push({ entry, flow });
    } else {
      flowMeta.push({ handlerName, endLine: f.at.endLine, flow });
    }
  }

  stitchExternals(lineHttpExternals, flows, settings);
  const calleeKeys = new WeakMap<MapFlowStep, string>();

  if (graph !== undefined) {
    for (const { entry, flow } of graphMeta) {
      const steps = graphSteps(
        graph,
        entry,
        {
          dataByFile,
          externalsByFile: lineHttpExternals,
          formatDb: (d, file) => formatDbStep(d, file, settings),
          formatExt: (e, file) => formatExtStep(e, file, settings),
          calleeKeys,
        },
        maxDepth,
      );
      if (steps.length > 0) flow.steps = steps;
    }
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
        maxDepth,
        calleeKeys,
        settings,
      );
      const steps =
        traced.steps.length === 0 && endLine !== undefined && tracer.getFileInfo(flow.file) === undefined
          ? spanSteps(flow.file, flow.line, endLine, dataByFile, lineHttpExternals, settings)
          : traced.steps;
      if (steps.length > 0) flow.steps = steps;
      if (traced.auth.length > 0) flow.auth = traced.auth;
    }
  } else {
    for (const { endLine, flow } of flowMeta) {
      if (endLine === undefined) continue;
      const steps = spanSteps(flow.file, flow.line, endLine, dataByFile, lineHttpExternals, settings);
      if (steps.length > 0) flow.steps = steps;
    }
  }

  synthesizeApiPageSteps(flows);

  flows.sort((a, b) => a.domain.localeCompare(b.domain) || a.value.localeCompare(b.value));
  if (options?.fold !== false) {
    foldFlows(flows, calleeKeys, options?.fold);
  }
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
