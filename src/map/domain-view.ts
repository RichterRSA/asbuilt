import type { Design } from "../design/check.ts";
import type { MapFlow } from "./flows.ts";
import type { MapEdge, MapEndpoint, MapNode, MapView } from "./model.ts";
import { buildBoundaryNode, type DiffIndex, makeEdge, makeNode } from "./model-helpers.ts";

/** Builds a vertical-slice Domain/Feature view grouping traced endpoints with their touched datastores & externals. */
export function buildDomainView(
  design: Design,
  flows: readonly MapFlow[],
  index: DiffIndex,
  drillableStores: ReadonlySet<string>,
): MapView | undefined {
  const byDomain = new Map<string, MapFlow[]>();
  for (const flow of flows) {
    const list = byDomain.get(flow.domain) ?? [];
    list.push(flow);
    byDomain.set(flow.domain, list);
  }
  if (byDomain.size < 2) return undefined;

  const nodes: MapNode[] = [];
  const edges: MapEdge[] = [];
  const nodeRefs = new Set<string>();

  const tableToStore = new Map<string, string>();
  const storeIds = Object.keys(design.system.datastores ?? {});
  for (const [storeId, ds] of Object.entries(design.system.datastores ?? {})) {
    for (const col of Object.keys(ds.collections ?? {})) tableToStore.set(col, storeId);
  }
  const defaultStore = storeIds.length === 1 ? storeIds[0] : undefined;

  const ensureBoundary = (ref: string) => {
    if (nodeRefs.has(ref)) return;
    const bNode = buildBoundaryNode(ref, design, index);
    if (bNode.kind === "datastore" && drillableStores.has(ref.slice("datastore:".length))) {
      bNode.drillable = true;
      bNode.height = 86;
    }
    nodes.push(bNode);
    nodeRefs.add(ref);
  };

  for (const [domain, list] of [...byDomain.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const ref = `domain:${domain}`;
    const endpoints: MapEndpoint[] = list.map((f) => ({
      ref: `endpoint:${f.service}/${f.id}`,
      trigger: f.trigger,
      value: f.value,
    }));
    const tablesByStore = new Map<string, Set<string>>();
    const externals = new Set<string>();

    for (const f of list) {
      for (const t of f.tables) {
        const storeId = tableToStore.get(t.table) ?? defaultStore;
        if (storeId === undefined) continue;
        let set = tablesByStore.get(storeId);
        if (set === undefined) {
          set = new Set();
          tablesByStore.set(storeId, set);
        }
        set.add(t.table);
      }
      for (const ext of f.externals) externals.add(ext);
    }

    const totalTables = [...tablesByStore.values()].reduce((acc, s) => acc + s.size, 0);
    nodes.push(
      makeNode({
        ref,
        kind: "domain",
        label: domain,
        sublabel: `${endpoints.length} ep${totalTables > 0 ? ` · ${totalTables} tbl` : ""}`,
        endpoints,
        counts: {
          endpoints: endpoints.length,
          ...(totalTables > 0 ? { collections: totalTables } : {}),
        },
      }),
    );
    nodeRefs.add(ref);

    for (const [storeId, tables] of [...tablesByStore.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const storeRef = `datastore:${storeId}`;
      ensureBoundary(storeRef);
      edges.push(makeEdge(edges.length, ref, storeRef, "driver", undefined, undefined, { tables: [...tables].sort() }));
    }
    for (const extRef of [...externals].sort()) {
      ensureBoundary(extRef);
      edges.push(
        makeEdge(edges.length, ref, extRef, extRef.startsWith("external:") ? "sdk" : "http", undefined, undefined),
      );
    }
  }

  return { id: "domains", title: "Domains", nodes, edges };
}

/** Arranges domain nodes in a 4-column grid on the left and target datastores/externals in a column on the right. */
export function layoutDomainView(view: MapView): MapView {
  const domains = view.nodes.filter((n) => n.kind === "domain").sort((a, b) => a.label.localeCompare(b.label));
  const targets = view.nodes.filter((n) => n.kind !== "domain").sort((a, b) => a.label.localeCompare(b.label));
  if (domains.length === 0) return view;

  const cols = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(domains.length))));
  const gapX = 32;
  const gapY = 24;
  const pad = 64;
  const colWidths = new Array<number>(cols).fill(0);
  domains.forEach((n, idx) => {
    const col = idx % cols;
    colWidths[col] = Math.max(colWidths[col] ?? 0, n.width);
  });

  const colX: number[] = [];
  let cx = pad;
  for (let c = 0; c < cols; c++) {
    colX.push(cx);
    cx += (colWidths[c] ?? 0) + gapX;
  }

  const placed: MapNode[] = [];
  let cy = pad;
  for (let i = 0; i < domains.length; i += cols) {
    const row = domains.slice(i, i + cols);
    const rowH = Math.max(...row.map((n) => n.height));
    row.forEach((n, col) => {
      placed.push({ ...n, x: colX[col] ?? pad, y: cy });
    });
    cy += rowH + gapY;
  }

  const totalDomainH = cy - pad - gapY;
  const targetH = targets.reduce((acc, n) => acc + n.height, 0) + Math.max(0, targets.length - 1) * 32;
  let ty = pad + Math.max(0, Math.round((totalDomainH - targetH) / 2));
  const tx = cx + 100;
  for (const t of targets) {
    placed.push({ ...t, x: tx, y: ty });
    ty += t.height + 32;
  }

  return { ...view, nodes: placed, edges: [...view.edges] };
}
