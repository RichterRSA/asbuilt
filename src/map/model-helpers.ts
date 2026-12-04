import type { Design } from "../design/check.ts";
import { endpointId } from "../design/ids.ts";
import type { Detect, Endpoint } from "../design/schema.ts";
import type { ServiceBlind } from "../scan/blind.ts";
import type { Diff, DiffItem, State } from "../scan/diff.ts";
import type { MapTableField } from "./db-schema.ts";
import type { MapTableImpact } from "./flows.ts";
import type { MapCollection, MapEdge, MapEndpoint, MapNode, MapNodeCounts, MapNodeKind } from "./model.ts";

export type DiffIndex = {
  items: Map<string, DiffItem>;
  connections: Map<string, DiffItem>;
};

export function buildBoundaryNode(ref: string, design: Design, index: DiffIndex): MapNode {
  const colon = ref.indexOf(":");
  const kindRaw = colon < 0 ? "external" : ref.slice(0, colon);
  const rest = colon < 0 ? ref : ref.slice(colon + 1);
  const diffItem = index.items.get(ref);

  if (kindRaw === "collection") {
    const slash = rest.indexOf("/");
    const storeId = slash < 0 ? "" : rest.slice(0, slash);
    const name = slash < 0 ? rest : rest.slice(slash + 1);
    const about = design.system.datastores?.[storeId]?.collections?.[name]?.about;
    const shown = collectionLabel(name, storeId !== "" ? `collection · ${storeId}` : "collection", about);
    return makeNode({
      ref,
      kind: "collection",
      ...shown,
      boundary: true,
      diffItem,
    });
  }
  if (kindRaw === "datastore") {
    const ds = design.system.datastores?.[rest];
    return makeNode({
      ref,
      kind: "datastore",
      label: rest,
      sublabel: ds?.engine !== undefined ? `${ds.kind} · ${ds.engine}` : (ds?.kind ?? "datastore"),
      role: ds?.kind,
      boundary: true,
      about: ds?.about,
      diffItem,
    });
  }
  if (kindRaw === "external") {
    const ext = design.system.externals?.[rest];
    return makeNode({
      ref,
      kind: "external",
      label: ext?.name ?? rest,
      sublabel: "external",
      boundary: true,
      about: ext?.about,
      diffItem,
    });
  }
  if (kindRaw === "service") {
    const svc = design.system.services[rest];
    return makeNode({
      ref,
      kind: "service",
      label: svc?.name ?? rest,
      sublabel: svc?.kind ?? "service",
      role: svc?.kind,
      boundary: true,
      about: svc?.about,
      diffItem,
    });
  }
  const slash = rest.indexOf("/");
  const parent = slash < 0 ? "" : rest.slice(0, slash);
  const name = slash < 0 ? rest : rest.slice(slash + 1);
  return makeNode({
    ref,
    kind: "component",
    label: name,
    sublabel: parent !== "" ? `component · ${parent}` : "component",
    boundary: true,
    diffItem,
  });
}

export function collectServiceEndpoints(
  serviceId: string,
  designed: Endpoint[],
  diffResult: Diff | undefined,
  index: DiffIndex,
): MapEndpoint[] {
  const result: MapEndpoint[] = [];
  const seen = new Set<string>();

  for (const ep of designed) {
    const id = endpointId(ep);
    const ref = `endpoint:${serviceId}/${id}`;
    seen.add(ref);
    const trigger =
      ep.route !== undefined
        ? "route"
        : ep.schedule !== undefined
          ? "schedule"
          : ep.topic !== undefined
            ? "topic"
            : "action";
    const value = ep.route ?? ep.schedule ?? ep.topic ?? ep.action ?? id;
    const item = index.items.get(ref);
    const entry: MapEndpoint = { ref, trigger, value, component: ep.component };
    if (ep.auth !== undefined) entry.auth = ep.auth;
    if (ep.role !== undefined) entry.role = ep.role;
    if (ep.cron !== undefined) entry.cron = ep.cron;
    if (ep.once !== undefined) entry.once = ep.once;
    if (ep.source !== undefined) entry.source = ep.source;
    if (ep.about !== undefined) entry.about = ep.about;
    if (item !== undefined) {
      entry.state = item.state;
      if (item.evidence !== undefined) entry.evidence = item.evidence;
    }
    result.push(entry);
  }

  for (const item of diffResult?.items ?? []) {
    if (item.state !== "drift" || seen.has(item.ref)) continue;
    if (!item.ref.startsWith(`endpoint:${serviceId}/`)) continue;
    const entry: MapEndpoint = {
      ref: item.ref,
      trigger: item.endpoint?.trigger ?? "route",
      value: item.endpoint?.value ?? item.detail ?? item.ref.slice(`endpoint:${serviceId}/`.length),
      state: item.state,
    };
    if (item.evidence !== undefined) entry.evidence = item.evidence;
    result.push(entry);
  }

  return result;
}

