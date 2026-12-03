import type { Design } from "../design/check.ts";
import type { Fact } from "../facts/fact.ts";
import type { Diff, DiffProblem, State } from "../scan/diff.ts";
import type { Evidence, Scan, ScanConnection } from "../scan/scan.ts";
import { buildDatastoreView } from "./datastore-view.ts";
import type { MapDatastoreSchema, MapTableField, MapTableSchema } from "./db-schema.ts";
import { buildDomainView } from "./domain-view.ts";
import { type MapFlow, type MapTableImpact, type TraceOptions, traceFlows } from "./flows.ts";
import {
  collectDatastoreCollections,
  collectRoutesByService,
  collectServiceEndpoints,
  countStates,
  type DiffIndex,
  formatDetect,
  makeEdge,
  makeNode,
} from "./model-helpers.ts";
import { buildServiceView } from "./service-view.ts";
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
  x: number;
  y: number;
  width: number;
  height: number;
};

export type MapPoint = { x: number; y: number };
export type MapGroup = { id: string; label: string; x: number; y: number; width: number; height: number };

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

function addDiffCounts(counts: MapNodeCounts, items: readonly { state?: State }[]): void {
  const drift = items.filter((i) => i.state === "drift").length;
  const planned = items.filter((i) => i.state === "planned").length;
  if (drift > 0) counts.drift = drift;
  if (planned > 0) counts.planned = planned;
}

function normalizeSchema(entry: MapDatastoreSchema | MapTableSchema[] | undefined): MapDatastoreSchema | undefined {
  return entry === undefined ? undefined : Array.isArray(entry) ? { tables: entry } : entry;
}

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
  return data;
}

