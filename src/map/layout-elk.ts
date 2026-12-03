import { createRequire } from "node:module";
import type { ElkExtendedEdge, ElkNode } from "elkjs";
import type { MapEdge, MapGroup, MapPoint, MapView } from "./model.ts";

const require = createRequire(import.meta.url);

const PADDING = 48;

const ROOT_LAYOUT_OPTIONS: Record<string, string> = {
  "elk.algorithm": "layered",
  "elk.direction": "RIGHT",
  "elk.aspectRatio": "1.6",
  "elk.edgeRouting": "ORTHOGONAL",
  "elk.hierarchyHandling": "INCLUDE_CHILDREN",
  "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
  "elk.layered.crossingMinimization.greedySwitch.type": "TWO_SIDED",
  "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
  "elk.layered.compaction.postCompaction.strategy": "EDGE_LENGTH",
  "elk.layered.spacing.nodeNodeBetweenLayers": "84",
  "elk.spacing.nodeNode": "30",
  "elk.spacing.edgeNode": "22",
  "elk.spacing.edgeEdge": "20",
};

const REPO_LAYOUT_OPTIONS: Record<string, string> = {
  "elk.padding": "[top=38,left=20,bottom=20,right=20]",
  "elk.spacing.nodeNode": "24",
  "elk.layered.spacing.nodeNodeBetweenLayers": "52",
};

const elk: { layout: (graph: ElkNode) => Promise<ElkNode> } = new (require("elkjs/lib/elk.bundled.js"))();

/**
 * Deterministic compact layered layout with orthogonal obstacle-avoiding edge routing and
 * native compound repo containers via Eclipse Layout Kernel (`elkjs`).
 */