export function collectDatastoreCollections(
  storeId: string,
  designed: Record<string, { about?: string | undefined }> | undefined,
  diffResult: Diff | undefined,
  index: DiffIndex,
): MapCollection[] {
  const result: MapCollection[] = [];
  const seen = new Set<string>();

  for (const [name, col] of Object.entries(designed ?? {})) {
    const ref = `collection:${storeId}/${name}`;
    seen.add(ref);
    const item = index.items.get(ref);
    const entry: MapCollection = { ref, name };
    if (col.about !== undefined) entry.about = col.about;
    if (item !== undefined) {
      entry.state = item.state;
      if (item.detail !== undefined) entry.ops = item.detail;
      if (item.evidence !== undefined) entry.evidence = item.evidence;
    }
    result.push(entry);
  }

  for (const item of diffResult?.items ?? []) {
    if (item.state !== "drift" || seen.has(item.ref)) continue;
    if (!item.ref.startsWith(`collection:${storeId}/`)) continue;
    const name = item.ref.slice(`collection:${storeId}/`.length);
    const entry: MapCollection = { ref: item.ref, name, state: item.state };
    if (item.detail !== undefined) entry.ops = item.detail;
    if (item.evidence !== undefined) entry.evidence = item.evidence;
    result.push(entry);
  }

  return result;
}

export type NodeInput = {
  ref: string;
  kind: MapNodeKind;
  label: string;
  sublabel?: string | undefined;
  repo?: string | undefined;
  role?: string | undefined;
  boundary?: boolean | undefined;
  drillable?: boolean | undefined;
  about?: string | undefined;
  paths?: string[] | undefined;
  detect?: string[] | undefined;
  endpoints?: MapEndpoint[] | undefined;
  collections?: MapCollection[] | undefined;
  fields?: MapTableField[] | undefined;
  impact?: MapTableImpact | undefined;
  counts?: MapNodeCounts | undefined;
  blind?: ServiceBlind | undefined;
  diffItem?: DiffItem | undefined;
};

export function makeNode(input: NodeInput): MapNode {
  const hasBadges =
    input.counts !== undefined &&
    ((input.counts.components ?? 0) > 0 ||
      (input.counts.endpoints ?? 0) > 0 ||
      (input.counts.collections ?? 0) > 0 ||
      (input.counts.drift ?? 0) > 0 ||
      (input.counts.planned ?? 0) > 0);
  const isTable = input.kind === "table" && input.fields !== undefined && input.fields.length > 0;
  const fieldCount = isTable ? (input.fields?.length ?? 0) : 0;
  const width = isTable
    ? Math.max(236, Math.min(340, input.label.length * 8.5 + 88))
    : Math.max(196, Math.min(380, input.label.length * 8.5 + 88));
  const wraps = !isTable && input.label.length > 34;
  const baseH = hasBadges || input.drillable === true ? 86 : 70;
  const height = isTable ? Math.max(54, 36 + fieldCount * 20 + 8) : baseH + (wraps ? 18 : 0);

  const node: MapNode = {
    ref: input.ref,
    kind: input.kind,
    label: input.label,
    x: 0,
    y: 0,
    width,
    height,
  };
  if (input.sublabel !== undefined) node.sublabel = input.sublabel;
  if (input.repo !== undefined) node.repo = input.repo;
  if (input.role !== undefined) node.role = input.role;
  if (input.boundary === true) node.boundary = true;
  if (input.drillable === true) node.drillable = true;
  if (input.about !== undefined) node.about = input.about;
  if (input.paths !== undefined && input.paths.length > 0) node.paths = input.paths;
  if (input.detect !== undefined && input.detect.length > 0) node.detect = input.detect;
  if (input.endpoints !== undefined) node.endpoints = input.endpoints;
  if (input.collections !== undefined) node.collections = input.collections;
  if (input.fields !== undefined) node.fields = input.fields;
  if (input.impact !== undefined) node.impact = input.impact;
  if (input.counts !== undefined) node.counts = input.counts;
  if (input.blind !== undefined) node.blind = input.blind;
  if (input.diffItem !== undefined) {
    node.state = input.diffItem.state;
    if (input.diffItem.evidence !== undefined) node.evidence = input.diffItem.evidence;
  }
  return node;
}

export type EdgeExtras = {
  calls?: string[] | undefined;
  routes?: string[] | undefined;
  tables?: string[] | undefined;
  relations?: string[] | undefined;
  fromField?: string | undefined;
  toField?: string | undefined;
  hub?: boolean | undefined;
};

export function makeEdge(
  seq: number,
  from: string,
  to: string,
  via: string | undefined,
  about: string | undefined,
  diffItem: DiffItem | undefined,
  extras?: EdgeExtras,
): MapEdge {
  const edge: MapEdge = { id: `e${seq}`, from, to };
  if (via !== undefined) edge.via = via;
  if (about !== undefined) edge.about = about;
  if (diffItem !== undefined) {
    edge.state = diffItem.state;
    if (diffItem.evidence !== undefined) edge.evidence = diffItem.evidence;
  }
  if (extras?.calls !== undefined && extras.calls.length > 0) edge.calls = extras.calls;
  if (extras?.routes !== undefined && extras.routes.length > 0) edge.routes = extras.routes;
  if (extras?.tables !== undefined && extras.tables.length > 0) edge.tables = extras.tables;
  if (extras?.relations !== undefined && extras.relations.length > 0) edge.relations = extras.relations;
  if (extras?.fromField !== undefined) edge.fromField = extras.fromField;
  if (extras?.toField !== undefined) edge.toField = extras.toField;
  if (extras?.hub === true) edge.hub = true;
  return edge;
}