function buildSystemView(
  design: Design,
  diffResult: Diff | undefined,
  index: DiffIndex,
  schemas: Record<string, MapDatastoreSchema | MapTableSchema[]> | undefined,
  scanConns: ReadonlyMap<string, ScanConnection>,
  routesByService: ReadonlyMap<string, string[]>,
  datastoreViews: Record<string, MapView>,
  allEnums: Record<string, string[]>,
  tableImpact: Readonly<Record<string, MapTableImpact>> | undefined,
): MapView {
  const nodes: MapNode[] = [];
  const edges: MapEdge[] = [];
  const nodeRefs = new Set<string>();

  const primaryRepoId = Object.entries(design.system.repos ?? {}).find(([, r]) => r.primary === true)?.[0];
  const serviceRepos = new Map<string, string>();
  for (const [id, service] of Object.entries(design.system.services)) {
    const repo = service.repo ?? primaryRepoId;
    if (repo !== undefined) serviceRepos.set(`service:${id}`, repo);
  }

  for (const [id, service] of Object.entries(design.system.services)) {
    const ref = `service:${id}`;
    const serviceFile = design.services[id];
    const endpoints = collectServiceEndpoints(id, serviceFile?.endpoints ?? [], diffResult, index);
    const componentKeys = Object.keys(serviceFile?.components ?? {});
    const hasInnerDrift = (diffResult?.connections ?? []).some((c) => c.ref.startsWith(`component:${id}/`));
    const drillable =
      componentKeys.length > 0 || endpoints.length > 0 || (serviceFile?.connections?.length ?? 0) > 0 || hasInnerDrift;

    const counts: MapNodeCounts = {};
    if (componentKeys.length > 0) counts.components = componentKeys.length;
    if (endpoints.length > 0) counts.endpoints = endpoints.length;
    if (diffResult !== undefined) {
      addDiffCounts(counts, [
        ...componentKeys.map((c) => index.items.get(`component:${id}/${c}`)).filter((i) => i !== undefined),
        ...endpoints,
      ]);
    }

    nodes.push(
      makeNode({
        ref,
        kind: "service",
        label: service.name ?? id,
        sublabel: service.kind,
        repo: serviceRepos.get(ref),
        role: service.kind,
        drillable,
        about: service.about,
        paths: service.paths,
        detect: formatDetect(service.detect),
        endpoints: endpoints.length > 0 ? endpoints : undefined,
        counts: Object.keys(counts).length > 0 ? counts : undefined,
        diffItem: index.items.get(ref),
      }),
    );
    nodeRefs.add(ref);
  }

  const datastoreRepos = new Map<string, string>();
  for (const [id, datastore] of Object.entries(design.system.datastores ?? {})) {
    const ref = `datastore:${id}`;
    const collections = collectDatastoreCollections(id, datastore.collections, diffResult, index);
    const dsSchema = normalizeSchema(schemas?.[id]);
    if (dsSchema?.enums !== undefined) Object.assign(allEnums, dsSchema.enums);
    const storeTables = dsSchema?.tables;
    const drillable = collections.length > 0 || (storeTables !== undefined && storeTables.length > 0);
    const uniqueNames = new Set([...collections.map((c) => c.name), ...(storeTables ?? []).map((t) => t.table)]);
    const counts: MapNodeCounts = {};
    if (uniqueNames.size > 0) counts.collections = uniqueNames.size;
    if (diffResult !== undefined) addDiffCounts(counts, collections);

    if (drillable) {
      datastoreViews[id] = buildDatastoreView(id, design, collections, storeTables, index, tableImpact);
    }

    const engine = datastore.engine ?? dsSchema?.provider;
    const dsRepos = new Set(
      (design.system.connections ?? [])
        .filter((c) => c.to === ref)
        .map((c) => serviceRepos.get(c.from))
        .filter((r): r is string => r !== undefined),
    );
    const dsRepo = dsRepos.size === 1 ? [...dsRepos][0] : undefined;
    if (dsRepo !== undefined) datastoreRepos.set(ref, dsRepo);
    nodes.push(
      makeNode({
        ref,
        kind: "datastore",
        label: id,
        sublabel: engine !== undefined ? `${datastore.kind} · ${engine}` : datastore.kind,
        repo: dsRepo,
        role: datastore.kind,
        drillable,
        about: datastore.about,
        detect: formatDetect(datastore.detect),
        collections: collections.length > 0 ? collections : undefined,
        counts: Object.keys(counts).length > 0 ? counts : undefined,
        diffItem: index.items.get(ref),
      }),
    );
    nodeRefs.add(ref);
  }

  for (const [id, external] of Object.entries(design.system.externals ?? {})) {
    const ref = `external:${id}`;
    const extRepos = new Set(
      Object.entries(design.system.datastores ?? {})
        .filter(([, ds]) => ds.in === ref)
        .map(([dsId]) => datastoreRepos.get(`datastore:${dsId}`))
        .filter((r): r is string => r !== undefined),
    );
    const extRepo = extRepos.size === 1 ? [...extRepos][0] : undefined;
    nodes.push(
      makeNode({
        ref,
        kind: "external",
        label: external.name ?? id,
        sublabel: "external",
        repo: extRepo,
        about: external.about,
        detect: formatDetect(external.detect),
        diffItem: index.items.get(ref),
      }),
    );
    nodeRefs.add(ref);
  }

  for (const item of diffResult?.items ?? []) {
    if (item.state !== "drift") continue;
    const isDs = item.ref.startsWith("datastore:~");
    const isExt = !isDs && item.ref.startsWith("external:~");
    if (!isDs && !isExt) continue;
    const kind = isDs ? "datastore" : "external";
    nodes.push(
      makeNode({ ref: item.ref, kind, label: item.ref.slice(kind.length + 1), sublabel: kind, diffItem: item }),
    );
    nodeRefs.add(item.ref);
  }

  const edgeKeys = new Set<string>();
  for (const conn of design.system.connections ?? []) {
    const key = `${conn.from} ${conn.to}`;
    edgeKeys.add(key);
    const calls = scanConns.get(key)?.calls;
    const routes = conn.via === "http" ? routesByService.get(conn.to) : undefined;
    edges.push(
      makeEdge(edges.length, conn.from, conn.to, conn.via, conn.about, index.connections.get(key), { calls, routes }),
    );
  }

  for (const [id, datastore] of Object.entries(design.system.datastores ?? {})) {
    if (datastore.in !== undefined && nodeRefs.has(datastore.in)) {
      edges.push(makeEdge(edges.length, `datastore:${id}`, datastore.in, "in", undefined, undefined));
    }
  }

  for (const conn of diffResult?.connections ?? []) {
    if (conn.state !== "drift" || edgeKeys.has(conn.ref)) continue;
    const space = conn.ref.indexOf(" ");
    if (space < 0) continue;
    const from = conn.ref.slice(0, space);
    const to = conn.ref.slice(space + 1);
    if (nodeRefs.has(from) && nodeRefs.has(to)) {
      edges.push(
        makeEdge(edges.length, from, to, undefined, undefined, conn, { calls: scanConns.get(conn.ref)?.calls }),
      );
    }
  }

  const view: MapView = { id: "system", title: design.system.system, nodes, edges };
  if (design.system.about !== undefined) view.subtitle = design.system.about;
  return view;
}
