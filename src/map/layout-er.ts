import { layoutView } from "./layout.ts";
import type { MapEdge, MapNode, MapView } from "./model.ts";

const PADDING = 64;
const CLUSTER_GAP = 72;
const BAND_GAP = 80;
const GRID_GAP_X = 36;
const GRID_GAP_Y = 24;

type Box = { nodes: MapNode[]; width: number; height: number };

/**
 * Domain-clustered layout for ER datastore views:
 * - Super-hubs (inDegree >= 5) sit in a centered top band.
 * - Domain tables cluster by connected components (ignoring hub edges) and pack into balanced rows.
 * - Isolated tables (0 relations) sit in a compact 4-column grid at the bottom.
 */
export function layoutErView(view: MapView): MapView {
  if (view.nodes.length === 0) return { ...view, nodes: [], edges: [] };
  if (view.edges.length === 0) {
    const sorted = [...view.nodes].sort((a, b) => a.ref.localeCompare(b.ref));
    const cols = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(sorted.length))));
    const box = gridBox(sorted, cols);
    return {
      ...view,
      nodes: box.nodes.map((n) => ({ ...n, x: n.x + PADDING, y: n.y + PADDING })),
      edges: [],
    };
  }
  if (view.nodes.length <= 6 || !view.nodes.some((n) => n.kind === "table")) {
    return layoutView(view);
  }

  const inDegree = new Map<string, number>();
  const totalDegree = new Map<string, number>();
  for (const n of view.nodes) {
    inDegree.set(n.ref, 0);
    totalDegree.set(n.ref, 0);
  }
  for (const e of view.edges) {
    if (e.from === e.to) continue;
    if (!totalDegree.has(e.from) || !totalDegree.has(e.to)) continue;
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
    totalDegree.set(e.from, (totalDegree.get(e.from) ?? 0) + 1);
    totalDegree.set(e.to, (totalDegree.get(e.to) ?? 0) + 1);
  }

  const hubs = view.nodes
    .filter((n) => (inDegree.get(n.ref) ?? 0) >= 5)
    .sort((a, b) => (inDegree.get(b.ref) ?? 0) - (inDegree.get(a.ref) ?? 0) || a.ref.localeCompare(b.ref));
  const hubRefs = new Set(hubs.map((n) => n.ref));

  const isolated = view.nodes
    .filter((n) => (totalDegree.get(n.ref) ?? 0) === 0)
    .sort((a, b) => a.ref.localeCompare(b.ref));
  const isoRefs = new Set(isolated.map((n) => n.ref));

  const domain = view.nodes
    .filter((n) => !hubRefs.has(n.ref) && !isoRefs.has(n.ref))
    .sort((a, b) => a.ref.localeCompare(b.ref));

  const clusters = domainClusters(domain, view.edges);
  const singleHubOnly: MapNode[] = [];
  const boxes: Box[] = [];

  for (const comp of clusters) {
    if (comp.nodes.length === 1) {
      const only = comp.nodes[0];
      if (only !== undefined) singleHubOnly.push(only);
    } else {
      boxes.push(layoutBox(comp.nodes, comp.edges));
    }
  }
  if (singleHubOnly.length > 0) {
    boxes.push(gridBox(singleHubOnly, 4));
  }

  const positioned: MapNode[] = [];
  let cursorY = PADDING;

  if (hubs.length > 0) {
    const hubBox = gridBox(hubs, Math.min(4, hubs.length));
    const offsetX = Math.max(PADDING, Math.round((1200 - hubBox.width) / 2));
    for (const n of hubBox.nodes) {
      positioned.push({ ...n, x: n.x + offsetX, y: n.y + cursorY });
    }
    cursorY += hubBox.height + BAND_GAP;
  }

  if (boxes.length > 0) {
    boxes.sort((a, b) => b.height - a.height || a.width - b.width);
    const totalArea = boxes.reduce((acc, b) => acc + b.width * b.height, 0);
    const maxRowWidth = Math.max(1200, Math.round(Math.sqrt(totalArea) * 1.45));

    let rowX = PADDING;
    let rowHeight = 0;
    for (const box of boxes) {
      if (rowX > PADDING && rowX + box.width > maxRowWidth + PADDING) {
        cursorY += rowHeight + CLUSTER_GAP;
        rowX = PADDING;
        rowHeight = 0;
      }
      for (const n of box.nodes) {
        positioned.push({ ...n, x: n.x + rowX, y: n.y + cursorY });
      }
      rowX += box.width + CLUSTER_GAP;
      rowHeight = Math.max(rowHeight, box.height);
    }
    cursorY += rowHeight + BAND_GAP;
  }

  if (isolated.length > 0) {
    const isoBox = gridBox(isolated, 4);
    for (const n of isoBox.nodes) {
      positioned.push({ ...n, x: n.x + PADDING, y: n.y + cursorY });
    }
  }

  return { ...view, nodes: positioned, edges: [...view.edges] };
}

