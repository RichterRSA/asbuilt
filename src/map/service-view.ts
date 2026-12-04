import type { Design } from "../design/check.ts";
import type { Diff, DiffItem } from "../scan/diff.ts";
import type { ScanConnection } from "../scan/scan.ts";
import type { MapEdge, MapEndpoint, MapNode, MapNodeCounts, MapView } from "./model.ts";
import {
  buildBoundaryNode,
  collectServiceEndpoints,
  type DiffIndex,
  makeEdge,
  makeNode,
  mergeBidirectionalEdges,
} from "./model-helpers.ts";

/** Builds a focused internal view for a single service, collapsing >4 collection fan-outs. */
export function buildServiceView(
  serviceId: string,
  design: Design,
  diffResult: Diff | undefined,
  index: DiffIndex,
  scanConns: ReadonlyMap<string, ScanConnection>,
  routesByService: ReadonlyMap<string, string[]>,
  drillableStores: ReadonlySet<string>,
): MapView {
  const service = design.system.services[serviceId];
  const file = design.services[serviceId];
  const nodes: MapNode[] = [];
  const edges: MapEdge[] = [];
  const nodeRefs = new Set<string>();

  const endpoints = collectServiceEndpoints(serviceId, file?.endpoints ?? [], diffResult, index);
  const endpointsByComp = new Map<string, MapEndpoint[]>();
  const unassignedDrift: MapEndpoint[] = [];

  for (const ep of endpoints) {
    if (ep.component !== undefined && Object.hasOwn(file?.components ?? {}, ep.component)) {
      const list = endpointsByComp.get(ep.component) ?? [];
      list.push(ep);
      endpointsByComp.set(ep.component, list);
    } else {
      unassignedDrift.push(ep);
    }
  }

  for (const [compId, comp] of Object.entries(file?.components ?? {})) {
    const ref = `component:${serviceId}/${compId}`;
    const compEndpoints = endpointsByComp.get(compId) ?? [];
    const counts: MapNodeCounts = {};
    if (compEndpoints.length > 0) counts.endpoints = compEndpoints.length;
    nodes.push(
      makeNode({
        ref,
        kind: "component",
        label: compId,
        sublabel: "component",
        about: comp.about,
        paths: comp.paths,
        endpoints: compEndpoints.length > 0 ? compEndpoints : undefined,
        counts: Object.keys(counts).length > 0 ? counts : undefined,
        diffItem: index.items.get(ref),
      }),
    );
    nodeRefs.add(ref);
  }

  if (unassignedDrift.length > 0) {
    const ref = `component:${serviceId}/~drift`;
    nodes.push(
      makeNode({
        ref,
        kind: "component",
        label: "Unassigned drift",
        sublabel: "endpoints in code",
        endpoints: unassignedDrift,
        counts: { endpoints: unassignedDrift.length, drift: unassignedDrift.length },
        diffItem: { ref, state: "drift" },
      }),
    );
    nodeRefs.add(ref);
  }

  const ensureBoundaryNode = (ref: string) => {
    if (nodeRefs.has(ref)) return;
    const bNode = buildBoundaryNode(ref, design, index);
    if (bNode.kind === "datastore" && drillableStores.has(ref.slice("datastore:".length))) {
      bNode.drillable = true;
      bNode.height = 86;
    }
    nodes.push(bNode);
    nodeRefs.add(ref);
  };

  type RawConn = {
    from: string;
    to: string;
    via?: string | undefined;
    about?: string | undefined;
    diff?: DiffItem | undefined;
  };
  const rawConns: RawConn[] = [];
  const edgeKeys = new Set<string>();

  for (const conn of file?.connections ?? []) {
    const key = `${conn.from} ${conn.to}`;
    edgeKeys.add(key);
    rawConns.push({ from: conn.from, to: conn.to, via: conn.via, about: conn.about, diff: index.connections.get(key) });
  }
  for (const conn of diffResult?.connections ?? []) {
    if (conn.state !== "drift" || edgeKeys.has(conn.ref)) continue;
    if (!conn.ref.startsWith(`component:${serviceId}/`)) continue;
    const space = conn.ref.indexOf(" ");
    if (space < 0) continue;
    rawConns.push({ from: conn.ref.slice(0, space), to: conn.ref.slice(space + 1), diff: conn });
  }

  // Collapse fan-out when a single component connects to > 4 collections of the same datastore.
  const colGroups = new Map<string, RawConn[]>();
  const passthrough: RawConn[] = [];
  for (const rc of rawConns) {
    if (rc.to.startsWith("collection:")) {
      const store = rc.to.slice("collection:".length).split("/")[0] ?? "";
      const gk = `${rc.from}\u0000${store}`;
      const list = colGroups.get(gk) ?? [];
      list.push(rc);
      colGroups.set(gk, list);
    } else {
      passthrough.push(rc);
    }
  }

  for (const rc of passthrough) {
    const key = `${rc.from} ${rc.to}`;
    ensureBoundaryNode(rc.from);
    ensureBoundaryNode(rc.to);
    edges.push(
      makeEdge(edges.length, rc.from, rc.to, rc.via, rc.about, rc.diff, {
        calls: scanConns.get(key)?.calls,
        routes: routesByService.get(rc.to),
      }),
    );
  }

  for (const [gk, list] of colGroups) {
    if (list.length > 4) {
      const [from = "", store = ""] = gk.split("\u0000");
      const storeRef = `datastore:${store}`;
      ensureBoundaryNode(from);
      ensureBoundaryNode(storeRef);
      const tables = list.map((c) => c.to.slice(`collection:${store}/`.length)).sort();
      const hasDrift = list.some((c) => c.diff?.state === "drift");
      edges.push(
        makeEdge(
          edges.length,
          from,
          storeRef,
          "driver",
          undefined,
          hasDrift ? { ref: `${from} ${storeRef}`, state: "drift" } : undefined,
          { tables },
        ),
      );
    } else {
      for (const rc of list) {
        ensureBoundaryNode(rc.from);
        ensureBoundaryNode(rc.to);
        edges.push(makeEdge(edges.length, rc.from, rc.to, rc.via, rc.about, rc.diff));
      }
    }
  }

  const view: MapView = {
    id: `service:${serviceId}`,
    title: service?.name ?? serviceId,
    nodes,
    edges: mergeBidirectionalEdges(edges),
  };
  if (service?.about !== undefined) view.subtitle = service.about;
  else if (service !== undefined) view.subtitle = service.kind;
  return view;
}
