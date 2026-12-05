import type { MapNode, MapView } from "./types.ts";

export type Transform = { x: number; y: number; k: number };
type Point = { x: number; y: number };
type Size = { width: number; height: number };

/** The pan and zoom that fit every node and group of the view in a canvas of the given size. */
export function fitTransform(view: MapView, nodePos: (n: MapNode) => Point, rect: Size): Transform {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of view.nodes) {
    const p = nodePos(n);
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + n.width);
    maxY = Math.max(maxY, p.y + n.height);
  }
  for (const g of view.groups ?? []) {
    minX = Math.min(minX, g.x);
    minY = Math.min(minY, g.y);
    maxX = Math.max(maxX, g.x + g.width);
    maxY = Math.max(maxY, g.y + g.height);
  }
  const pad = 48;
  const gw = Math.max(1, maxX - minX);
  const gh = Math.max(1, maxY - minY);
  const k = Math.min(1.2, Math.max(0.18, Math.min((rect.width - pad * 2) / gw, (rect.height - pad * 2) / gh)));
  return { k, x: (rect.width - gw * k) / 2 - minX * k, y: (rect.height - gh * k) / 2 - minY * k };
}

/**
 * The pan that centres the focused node, or else the middle of the focused edge, at 90%; undefined when neither is in
 * the view, so the caller fits the whole view instead.
 */
export function focusTransform(
  view: MapView,
  nodePos: (n: MapNode) => Point,
  rect: Size,
  focusRef: string | null,
  focusEdgeId: string | null,
): Transform | undefined {
  const k = 0.9;
  const centre = (x: number, y: number) => ({ k, x: rect.width / 2 - x * k, y: rect.height / 2 - y * k });
  const target = focusRef !== null ? view.nodes.find((n) => n.ref === focusRef) : undefined;
  if (target !== undefined) {
    const p = nodePos(target);
    return centre(p.x + target.width / 2, p.y + target.height / 2);
  }
  if (focusEdgeId === null) return undefined;
  const edge = view.edges.find((e) => e.id === focusEdgeId || e.reverse?.id === focusEdgeId);
  const from = edge !== undefined ? view.nodes.find((n) => n.ref === edge.from) : undefined;
  const to = edge !== undefined ? view.nodes.find((n) => n.ref === edge.to) : undefined;
  if (from === undefined || to === undefined) return undefined;
  const fp = nodePos(from);
  const tp = nodePos(to);
  return centre((fp.x + from.width / 2 + tp.x + to.width / 2) / 2, (fp.y + from.height / 2 + tp.y + to.height / 2) / 2);
}