function domainClusters(
  domain: readonly MapNode[],
  edges: readonly MapEdge[],
): { nodes: MapNode[]; edges: MapEdge[] }[] {
  const nodeMap = new Map(domain.map((n) => [n.ref, n]));
  const adj = new Map<string, Set<string>>();
  for (const n of domain) adj.set(n.ref, new Set());
  for (const e of edges) {
    if (e.from === e.to) continue;
    if (!nodeMap.has(e.from) || !nodeMap.has(e.to)) continue;
    adj.get(e.from)?.add(e.to);
    adj.get(e.to)?.add(e.from);
  }

  const seen = new Set<string>();
  const result: { nodes: MapNode[]; edges: MapEdge[] }[] = [];

  for (const start of domain) {
    if (seen.has(start.ref)) continue;
    const compRefs = new Set<string>();
    const queue = [start.ref];
    seen.add(start.ref);
    while (queue.length > 0) {
      const cur = queue.shift();
      if (cur === undefined) break;
      compRefs.add(cur);
      for (const next of adj.get(cur) ?? []) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    const compNodes = domain.filter((n) => compRefs.has(n.ref));
    const compEdges = edges.filter((e) => compRefs.has(e.from) && compRefs.has(e.to));
    result.push({ nodes: compNodes, edges: compEdges });
  }
  return result;
}

function layoutBox(nodes: MapNode[], edges: MapEdge[]): Box {
  const laid = layoutView({ id: "cluster", title: "cluster", nodes, edges }).nodes;
  return normalizeBox(laid);
}

function gridBox(nodes: readonly MapNode[], cols: number): Box {
  const placed: MapNode[] = [];
  const colWidths = new Array<number>(cols).fill(0);
  nodes.forEach((n, idx) => {
    const col = idx % cols;
    colWidths[col] = Math.max(colWidths[col] ?? 0, n.width);
  });

  const colX: number[] = [];
  let cx = 0;
  for (let c = 0; c < cols; c++) {
    colX.push(cx);
    cx += (colWidths[c] ?? 0) + GRID_GAP_X;
  }

  let cy = 0;
  for (let i = 0; i < nodes.length; i += cols) {
    const row = nodes.slice(i, i + cols);
    const rowH = Math.max(...row.map((n) => n.height));
    row.forEach((n, col) => {
      placed.push({ ...n, x: colX[col] ?? 0, y: cy });
    });
    cy += rowH + GRID_GAP_Y;
  }

  return normalizeBox(placed);
}

function normalizeBox(nodes: readonly MapNode[]): Box {
  if (nodes.length === 0) return { nodes: [], width: 0, height: 0 };
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const n of nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.width);
    maxY = Math.max(maxY, n.y + n.height);
  }
  return {
    nodes: nodes.map((n) => ({ ...n, x: n.x - minX, y: n.y - minY })),
    width: maxX - minX,
    height: maxY - minY,
  };
}
