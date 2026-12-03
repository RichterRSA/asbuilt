import type { MapEdge, MapNode, MapPoint } from "./types.ts";

type Side = "left" | "right" | "top" | "bottom";
type Box = { ref: string; x: number; y: number; w: number; h: number };

const STUB = 18;
const OBSTACLE_PAD = 10;
const GRID_PAD = 16;

function boxOf(n: MapNode, posOf: (n: MapNode) => MapPoint): Box {
  const p = posOf(n);
  return { ref: n.ref, x: p.x, y: p.y, w: n.width, h: n.height };
}

function segmentHitsBox(a: MapPoint, b: MapPoint, box: Box, pad: number): boolean {
  const minX = Math.min(a.x, b.x);
  const maxX = Math.max(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxY = Math.max(a.y, b.y);
  return maxX > box.x - pad && minX < box.x + box.w + pad && maxY > box.y - pad && minY < box.y + box.h + pad;
}

function pathHitsMoved(pts: readonly MapPoint[], edge: MapEdge, movedBoxes: readonly Box[]): boolean {
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (a === undefined || b === undefined) continue;
    for (const box of movedBoxes) {
      if (box.ref !== edge.from && box.ref !== edge.to && segmentHitsBox(a, b, box, OBSTACLE_PAD)) {
        return true;
      }
    }
  }
  return false;
}

function chooseSides(a: Box, b: Box): { fromSide: Side; toSide: Side } {
  const dx = b.x + b.w / 2 - (a.x + a.w / 2);
  const dy = b.y + b.h / 2 - (a.y + a.h / 2);
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0 ? { fromSide: "right", toSide: "left" } : { fromSide: "left", toSide: "right" };
  }
  return dy >= 0 ? { fromSide: "bottom", toSide: "top" } : { fromSide: "top", toSide: "bottom" };
}

function portPoint(box: Box, side: Side, frac: number): MapPoint {
  const t = 0.2 + 0.6 * frac;
  if (side === "left") return { x: Math.round(box.x), y: Math.round(box.y + box.h * t) };
  if (side === "right") return { x: Math.round(box.x + box.w), y: Math.round(box.y + box.h * t) };
  if (side === "top") return { x: Math.round(box.x + box.w * t), y: Math.round(box.y) };
  return { x: Math.round(box.x + box.w * t), y: Math.round(box.y + box.h) };
}

function stubPoint(port: MapPoint, side: Side): MapPoint {
  if (side === "left") return { x: port.x - STUB, y: port.y };
  if (side === "right") return { x: port.x + STUB, y: port.y };
  if (side === "top") return { x: port.x, y: port.y - STUB };
  return { x: port.x, y: port.y + STUB };
}

function dedupeCoords(raw: number[]): number[] {
  const sorted = raw.map((v) => Math.round(v)).sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of sorted) {
    const prev = out[out.length - 1];
    if (prev === undefined || v - prev > 2) out.push(v);
  }
  return out;
}

