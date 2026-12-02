import type { MapNode, MapNodeKind, MapView } from "./model.ts";

const COL_GAP = 120;
const ROW_GAP = 32;
const PADDING = 64;

const KIND_ORDER: Record<MapNodeKind, number> = {
  external: 0,
  service: 1,
  domain: 1,
  component: 2,
  collection: 3,
  table: 3,
  datastore: 4,
};

/**
 * Deterministic left-to-right layered layout (Sugiyama-style):
 * 1. Break cycles with deterministic DFS.
 * 2. Assign topological longest-path ranks.
 * 3. Reduce crossings with alternating barycenter sweeps.
 * 4. Center each column vertically and shift into positive coordinates.
 */
export function layoutView(view: MapView): MapView {
  if (view.nodes.length === 0) return { ...view, nodes: [], edges: [...view.edges] };

  const sortedNodes = [...view.nodes].sort((a, b) => compareNodes(a, b));
  const nodeSet = new Set(sortedNodes.map((n) => n.ref));

  const forward = new Map<string, string[]>();
  const backward = new Map<string, string[]>();
  for (const ref of nodeSet) {
    forward.set(ref, []);
    backward.set(ref, []);
  }

  for (const edge of view.edges) {
    if (edge.from === edge.to) continue;
    if (!nodeSet.has(edge.from) || !nodeSet.has(edge.to)) continue;
    forward.get(edge.from)?.push(edge.to);
    backward.get(edge.to)?.push(edge.from);
  }

  for (const list of forward.values()) list.sort();
  for (const list of backward.values()) list.sort();

  const dagEdges = breakCycles(sortedNodes, forward);
  const ranks = assignRanks(sortedNodes, dagEdges);

  const layers = groupIntoLayers(sortedNodes, ranks);
  reduceCrossings(layers, forward, backward);

  const positioned = assignCoordinates(layers);
  return { ...view, nodes: positioned, edges: [...view.edges] };
}

function compareNodes(a: MapNode, b: MapNode): number {
  const kindDiff = KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
  if (kindDiff !== 0) return kindDiff;
  return a.ref.localeCompare(b.ref);
}

/** Deterministic DFS to exclude back-edges so ranking runs on a DAG. */
function breakCycles(
  nodes: readonly MapNode[],
  forward: ReadonlyMap<string, readonly string[]>,
): Map<string, string[]> {
  const dag = new Map<string, string[]>();
  for (const n of nodes) dag.set(n.ref, []);

  const state = new Map<string, "visiting" | "done">();

  const dfs = (u: string) => {
    state.set(u, "visiting");
    for (const v of forward.get(u) ?? []) {
      const vState = state.get(v);
      if (vState === "visiting") continue; // back-edge
      dag.get(u)?.push(v);
      if (vState === undefined) dfs(v);
    }
    state.set(u, "done");
  };

  for (const n of nodes) {
    if (state.get(n.ref) === undefined) dfs(n.ref);
  }
  return dag;
}

/** Longest-path topological layering so sources sit left of targets. */
function assignRanks(nodes: readonly MapNode[], dag: ReadonlyMap<string, readonly string[]>): Map<string, number> {
  const inDegree = new Map<string, number>();
  const rank = new Map<string, number>();
  for (const n of nodes) {
    inDegree.set(n.ref, 0);
    rank.set(n.ref, 0);
  }
  for (const targets of dag.values()) {
    for (const v of targets) {
      inDegree.set(v, (inDegree.get(v) ?? 0) + 1);
    }
  }

  const queue: string[] = [];
  for (const n of nodes) {
    if ((inDegree.get(n.ref) ?? 0) === 0) queue.push(n.ref);
  }

  let head = 0;
  while (head < queue.length) {
    const u = queue[head++];
    if (u === undefined) break;
    const uRank = rank.get(u) ?? 0;
    for (const v of dag.get(u) ?? []) {
      const nextRank = uRank + 1;
      if (nextRank > (rank.get(v) ?? 0)) rank.set(v, nextRank);
      const deg = (inDegree.get(v) ?? 1) - 1;
      inDegree.set(v, deg);
      if (deg === 0) queue.push(v);
    }
  }

  return rank;
}