export async function layoutElkView(view: MapView): Promise<MapView> {
  if (view.nodes.length === 0) return { ...view, nodes: [], edges: [...view.edges] };

  const sortedNodes = [...view.nodes].sort((a, b) => a.ref.localeCompare(b.ref));
  const nodeSet = new Set(sortedNodes.map((n) => n.ref));

  const distinctRepos = new Set<string>();
  if (view.id === "system") {
    for (const n of sortedNodes) {
      if (n.repo !== undefined) distinctRepos.add(n.repo);
    }
  }
  const useRepoGroups = distinctRepos.size >= 2;

  const rootChildren: ElkNode[] = [];
  const byRepo = new Map<string, ElkNode[]>();
  for (const n of sortedNodes) {
    const elkNode: ElkNode = { id: n.ref, width: n.width, height: n.height };
    if (useRepoGroups && n.repo !== undefined) {
      const list = byRepo.get(n.repo) ?? [];
      list.push(elkNode);
      byRepo.set(n.repo, list);
    } else {
      rootChildren.push(elkNode);
    }
  }

  for (const [repo, children] of [...byRepo.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    rootChildren.push({
      id: `repo:${repo}`,
      layoutOptions: REPO_LAYOUT_OPTIONS,
      children,
    });
  }

  const elkEdges: ElkExtendedEdge[] = [];
  const validEdges = view.edges.filter((e) => e.from !== e.to && nodeSet.has(e.from) && nodeSet.has(e.to));
  const edgeScore = (e: MapEdge) => (e.routes?.length ?? 0) + (e.calls?.length ?? 0);
  const byPair = new Map<string, MapEdge>();
  for (const e of validEdges) byPair.set(`${e.from}\u0000${e.to}`, e);

  const deferredTwins = new Map<string, string>();
  const primaryOfPair = new Set<string>();
  for (const e of validEdges) {
    const rev = byPair.get(`${e.to}\u0000${e.from}`);
    if (rev !== undefined) {
      const eWins =
        edgeScore(e) > edgeScore(rev) || (edgeScore(e) === edgeScore(rev) && e.id.localeCompare(rev.id) < 0);
      if (!eWins) {
        deferredTwins.set(e.id, rev.id);
        continue;
      }
      primaryOfPair.add(e.id);
    }
    elkEdges.push({ id: e.id, sources: [e.from], targets: [e.to] });
  }

  const laid = await elk.layout({
    id: "root",
    layoutOptions: ROOT_LAYOUT_OPTIONS,
    children: rootChildren,
    edges: elkEdges,
  });

  const nodePos = new Map<string, { x: number; y: number }>();
  const containerOffset = new Map<string, { x: number; y: number }>([["root", { x: PADDING, y: PADDING }]]);
  const groups: MapGroup[] = [];

  for (const child of laid.children ?? []) {
    const cx = (child.x ?? 0) + PADDING;
    const cy = (child.y ?? 0) + PADDING;
    if (child.id.startsWith("repo:")) {
      const repoLabel = child.id.slice("repo:".length);
      groups.push({
        id: child.id,
        label: repoLabel,
        x: Math.round(cx),
        y: Math.round(cy),
        width: Math.round(child.width ?? 0),
        height: Math.round(child.height ?? 0),
      });
      containerOffset.set(child.id, { x: cx, y: cy });
      for (const inner of child.children ?? []) {
        nodePos.set(inner.id, {
          x: Math.round(cx + (inner.x ?? 0)),
          y: Math.round(cy + (inner.y ?? 0)),
        });
      }
    } else {
      nodePos.set(child.id, { x: Math.round(cx), y: Math.round(cy) });
    }
  }

  const routedPoints = new Map<string, MapPoint[]>();
  const collectEdges = (container: ElkNode) => {
    for (const e of container.edges ?? []) {
      const sec = e.sections?.[0];
      if (sec === undefined) continue;
      const cId = (e as { container?: string }).container ?? container.id;
      const off = containerOffset.get(cId) ?? { x: PADDING, y: PADDING };
      const pts: MapPoint[] = [
        { x: Math.round(sec.startPoint.x + off.x), y: Math.round(sec.startPoint.y + off.y) },
        ...(sec.bendPoints ?? []).map((p) => ({ x: Math.round(p.x + off.x), y: Math.round(p.y + off.y) })),
        { x: Math.round(sec.endPoint.x + off.x), y: Math.round(sec.endPoint.y + off.y) },
      ];
      routedPoints.set(e.id, pts);
    }
    for (const child of container.children ?? []) collectEdges(child);
  };
  collectEdges(laid);

  for (const [twinId, primaryId] of deferredTwins) {
    const basePts = routedPoints.get(primaryId);
    if (basePts !== undefined && basePts.length >= 2) {
      routedPoints.set(twinId, offsetReversedPath(basePts, 14));
    }
  }

  const labelPositions = computeEdgeLabelPositions(view.edges, routedPoints, primaryOfPair, deferredTwins);

  const positioned = view.nodes.map((n) => {
    const pos = nodePos.get(n.ref);
    return pos === undefined ? n : { ...n, x: pos.x, y: pos.y };
  });

  const edges: MapEdge[] = view.edges.map((e) => {
    const pts = routedPoints.get(e.id);
    const labelPos = labelPositions.get(e.id);
    if (pts === undefined && labelPos === undefined) return e;
    return {
      ...e,
      ...(pts !== undefined ? { points: pts } : {}),
      ...(labelPos !== undefined ? { labelPos } : {}),
    };
  });

  return {
    ...view,
    nodes: positioned,
    edges,
    ...(groups.length > 0 ? { groups } : {}),
  };
}

function offsetReversedPath(pts: readonly MapPoint[], offset: number): MapPoint[] {
  const rev = [...pts].reverse();
  return rev.map((p, i) => {
    const a = rev[i === 0 ? 0 : i - 1] ?? p;
    const b = rev[i === rev.length - 1 ? rev.length - 1 : i + 1] ?? p;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = Math.round((-dy / len) * offset);
    const ny = Math.round((dx / len) * offset);
    return { x: p.x + nx, y: p.y + ny };
  });
}

function edgePillText(e: MapEdge): string | undefined {
  const count = (e.routes?.length ?? 0) + (e.calls?.length ?? 0);
  if (e.via !== undefined) return count > 0 ? `${e.via} · ${count}` : e.via;
  return count > 0 ? `${count}` : undefined;
}

function pointOnLongestSegment(pts: readonly MapPoint[], t: number): MapPoint {
  let bestIdx = 0;
  let bestLen = -1;
  for (let i = 1; i < pts.length; i++) {
    const p0 = pts[i - 1];
    const p1 = pts[i];
    if (p0 === undefined || p1 === undefined) continue;
    const len = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    if (len > bestLen) {
      bestLen = len;
      bestIdx = i;
    }
  }
  const a = pts[Math.max(0, bestIdx - 1)] ?? { x: 0, y: 0 };
  const b = pts[Math.max(1, bestIdx)] ?? a;
  return { x: Math.round(a.x + (b.x - a.x) * t), y: Math.round(a.y + (b.y - a.y) * t) };
}

function computeEdgeLabelPositions(
  edges: readonly MapEdge[],
  routedPoints: ReadonlyMap<string, readonly MapPoint[]>,
  primaryOfPair: ReadonlySet<string>,
  deferredTwins: ReadonlyMap<string, string>,
): Map<string, MapPoint> {
  const out = new Map<string, MapPoint>();
  const placed: { x1: number; y1: number; x2: number; y2: number }[] = [];
  const sorted = [...edges].sort((a, b) => a.id.localeCompare(b.id));
  const nudges = [0, 22, -22, 44, -44, 66, -66];

  for (const e of sorted) {
    const pill = edgePillText(e);
    const pts = routedPoints.get(e.id);
    if (pill === undefined || pts === undefined || pts.length < 2) continue;
    const t = primaryOfPair.has(e.id) ? 0.38 : deferredTwins.has(e.id) ? 0.62 : 0.5;
    const base = pointOnLongestSegment(pts, t);
    const hw = (pill.length * 6.2 + 16) / 2;
    const hh = 11;
    let chosen = base;
    for (const dy of nudges) {
      const cy = base.y + dy;
      const box = { x1: base.x - hw, y1: cy - hh, x2: base.x + hw, y2: cy + hh };
      const collides = placed.some((p) => box.x1 < p.x2 && box.x2 > p.x1 && box.y1 < p.y2 && box.y2 > p.y1);
      if (!collides) {
        chosen = { x: base.x, y: cy };
        placed.push(box);
        break;
      }
    }
    if (!placed.some((p) => p.x1 === chosen.x - hw && p.y1 === chosen.y - hh)) {
      placed.push({ x1: chosen.x - hw, y1: chosen.y - hh, x2: chosen.x + hw, y2: chosen.y + hh });
    }
    out.set(e.id, chosen);
  }
  return out;
}