function nearestIndex(sorted: readonly number[], val: number): number {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < sorted.length; i++) {
    const d = Math.abs((sorted[i] ?? 0) - val);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

function collapseCollinear(pts: readonly MapPoint[]): MapPoint[] {
  const out: MapPoint[] = [];
  for (const p of pts) {
    const n = out.length;
    if (n >= 2) {
      const a = out[n - 2];
      const b = out[n - 1];
      if (a !== undefined && b !== undefined && ((a.x === b.x && b.x === p.x) || (a.y === b.y && b.y === p.y))) {
        out[n - 1] = p;
        continue;
      }
    }
    out.push(p);
  }
  return out;
}

function routeSingleEdge(
  fromPort: MapPoint,
  fromSide: Side,
  toPort: MapPoint,
  toSide: Side,
  obstacles: readonly Box[],
): MapPoint[] {
  const fs = stubPoint(fromPort, fromSide);
  const ts = stubPoint(toPort, toSide);

  const rawX = [fs.x, ts.x, (fs.x + ts.x) / 2];
  const rawY = [fs.y, ts.y, (fs.y + ts.y) / 2];
  for (const o of obstacles) {
    rawX.push(o.x - GRID_PAD, o.x + o.w + GRID_PAD);
    rawY.push(o.y - GRID_PAD, o.y + o.h + GRID_PAD);
  }
  const xs = dedupeCoords(rawX);
  const ys = dedupeCoords(rawY);
  const nx = xs.length;
  const ny = ys.length;

  const sx = nearestIndex(xs, fs.x);
  const sy = nearestIndex(ys, fs.y);
  const gx = nearestIndex(xs, ts.x);
  const gy = nearestIndex(ys, ts.y);
  const startDir = fromSide === "left" || fromSide === "right" ? 0 : 1;

  const total = nx * ny * 2;
  const gScore = new Float64Array(total).fill(Infinity);
  const parent = new Int32Array(total).fill(-1);
  const closed = new Uint8Array(total);
  const key = (ix: number, iy: number, d: number) => (iy * nx + ix) * 2 + d;

  const startKey = key(sx, sy, startDir);
  gScore[startKey] = 0;
  const open: { k: number; f: number }[] = [
    { k: startKey, f: Math.abs((xs[gx] ?? 0) - (xs[sx] ?? 0)) + Math.abs((ys[gy] ?? 0) - (ys[sy] ?? 0)) },
  ];
  const dirs: readonly [number, number, number][] = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 1],
    [0, -1, 1],
  ];

  let goalKey = -1;
  while (open.length > 0) {
    let bestIdx = 0;
    for (let i = 1; i < open.length; i++) {
      if ((open[i]?.f ?? Infinity) < (open[bestIdx]?.f ?? Infinity)) bestIdx = i;
    }
    const cur = open.splice(bestIdx, 1)[0];
    if (cur === undefined) break;
    if (closed[cur.k] === 1) continue;
    closed[cur.k] = 1;

    const dir = cur.k & 1;
    const cell = (cur.k - dir) / 2;
    const ix = cell % nx;
    const iy = (cell - ix) / nx;
    if (ix === gx && iy === gy) {
      goalKey = cur.k;
      break;
    }

    const p1 = { x: xs[ix] ?? 0, y: ys[iy] ?? 0 };
    const baseG = gScore[cur.k] ?? Infinity;
    for (const [dx, dy, nd] of dirs) {
      const nix = ix + dx;
      const niy = iy + dy;
      if (nix < 0 || nix >= nx || niy < 0 || niy >= ny) continue;
      const nk = key(nix, niy, nd);
      if (closed[nk] === 1) continue;
      const p2 = { x: xs[nix] ?? 0, y: ys[niy] ?? 0 };
      const dist = Math.abs(p2.x - p1.x) + Math.abs(p2.y - p1.y);
      const turn = nd === dir ? 0 : 40;
      const hit = obstacles.some((o) => segmentHitsBox(p1, p2, o, OBSTACLE_PAD));
      const candG = baseG + dist + turn + (hit ? 100_000 : 0);
      if (candG < (gScore[nk] ?? Infinity)) {
        gScore[nk] = candG;
        parent[nk] = cur.k;
        const h = Math.abs((xs[gx] ?? 0) - p2.x) + Math.abs((ys[gy] ?? 0) - p2.y);
        open.push({ k: nk, f: candG + h });
      }
    }
  }

  const mid: MapPoint[] = [];
  let trace = goalKey;
  while (trace >= 0) {
    const dir = trace & 1;
    const cell = (trace - dir) / 2;
    const ix = cell % nx;
    const iy = (cell - ix) / nx;
    mid.push({ x: xs[ix] ?? 0, y: ys[iy] ?? 0 });
    trace = parent[trace] ?? -1;
  }
  mid.reverse();
  return collapseCollinear([fromPort, fs, ...mid, ts, toPort]);
}

function pillText(e: MapEdge): string | undefined {
  const count = (e.routes?.length ?? 0) + (e.calls?.length ?? 0);
  if (e.via !== undefined) return count > 0 ? `${e.via} · ${count}` : e.via;
  return count > 0 ? `${count}` : undefined;
}

function pointOnLongest(pts: readonly MapPoint[], t: number): MapPoint {
  let bestIdx = 1;
  let bestLen = -1;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (a === undefined || b === undefined) continue;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len > bestLen) {
      bestLen = len;
      bestIdx = i;
    }
  }
  const a = pts[bestIdx - 1] ?? { x: 0, y: 0 };
  const b = pts[bestIdx] ?? a;
  return { x: Math.round(a.x + (b.x - a.x) * t), y: Math.round(a.y + (b.y - a.y) * t) };
}

