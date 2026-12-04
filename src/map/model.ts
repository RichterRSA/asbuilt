import type { Design } from "../design/check.ts";
import type { Fact } from "../facts/fact.ts";
import type { ServiceBlind } from "../scan/blind.ts";
import type { Diff, DiffProblem, State } from "../scan/diff.ts";
import type { Evidence, Scan, ScanConnection } from "../scan/scan.ts";
import type { MapDatastoreSchema, MapTableField, MapTableSchema } from "./db-schema.ts";
import { buildDomainView } from "./domain-view.ts";
import { type MapFlow, type MapTableImpact, type TraceOptions, traceFlows } from "./flows.ts";
import { collectRoutesByService, countStates, type DiffIndex } from "./model-helpers.ts";
import { buildServiceView } from "./service-view.ts";
import { buildSystemView } from "./system-view.ts";
import type { CodeGraph } from "./trace-graph.ts";
import type { SymbolTracer } from "./trace-symbols.ts";

export type MapNodeKind = "service" | "datastore" | "external" | "component" | "collection" | "table" | "domain";

export type MapEndpoint = {
  ref: string;
  trigger: string;
  value: string;
  component?: string;
  auth?: string;
  role?: string;
  cron?: string;
  once?: boolean;
  source?: string;
  about?: string;
  state?: State;
  evidence?: Evidence[];
};

export type MapCollection = {
  ref: string;
  name: string;
  about?: string;
  ops?: string;
  state?: State;
  evidence?: Evidence[];
};

export type MapNodeCounts = {
  components?: number;
  endpoints?: number;
  collections?: number;
  drift?: number;
  planned?: number;
};

export type MapNode = {
  ref: string;
  kind: MapNodeKind;
  label: string;
  sublabel?: string;
  repo?: string;
  role?: string;
  boundary?: boolean;
  drillable?: boolean;
  state?: State;
  about?: string;
  paths?: string[];
  detect?: string[];
  endpoints?: MapEndpoint[];
  collections?: MapCollection[];
  fields?: MapTableField[];
  impact?: MapTableImpact;
  evidence?: Evidence[];
  counts?: MapNodeCounts;
  blind?: ServiceBlind;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type MapPoint = { x: number; y: number };
export type MapGroup = { id: string; label: string; x: number; y: number; width: number; height: number };

export type MapEdgeReverse = {
  id: string;
  via?: string;
  about?: string;
  state?: State;
  evidence?: Evidence[];
  calls?: string[];
  routes?: string[];
};

export type MapEdge = {
  id: string;
  from: string;
  to: string;
  via?: string;
  about?: string;
  state?: State;
  evidence?: Evidence[];
  calls?: string[];
  routes?: string[];
  tables?: string[];
  relations?: string[];
  fromField?: string;
  toField?: string;
  hub?: boolean;
  bidirectional?: boolean;
  reverse?: MapEdgeReverse;
  points?: MapPoint[];
  labelPos?: MapPoint;
};

export type MapView = {
  id: string;
  title: string;
  subtitle?: string;
  nodes: MapNode[];
  edges: MapEdge[];
  groups?: MapGroup[];
};

export type MapData = {
  system: string;
  about?: string;
  hasDiff: boolean;
  counts?: Partial<Record<State, number>>;
  problems?: DiffProblem[];
  enums?: Record<string, string[]>;
  flows?: MapFlow[];
  blind?: Record<string, ServiceBlind>;
  views: {
    system: MapView;
    domains?: MapView;
    services: Record<string, MapView>;
    datastores: Record<string, MapView>;
  };
};

export type MapBuildOptions = {
  diff?: Diff | undefined;
  scan?: Scan | undefined;
  facts?: readonly Fact[] | undefined;
  tracer?: SymbolTracer | undefined;
  /** The call graph of code the tracer doesn't read: Python, AL. */
  graph?: CodeGraph | undefined;
  schemas?: Record<string, MapDatastoreSchema | MapTableSchema[]> | undefined;
  trace?: TraceOptions | undefined;
};

/** Builds the serializable system, domain, service, and datastore graph views from a design & optional code data. */
export function buildMapData(design: Design, diffOrOptions?: Diff | MapBuildOptions): MapData {
  const opts: MapBuildOptions =
    diffOrOptions === undefined ? {} : "items" in diffOrOptions ? { diff: diffOrOptions } : diffOrOptions;
  const diffResult = opts.diff;
  const index: DiffIndex = {
    items: new Map((diffResult?.items ?? []).map((item) => [item.ref, item])),
    connections: new Map((diffResult?.connections ?? []).map((conn) => [conn.ref, conn])),
  };
  const scanConns = new Map<string, ScanConnection>();
  for (const c of [...(opts.scan?.connections ?? []), ...(opts.scan?.inner ?? [])]) {
    scanConns.set(`${c.from} ${c.to}`, c);
  }

  const traced =
    opts.facts !== undefined ? traceFlows(design, opts.facts, opts.tracer, opts.graph, opts.trace) : undefined;
  const routesByService = collectRoutesByService(design);
  const datastoreViews: Record<string, MapView> = {};
  const allEnums: Record<string, string[]> = {};
  const systemView = buildSystemView(
    design,
    diffResult,
    index,
    opts.schemas,
    scanConns,
    routesByService,
    datastoreViews,
    allEnums,
    traced?.tableImpact,
    opts.scan,
  );
  const serviceViews: Record<string, MapView> = {};
  const drillableStores = new Set(Object.keys(datastoreViews));

  for (const node of systemView.nodes) {
    if (node.kind !== "service" || node.drillable !== true) continue;
    const serviceId = node.ref.slice("service:".length);
    serviceViews[serviceId] = buildServiceView(
      serviceId,
      design,
      diffResult,
      index,
      scanConns,
      routesByService,
      drillableStores,
    );
  }

  const domainsView = traced !== undefined ? buildDomainView(design, traced.flows, index, drillableStores) : undefined;

  const data: MapData = {
    system: design.system.system,
    hasDiff: diffResult !== undefined,
    views: {
      system: systemView,
      ...(domainsView !== undefined ? { domains: domainsView } : {}),
      services: serviceViews,
      datastores: datastoreViews,
    },
  };
  if (design.system.about !== undefined) data.about = design.system.about;
  if (Object.keys(allEnums).length > 0) data.enums = allEnums;
  if (traced !== undefined && traced.flows.length > 0) data.flows = traced.flows;
  if (diffResult !== undefined) {
    data.counts = countStates([...diffResult.items, ...diffResult.connections]);
    if (diffResult.problems.length > 0) data.problems = diffResult.problems;
  }
  if (opts.scan !== undefined) {
    const blind: Record<string, ServiceBlind> = {};
    for (const [id, svc] of Object.entries(opts.scan.services)) {
      if (svc.blind !== undefined) blind[id] = svc.blind;
    }
    if (Object.keys(blind).length > 0) data.blind = blind;
  }
  return data;
}
