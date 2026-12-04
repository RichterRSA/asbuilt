import type { Design } from "../design/check.ts";
import type { ScanConnection } from "../scan/scan.ts";
import type { MapTableSchema } from "./db-schema.ts";
import type { MapTableImpact } from "./flows.ts";
import type { MapCollection, MapEdge, MapNode, MapView } from "./model.ts";
import { buildBoundaryNode, collectionLabel, type DiffIndex, makeEdge, makeNode } from "./model-helpers.ts";

/** Builds a focused datastore view: ER diagram when schemas exist, or collections + component callers. */
export function buildDatastoreView(
  storeId: string,
  design: Design,
  collections: MapCollection[],
  schemas: readonly MapTableSchema[] | undefined,
  index: DiffIndex,
  tableImpact?: Readonly<Record<string, MapTableImpact>>,
  scanConns?: ReadonlyMap<string, ScanConnection>,
): MapView {
  const ds = design.system.datastores?.[storeId];
  const nodes: MapNode[] = [];
  const edges: MapEdge[] = [];
  const nodeRefs = new Set<string>();
  const colByRef = new Map(collections.map((c) => [c.ref, c]));

  if (schemas !== undefined && schemas.length > 0) {
    for (const table of schemas) {
      const ref = `collection:${storeId}/${table.table}`;
      const col = colByRef.get(ref);
      const diffItem = index.items.get(ref);
      nodes.push(
        makeNode({
          ref,
          kind: "table",
          label: table.table,
          sublabel: table.model !== table.table ? table.model : undefined,
          about: col?.about,
          fields: table.fields,
          impact: tableImpact?.[table.table],
          diffItem,
        }),
      );
      nodeRefs.add(ref);
    }

    for (const col of collections) {
      if (nodeRefs.has(col.ref)) continue;
      nodes.push(
        makeNode({
          ref: col.ref,
          kind: "table",
          ...collectionLabel(col.name, col.ops, col.about),
          diffItem: index.items.get(col.ref),
        }),
      );
      nodeRefs.add(col.ref);
    }

    type RelEntry = { from: string; to: string; fromField: string; toField: string };
    const seenRels = new Map<string, RelEntry>();
    const bareToRef = new Map<string, string>();
    for (const ref of nodeRefs) {
      const name = ref.slice(`collection:${storeId}/`.length);
      bareToRef.set(name.split(".").pop() ?? name, ref);
    }
    for (const table of schemas) {
      for (const rel of table.relations) {
        const from = `collection:${storeId}/${rel.fromTable}`;
        const directTo = `collection:${storeId}/${rel.toTable}`;
        const to = nodeRefs.has(directTo)
          ? directTo
          : (bareToRef.get(rel.toTable.split(".").pop() ?? rel.toTable) ?? directTo);
        if (!nodeRefs.has(from) || !nodeRefs.has(to)) continue;
        const key = `${from}\u0000${rel.fromField}\u0000${to}\u0000${rel.toField}`;
        if (!seenRels.has(key)) {
          seenRels.set(key, { from, to, fromField: rel.fromField, toField: rel.toField });
        }
      }
    }
    const referrersByTarget = new Map<string, Set<string>>();
    for (const entry of seenRels.values()) {
      if (entry.from === entry.to) continue;
      const set = referrersByTarget.get(entry.to) ?? new Set<string>();
      set.add(entry.from);
      referrersByTarget.set(entry.to, set);
    }
    for (const entry of seenRels.values()) {
      const hub = (referrersByTarget.get(entry.to)?.size ?? 0) >= 5;
      edges.push(
        makeEdge(edges.length, entry.from, entry.to, undefined, undefined, undefined, {
          fromField: entry.fromField,
          toField: entry.toField,
          relations: [`${entry.fromField} → ${entry.toField}`],
          hub,
        }),
      );
    }
  } else {
    for (const col of collections) {
      nodes.push(
        makeNode({
          ref: col.ref,
          kind: "collection",
          ...collectionLabel(col.name, col.ops ?? "collection", col.about),
          impact: tableImpact?.[col.name],
          diffItem: index.items.get(col.ref),
        }),
      );
      nodeRefs.add(col.ref);
    }

    const edgeKeys = new Set<string>();
    for (const file of Object.values(design.services)) {
      for (const conn of file.connections ?? []) {
        if (!conn.to.startsWith(`collection:${storeId}/`) || !nodeRefs.has(conn.to)) continue;
        if (!nodeRefs.has(conn.from)) {
          nodes.push(buildBoundaryNode(conn.from, design, index));
          nodeRefs.add(conn.from);
        }
        const key = `${conn.from} ${conn.to}`;
        edgeKeys.add(key);
        edges.push(makeEdge(edges.length, conn.from, conn.to, conn.via, conn.about, index.connections.get(key)));
      }
    }
    for (const conn of scanConns?.values() ?? []) {
      if (!conn.to.startsWith(`collection:${storeId}/`) || !nodeRefs.has(conn.to)) continue;
      const key = `${conn.from} ${conn.to}`;
      if (edgeKeys.has(key)) continue;
      edgeKeys.add(key);
      if (!nodeRefs.has(conn.from)) {
        nodes.push(buildBoundaryNode(conn.from, design, index));
        nodeRefs.add(conn.from);
      }
      edges.push(makeEdge(edges.length, conn.from, conn.to, undefined, undefined, index.connections.get(key)));
    }
  }

  const sub = ds?.engine !== undefined ? `${ds.kind} · ${ds.engine}` : ds?.kind;
  const view: MapView = { id: `datastore:${storeId}`, title: storeId, nodes, edges };
  if (ds?.about !== undefined) view.subtitle = ds.about;
  else if (sub !== undefined) view.subtitle = sub;
  return view;
}