export function routeOrthogonalEdges(
  nodes: readonly MapNode[],
  posOf: (n: MapNode) => MapPoint,
  edges: readonly MapEdge[],
  movedRefs: ReadonlySet<string>,
): { points: Map<string, MapPoint[]>; labelPos: Map<string, MapPoint> } {
  const boxes = new Map<string, Box>();
  const allBoxes: Box[] = [];
  const movedBoxes: Box[] = [];
  for (const n of nodes) {
    const b = boxOf(n, posOf);
    boxes.set(n.ref, b);
    allBoxes.push(b);
    if (movedRefs.has(n.ref)) movedBoxes.push(b);
  }

  const points = new Map<string, MapPoint[]>();
  const edgeSides = new Map<string, { fromSide: Side; toSide: Side }>();
  const portBuckets = new Map<string, string[]>();
  const pairSet = new Set(edges.map((e) => `${e.from}\u0000${e.to}`));
  const needRoute: MapEdge[] = [];

  for (const e of edges) {
    if (e.fromField !== undefined || e.toField !== undefined || e.from === e.to) continue;
    const fb = boxes.get(e.from);
    const tb = boxes.get(e.to);
    if (fb === undefined || tb === undefined) continue;
    const dirty =
      movedRefs.has(e.from) || movedRefs.has(e.to) || e.points === undefined || pathHitsMoved(e.points, e, movedBoxes);
    if (!dirty && e.points !== undefined) {
      points.set(e.id, e.points);
      continue;
    }
    needRoute.push(e);
    const sides = chooseSides(fb, tb);
    edgeSides.set(e.id, sides);
    const fk = `${e.from}\u0000${sides.fromSide}`;
    const tk = `${e.to}\u0000${sides.toSide}`;
    portBuckets.set(fk, [...(portBuckets.get(fk) ?? []), `${e.id}:from`]);
    portBuckets.set(tk, [...(portBuckets.get(tk) ?? []), `${e.id}:to`]);
  }

  for (const e of needRoute) {
    const fb = boxes.get(e.from);
    const tb = boxes.get(e.to);
    const sides = edgeSides.get(e.id);
    if (fb === undefined || tb === undefined || sides === undefined) continue;
    const fList = portBuckets.get(`${e.from}\u0000${sides.fromSide}`) ?? [];
    const tList = portBuckets.get(`${e.to}\u0000${sides.toSide}`) ?? [];
    const fi = Math.max(0, fList.indexOf(`${e.id}:from`));
    const ti = Math.max(0, tList.indexOf(`${e.id}:to`));
    const fFrac = fList.length <= 1 ? 0.5 : fi / (fList.length - 1);
    const tFrac = tList.length <= 1 ? 0.5 : ti / (tList.length - 1);
    const fp = portPoint(fb, sides.fromSide, fFrac);
    const tp = portPoint(tb, sides.toSide, tFrac);
    const obstacles = allBoxes.filter((b) => b.ref !== e.from && b.ref !== e.to);
    points.set(e.id, routeSingleEdge(fp, sides.fromSide, tp, sides.toSide, obstacles));
  }

  const labelPos = new Map<string, MapPoint>();
  const placed: { x1: number; y1: number; x2: number; y2: number }[] = [];
  const nudges = [0, 22, -22, 44, -44, 66, -66];
  for (const e of [...edges].sort((a, b) => a.id.localeCompare(b.id))) {
    const pill = pillText(e);
    const pts = points.get(e.id);
    if (pill === undefined || pts === undefined || pts.length < 2) continue;
    const isBi = pairSet.has(`${e.to}\u0000${e.from}`);
    const t = isBi ? (e.from < e.to ? 0.38 : 0.62) : 0.5;
    const base = pointOnLongest(pts, t);
    const hw = (pill.length * 6.2 + 16) / 2;
    let chosen = base;
    for (const dy of nudges) {
      const cy = base.y + dy;
      const box = { x1: base.x - hw, y1: cy - 11, x2: base.x + hw, y2: cy + 11 };
      if (!placed.some((p) => box.x1 < p.x2 && box.x2 > p.x1 && box.y1 < p.y2 && box.y2 > p.y1)) {
        chosen = { x: base.x, y: cy };
        placed.push(box);
        break;
      }
    }
    labelPos.set(e.id, chosen);
  }
  return { points, labelPos };
}