export function formatDetect(detect: Detect | undefined): string[] | undefined {
  if (detect === undefined || detect.length === 0) return undefined;
  return detect
    .map((entry) => {
      if ("package" in entry && typeof entry.package === "string") return entry.package;
      if ("env" in entry && typeof entry.env === "string") return `env:${entry.env}`;
      if ("host" in entry && typeof entry.host === "string") return `host:${entry.host}`;
      return "";
    })
    .filter((s) => s.length > 0);
}

export function countStates(items: readonly DiffItem[]): Partial<Record<State, number>> {
  const counts: Partial<Record<State, number>> = {};
  for (const item of items) {
    counts[item.state] = (counts[item.state] ?? 0) + 1;
  }
  return counts;
}

/**
 * How a collection is shown. One an app setting names (`${INGESTION_QUEUE_NAME}`) goes by the setting's name, and says
 * that its real name is in the deployment's settings.
 */
export function collectionLabel(
  name: string,
  sublabel: string | undefined,
  about: string | undefined,
): { label: string; sublabel?: string; about?: string } {
  const setting = /^\$\{(.+)\}$/.exec(name)?.[1];
  if (setting === undefined) {
    return { label: name, ...(sublabel === undefined ? {} : { sublabel }), ...(about === undefined ? {} : { about }) };
  }
  return {
    label: setting,
    sublabel: sublabel === undefined ? "app setting" : `app setting · ${sublabel}`,
    about: about ?? `Named by the app setting ${setting}: the real name is in the deployment's settings.`,
  };
}

export function collectRoutesByService(design: Design): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const [id, file] of Object.entries(design.services)) {
    const routes = (file.endpoints ?? []).map((ep) => ep.route).filter((r): r is string => r !== undefined);
    if (routes.length > 0) map.set(`service:${id}`, routes);
  }
  return map;
}

/** Merges reciprocal `A -> B` and `B -> A` edges into a single `bidirectional` edge with `reverse` metadata. */
export function mergeBidirectionalEdges(edges: readonly MapEdge[]): MapEdge[] {
  const score = (e: MapEdge) => (e.routes?.length ?? 0) + (e.calls?.length ?? 0);
  const byPair = new Map<string, MapEdge>();
  for (const e of edges) {
    if (e.from !== e.to && e.fromField === undefined && e.toField === undefined) {
      byPair.set(`${e.from}\u0000${e.to}`, e);
    }
  }
  const handled = new Set<string>();
  const out: MapEdge[] = [];
  for (const e of edges) {
    if (handled.has(e.id)) continue;
    const rev =
      e.from !== e.to && e.fromField === undefined && e.toField === undefined
        ? byPair.get(`${e.to}\u0000${e.from}`)
        : undefined;
    if (rev === undefined || handled.has(rev.id)) {
      handled.add(e.id);
      out.push(e);
      continue;
    }
    const eWins = score(e) > score(rev) || (score(e) === score(rev) && e.from.localeCompare(rev.from) <= 0);
    const primary = eWins ? e : rev;
    const secondary = eWins ? rev : e;
    handled.add(primary.id);
    handled.add(secondary.id);
    const revInfo: NonNullable<MapEdge["reverse"]> = { id: secondary.id };
    if (secondary.via !== undefined) revInfo.via = secondary.via;
    if (secondary.about !== undefined) revInfo.about = secondary.about;
    if (secondary.state !== undefined) revInfo.state = secondary.state;
    if (secondary.evidence !== undefined) revInfo.evidence = secondary.evidence;
    if (secondary.calls !== undefined) revInfo.calls = secondary.calls;
    if (secondary.routes !== undefined) revInfo.routes = secondary.routes;
    out.push({ ...primary, bidirectional: true, reverse: revInfo });
  }
  return out;
}

/** Formats the pill label for an edge, combining both directions when bidirectional. */
export function formatEdgePill(e: MapEdge): string | undefined {
  const fwdCount = (e.routes?.length ?? 0) + (e.calls?.length ?? 0);
  if (e.bidirectional !== true || e.reverse === undefined) {
    if (e.via !== undefined) return fwdCount > 0 ? `${e.via} · ${fwdCount}` : e.via;
    return fwdCount > 0 ? `${fwdCount}` : undefined;
  }
  const revCount = (e.reverse.routes?.length ?? 0) + (e.reverse.calls?.length ?? 0);
  const total = fwdCount + revCount;
  if (e.via !== undefined && e.reverse.via !== undefined && e.via !== e.reverse.via) {
    return `${e.via} ↔ ${e.reverse.via}`;
  }
  const via = e.via ?? e.reverse.via;
  if (via !== undefined) return total > 0 ? `${via} · ${total} ↔` : `${via} ↔`;
  return total > 0 ? `${total} ↔` : "↔";
}