function groupIntoLayers(nodes: readonly MapNode[], ranks: ReadonlyMap<string, number>): MapNode[][] {
  let maxRank = 0;
  for (const r of ranks.values()) {
    if (r > maxRank) maxRank = r;
  }
  const layers: MapNode[][] = Array.from({ length: maxRank + 1 }, () => []);
  for (const node of nodes) {
    const r = ranks.get(node.ref) ?? 0;
    layers[r]?.push(node);
  }
  for (const layer of layers) layer.sort(compareNodes);
  return layers;
}

/** Alternating forward and backward barycenter sweeps to reduce edge crossings. */
function reduceCrossings(
  layers: MapNode[][],
  forward: ReadonlyMap<string, readonly string[]>,
  backward: ReadonlyMap<string, readonly string[]>,
): void {
  const sweeps = 4;
  for (let s = 0; s < sweeps; s++) {
    for (let i = 1; i < layers.length; i++) {
      const prev = layers[i - 1];
      const curr = layers[i];
      if (prev === undefined || curr === undefined) continue;
      sortByBarycenter(curr, prev, backward);
    }
    for (let i = layers.length - 2; i >= 0; i--) {
      const next = layers[i + 1];
      const curr = layers[i];
      if (next === undefined || curr === undefined) continue;
      sortByBarycenter(curr, next, forward);
    }
  }
}

function sortByBarycenter(
  layer: MapNode[],
  adjacent: readonly MapNode[],
  neighbors: ReadonlyMap<string, readonly string[]>,
): void {
  const pos = new Map<string, number>();
  adjacent.forEach((n, idx) => {
    pos.set(n.ref, idx);
  });

  const original = new Map<string, number>();
  layer.forEach((n, idx) => {
    original.set(n.ref, idx);
  });

  const score = new Map<string, number>();
  for (const node of layer) {
    const indices: number[] = [];
    for (const nb of neighbors.get(node.ref) ?? []) {
      const idx = pos.get(nb);
      if (idx !== undefined) indices.push(idx);
    }
    if (indices.length > 0) {
      const sum = indices.reduce((a, b) => a + b, 0);
      score.set(node.ref, sum / indices.length);
    } else {
      score.set(node.ref, original.get(node.ref) ?? 0);
    }
  }

  layer.sort((a, b) => {
    const diff = (score.get(a.ref) ?? 0) - (score.get(b.ref) ?? 0);
    if (Math.abs(diff) > 1e-6) return diff;
    return a.ref.localeCompare(b.ref);
  });
}

function assignCoordinates(layers: readonly (readonly MapNode[])[]): MapNode[] {
  const positioned: MapNode[] = [];
  let cursorX = PADDING;

  const columnHeights = layers.map((layer) => {
    if (layer.length === 0) return 0;
    const totalNodes = layer.reduce((acc, n) => acc + n.height, 0);
    return totalNodes + (layer.length - 1) * ROW_GAP;
  });
  const maxColHeight = Math.max(0, ...columnHeights);

  for (let col = 0; col < layers.length; col++) {
    const layer = layers[col];
    if (layer === undefined || layer.length === 0) continue;
    const colWidth = Math.max(...layer.map((n) => n.width));
    const colHeight = columnHeights[col] ?? 0;
    let cursorY = PADDING + (maxColHeight - colHeight) / 2;

    for (const node of layer) {
      const x = Math.round(cursorX + (colWidth - node.width) / 2);
      const y = Math.round(cursorY);
      positioned.push({ ...node, x, y });
      cursorY += node.height + ROW_GAP;
    }

    cursorX += colWidth + COL_GAP;
  }

  return positioned;
}
