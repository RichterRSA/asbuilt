import type { MapEdge, MapNode, MapPoint } from "./types.ts";

/** The SVG path of an edge and its midpoint: the routed points when there are some, else a line between the boxes. */
export function edgePath(
  fp: { x: number; y: number },
  fn: MapNode,
  tp: { x: number; y: number },
  tn: MapNode,
  edge: MapEdge,
  isBidirectional = false,
  useRouted = true,
) {
  if (useRouted && edge.points !== undefined && edge.points.length >= 2) {
    return orthogonalPath(edge.points);
  }
  if (edge.fromField !== undefined || edge.toField !== undefined) {
    return erEdgePath(fp, fn, tp, tn, edge);
  }
  const fc = { x: fp.x + fn.width / 2, y: fp.y + fn.height / 2 };
  const tc = { x: tp.x + tn.width / 2, y: tp.y + tn.height / 2 };
  const p1 = boxPort(fc, fn.width, fn.height, tc);
  const p2 = boxPort(tc, tn.width, tn.height, fc);

  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const dist = Math.hypot(dx, dy) || 1;
  const bend = isBidirectional ? 26 : 0;
  const nx = -dy / dist;
  const ny = dx / dist;
  const cx = (p1.x + p2.x) / 2 + nx * bend;
  const cy = (p1.y + p2.y) / 2 + ny * bend;
  return {
    d: isBidirectional ? `M ${p1.x} ${p1.y} Q ${cx} ${cy} ${p2.x} ${p2.y}` : `M ${p1.x} ${p1.y} L ${p2.x} ${p2.y}`,
    mx: isBidirectional ? (p1.x + 2 * cx + p2.x) / 4 : (p1.x + p2.x) / 2,
    my: isBidirectional ? (p1.y + 2 * cy + p2.y) / 4 : (p1.y + p2.y) / 2,
  };
}

function orthogonalPath(points: readonly MapPoint[]) {
  const first = points[0];
  if (first === undefined) return { d: "", mx: 0, my: 0 };
  if (points.length === 2) {
    const last = points[1] ?? first;
    return {
      d: `M ${first.x} ${first.y} L ${last.x} ${last.y}`,
      mx: (first.x + last.x) / 2,
      my: (first.y + last.y) / 2,
    };
  }
  const parts: string[] = [`M ${first.x} ${first.y}`];
  let bestLen = -1;
  let mx = first.x;
  let my = first.y;

  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1] ?? first;
    const cur = points[i] ?? first;
    const segLen = Math.hypot(cur.x - prev.x, cur.y - prev.y);
    if (segLen > bestLen) {
      bestLen = segLen;
      mx = (prev.x + cur.x) / 2;
      my = (prev.y + cur.y) / 2;
    }
    if (i < points.length - 1) {
      const next = points[i + 1] ?? cur;
      const d1 = Math.hypot(cur.x - prev.x, cur.y - prev.y);
      const d2 = Math.hypot(next.x - cur.x, next.y - cur.y);
      const r = Math.min(8, d1 / 2, d2 / 2);
      if (r >= 2 && d1 > 0 && d2 > 0) {
        const ax = cur.x - ((cur.x - prev.x) / d1) * r;
        const ay = cur.y - ((cur.y - prev.y) / d1) * r;
        const bx = cur.x + ((next.x - cur.x) / d2) * r;
        const by = cur.y + ((next.y - cur.y) / d2) * r;
        parts.push(`L ${ax.toFixed(1)} ${ay.toFixed(1)} Q ${cur.x} ${cur.y} ${bx.toFixed(1)} ${by.toFixed(1)}`);
        continue;
      }
    }
    parts.push(`L ${cur.x} ${cur.y}`);
  }
  return { d: parts.join(" "), mx, my };
}

function boxPort(
  center: { x: number; y: number },
  w: number,
  h: number,
  target: { x: number; y: number },
): { x: number; y: number } {
  const dx = target.x - center.x;
  const dy = target.y - center.y;
  if (dx === 0 && dy === 0) return center;
  const hw = w / 2;
  const hh = h / 2;
  const sx = dx === 0 ? Infinity : hw / Math.abs(dx);
  const sy = dy === 0 ? Infinity : hh / Math.abs(dy);
  const t = Math.min(sx, sy);
  return { x: Math.round(center.x + dx * t), y: Math.round(center.y + dy * t) };
}

function erEdgePath(
  fp: { x: number; y: number },
  fn: MapNode,
  tp: { x: number; y: number },
  tn: MapNode,
  edge: MapEdge,
) {
  const rowY = (node: MapNode, field: string | undefined) => {
    if (field === undefined || node.fields === undefined) return node.height / 2;
    const idx = node.fields.findIndex((f) => f.name === field);
    return idx < 0 ? node.height / 2 : 36 + Math.min(idx, 13) * 20 + 10;
  };
  const y1 = fp.y + rowY(fn, edge.fromField);
  const y2 = tp.y + rowY(tn, edge.toField);
  const fRight = fp.x + fn.width;
  const tLeft = tp.x;
  if (tLeft >= fRight - 10) {
    const dx = Math.max(44, (tLeft - fRight) * 0.45);
    return {
      d: `M ${fRight} ${y1} C ${fRight + dx} ${y1}, ${tLeft - dx} ${y2}, ${tLeft} ${y2}`,
      mx: (fRight + tLeft) / 2,
      my: (y1 + y2) / 2,
    };
  }
  const lift = Math.min(fp.y, tp.y) - 52;
  const sx = fp.x + fn.width / 2;
  const tx = tp.x + tn.width / 2;
  return { d: `M ${sx} ${fp.y} C ${sx} ${lift}, ${tx} ${lift}, ${tx} ${tp.y}`, mx: (sx + tx) / 2, my: lift + 12 };
}
