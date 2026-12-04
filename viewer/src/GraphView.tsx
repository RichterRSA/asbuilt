import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  computeRepoBoxes,
  edgePath,
  formatViewerEdgePill,
  renderArrowMarkers,
  renderSemanticNode,
  renderTableContent,
} from "./graph-helpers.tsx";
import { GraphInspector } from "./Inspector.tsx";
import { STATE_COLORS } from "./kinds.ts";
import { routeOrthogonalEdges } from "./ortho-route.ts";
import type { MapNode, MapView, State } from "./types.ts";

type Props = {
  view: MapView;
  viewId: string;
  isEr: boolean;
  hiddenStates: ReadonlySet<State>;
  focusRef: string | null;
  focusEdgeId: string | null;
  resetSignal: number;
  exportSignal: number;
  returnFlowLabel: string | null;
  onBackToFlow: () => void;
  onOpenScope: (ref: string) => void;
  onOpenEndpoints: (node: MapNode) => void;
};

export function GraphView({
  view,
  viewId,
  isEr,
  hiddenStates,
  focusRef,
  focusEdgeId,
  resetSignal,
  exportSignal,
  returnFlowLabel,
  onBackToFlow,
  onOpenScope,
  onOpenEndpoints,
}: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [selectedRef, setSelectedRef] = useState<string | null>(focusRef);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [hoveredRef, setHoveredRef] = useState<string | null>(null);
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<Record<string, Record<string, { x: number; y: number }>>>({});
  const [erWires, setErWires] = useState<"subtle" | "selected" | "all">("subtle");
  const [hideUnused, setHideUnused] = useState(false);
  const [transform, setTransform] = useState({ x: 0, y: 0, k: 1 });
  const dragRef = useRef<{ ref: string; sx: number; sy: number; ox: number; oy: number; moved: boolean } | null>(null);
  const panRef = useRef<{ sx: number; sy: number; ox: number; oy: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);

  useEffect(() => {
    setSelectedRef(focusRef);
    const resolvedEdge =
      focusEdgeId !== null
        ? (view.edges.find((e) => e.id === focusEdgeId || e.reverse?.id === focusEdgeId)?.id ?? focusEdgeId)
        : null;
    setSelectedEdgeId(resolvedEdge);
  }, [viewId, focusRef, focusEdgeId, view.edges]);

  useEffect(() => {
    if (resetSignal === 0) return;
    setOverrides((prev) => {
      const next = { ...prev };
      delete next[viewId];
      return next;
    });
    fitToView();
  }, [resetSignal]);

  useEffect(() => {
    if (exportSignal === 0 || svgRef.current === null) return;
    const xml = new XMLSerializer().serializeToString(svgRef.current);
    const blob = new Blob([xml], { type: "image/svg+xml" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${viewId.replace(/:/g, "-")}.svg`;
    a.click();
  }, [exportSignal]);

  const nodePos = (n: MapNode) => overrides[viewId]?.[n.ref] ?? { x: n.x, y: n.y };

  const fitToView = () => {
    const el = wrapRef.current;
    if (!el || view.nodes.length === 0) return;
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
    const rect = el.getBoundingClientRect();
    const pad = 48;
    const gw = Math.max(1, maxX - minX);
    const gh = Math.max(1, maxY - minY);
    const k = Math.min(1.2, Math.max(0.18, Math.min((rect.width - pad * 2) / gw, (rect.height - pad * 2) / gh)));
    setTransform({ k, x: (rect.width - gw * k) / 2 - minX * k, y: (rect.height - gh * k) / 2 - minY * k });
  };

  useEffect(() => {
    if (focusRef !== null) {
      const target = view.nodes.find((n) => n.ref === focusRef);
      const rect = wrapRef.current?.getBoundingClientRect();
      if (target !== undefined && rect !== undefined) {
        const p = nodePos(target);
        setTransform({
          k: 0.9,
          x: rect.width / 2 - (p.x + target.width / 2) * 0.9,
          y: rect.height / 2 - (p.y + target.height / 2) * 0.9,
        });
        return;
      }
    }
    if (focusEdgeId !== null) {
      const edge = view.edges.find((e) => e.id === focusEdgeId || e.reverse?.id === focusEdgeId);
      const rect = wrapRef.current?.getBoundingClientRect();
      if (edge !== undefined && rect !== undefined) {
        const from = view.nodes.find((n) => n.ref === edge.from);
        const to = view.nodes.find((n) => n.ref === edge.to);
        if (from !== undefined && to !== undefined) {
          const fp = nodePos(from);
          const tp = nodePos(to);
          const mx = (fp.x + from.width / 2 + tp.x + to.width / 2) / 2;
          const my = (fp.y + from.height / 2 + tp.y + to.height / 2) / 2;
          setTransform({
            k: 0.9,
            x: rect.width / 2 - mx * 0.9,
            y: rect.height / 2 - my * 0.9,
          });
          return;
        }
      }
    }
    fitToView();
  }, [viewId, focusRef, focusEdgeId]);

  const nodeByRef = useMemo(() => new Map(view.nodes.map((n) => [n.ref, n])), [view.nodes]);
  const edgePairs = useMemo(() => new Set(view.edges.map((e) => `${e.from}\u0000${e.to}`)), [view.edges]);
  const viewOverrides = overrides[viewId];
  const liveRoutes = useMemo(() => {
    if (viewOverrides === undefined) return null;
    const moved = Object.keys(viewOverrides);
    if (moved.length === 0) return null;
    return routeOrthogonalEdges(
      view.nodes,
      (n) => viewOverrides[n.ref] ?? { x: n.x, y: n.y },
      view.edges,
      new Set(moved),
    );
  }, [view.nodes, view.edges, viewOverrides]);
  const repoBoxes = useMemo(() => computeRepoBoxes(view, viewId, viewOverrides), [view, viewId, viewOverrides]);
  const activeRef = hoveredRef ?? selectedRef;

  const { activeEdges, neighbors } = useMemo(() => {
    const edges = new Set<string>();
    const nbrs = new Set<string>();
    const focusEdge = hoveredEdgeId ?? selectedEdgeId;
    if (activeRef !== null) {
      nbrs.add(activeRef);
      for (const e of view.edges) {
        if (e.from === activeRef || e.to === activeRef) {
          edges.add(e.id);
          nbrs.add(e.from);
          nbrs.add(e.to);
        }
      }
    } else if (focusEdge !== null) {
      const e = view.edges.find((x) => x.id === focusEdge);
      if (e !== undefined) {
        edges.add(e.id);
        nbrs.add(e.from);
        nbrs.add(e.to);
      }
    }
    return { activeEdges: edges, neighbors: nbrs };
  }, [activeRef, hoveredEdgeId, selectedEdgeId, view.edges]);

  const selectedNode = selectedRef !== null ? (nodeByRef.get(selectedRef) ?? null) : null;
  const selectedEdge = selectedEdgeId !== null ? (view.edges.find((e) => e.id === selectedEdgeId) ?? null) : null;

  return (
    <div class="canvas-wrap" ref={wrapRef}>
      <svg
        ref={svgRef}
        class="map-svg"
        onPointerDown={(ev) => {
          if (ev.button !== 0) return;
          panRef.current = { sx: ev.clientX, sy: ev.clientY, ox: transform.x, oy: transform.y, moved: false };
        }}
        onPointerMove={(ev) => {
          const d = dragRef.current;
          if (d !== null) {
            if (Math.hypot(ev.clientX - d.sx, ev.clientY - d.sy) > 4) d.moved = true;
            if (d.moved) {
              const dx = (ev.clientX - d.sx) / transform.k;
              const dy = (ev.clientY - d.sy) / transform.k;
              setOverrides((prev) => ({
                ...prev,
                [viewId]: { ...(prev[viewId] ?? {}), [d.ref]: { x: d.ox + dx, y: d.oy + dy } },
              }));
            }
            return;
          }
          const p = panRef.current;
          if (p !== null) {
            if (Math.hypot(ev.clientX - p.sx, ev.clientY - p.sy) > 4) p.moved = true;
            if (p.moved) setTransform((t) => ({ ...t, x: p.ox + (ev.clientX - p.sx), y: p.oy + (ev.clientY - p.sy) }));
          }
        }}
        onPointerUp={() => {
          if (dragRef.current !== null) {
            const d = dragRef.current;
            dragRef.current = null;
            suppressClick.current = true;
            if (!d.moved) {
              setSelectedRef(d.ref);
              setSelectedEdgeId(null);
            }
          }
          if (panRef.current !== null) {
            if (panRef.current.moved) suppressClick.current = true;
            panRef.current = null;
          }
        }}
        onClick={() => {
          if (suppressClick.current) {
            suppressClick.current = false;
            return;
          }
          setSelectedRef(null);
          setSelectedEdgeId(null);
        }}
        onWheel={(ev) => {
          ev.preventDefault();
          const rect = wrapRef.current?.getBoundingClientRect();
          if (!rect) return;
          const factor = ev.deltaY < 0 ? 1.12 : 0.89;
          setTransform((t) => {
            const nk = Math.min(2.6, Math.max(0.15, t.k * factor));
            const mx = ev.clientX - rect.left;
            const my = ev.clientY - rect.top;
            return { k: nk, x: mx - ((mx - t.x) / t.k) * nk, y: my - ((my - t.y) / t.k) * nk };
          });
        }}
      >
        {renderArrowMarkers()}
        <g transform={`translate(${transform.x},${transform.y}) scale(${transform.k})`}>
          {repoBoxes.map((b) => (
            <g key={b.repo}>
              <rect class="repo-boundary" x={b.x} y={b.y} width={b.width} height={b.height} rx={14} />
              <text class="repo-boundary-lbl" x={b.x + 14} y={b.y + 20}>
                {b.repo}
              </text>
            </g>
          ))}
          {view.edges.map((e) => {
            const from = nodeByRef.get(e.from);
            const to = nodeByRef.get(e.to);
            if (!from || !to) return null;
            if (e.state !== undefined && hiddenStates.has(e.state)) return null;
            const isBi = edgePairs.has(`${e.to}\u0000${e.from}`);
            const livePts = liveRoutes?.points.get(e.id);
            const routedEdge = livePts !== undefined ? { ...e, points: livePts } : e;
            const path = edgePath(nodePos(from), from, nodePos(to), to, routedEdge, isBi, true);
            const active = activeEdges.has(e.id);
            const dimmed = (activeRef !== null || hoveredEdgeId !== null || selectedEdgeId !== null) && !active;
            const erCls = isEr
              ? erWires === "selected" && !active
                ? " er-hidden"
                : erWires === "subtle"
                  ? " er-subtle"
                  : ""
              : "";
            return (
              <g
                key={e.id}
                class={`edge${e.state !== undefined ? ` state-${e.state}` : ""}${active ? " active" : ""}${dimmed ? " dimmed" : ""}${erCls}`}
                onPointerEnter={() => setHoveredEdgeId(e.id)}
                onPointerLeave={() => setHoveredEdgeId((h) => (h === e.id ? null : h))}
                onClick={(ev) => {
                  ev.stopPropagation();
                  setSelectedEdgeId(e.id);
                  setSelectedRef(null);
                }}
              >
                <path class="edge-hit" d={path.d} />
                <path
                  class="edge-path"
                  d={path.d}
                  marker-start={
                    e.bidirectional === true ? (active ? "url(#arrow-start-active)" : "url(#arrow-start)") : undefined
                  }
                  marker-end={active ? "url(#arrow-active)" : "url(#arrow)"}
                />
                {active && !isEr && <path class="edge-flow edge-flow-fwd" d={path.d} />}
                {active && !isEr && e.bidirectional === true && <path class="edge-flow edge-flow-rev" d={path.d} />}
                {(() => {
                  if (isEr && !active) return null;
                  const pill = formatViewerEdgePill(e);
                  if (pill === undefined) return null;
                  const pw = pill.length * 6.2 + 12;
                  const liveLbl = liveRoutes?.labelPos.get(e.id) ?? e.labelPos;
                  const lx = liveLbl !== undefined ? liveLbl.x : path.mx;
                  const ly = liveLbl !== undefined ? liveLbl.y : path.my;
                  return (
                    <g transform={`translate(${lx},${ly})`}>
                      <rect class="edge-pill-bg" x={-pw / 2} y={-9} width={pw} height={18} />
                      <text class="edge-pill-text">{pill}</text>
                    </g>
                  );
                })()}
              </g>
            );
          })}
          {view.nodes.map((n) => {
            if (n.state !== undefined && hiddenStates.has(n.state)) return null;
            const unused =
              isEr &&
              n.kind === "table" &&
              n.impact !== undefined &&
              n.impact.reads.length + n.impact.writes.length + n.impact.deletes.length === 0;
            if (hideUnused && unused) return null;
            const p = nodePos(n);
            const active = selectedRef === n.ref;
            const dimmed = neighbors.size > 0 && !neighbors.has(n.ref);
            const cls = [
              "node",
              `kind-${n.kind}`,
              n.state !== undefined ? `state-${n.state}` : "",
              n.boundary === true ? "boundary" : "",
              active ? "active" : "",
              dimmed ? "dimmed" : "",
              unused ? "table-unused" : "",
            ]
              .filter(Boolean)
              .join(" ");
            return (
              <g
                key={n.ref}
                class={cls}
                transform={`translate(${p.x},${p.y})`}
                onPointerDown={(ev) => {
                  if (ev.button !== 0) return;
                  ev.stopPropagation();
                  dragRef.current = { ref: n.ref, sx: ev.clientX, sy: ev.clientY, ox: p.x, oy: p.y, moved: false };
                }}
                onPointerEnter={() => setHoveredRef(n.ref)}
                onPointerLeave={() => setHoveredRef((h) => (h === n.ref ? null : h))}
                onDblClick={(ev) => {
                  ev.stopPropagation();
                  if (n.drillable === true && (n.kind === "service" || n.kind === "datastore")) {
                    onOpenScope(n.ref);
                  }
                }}
              >
                {n.kind === "table" && n.fields !== undefined
                  ? renderTableContent(n)
                  : renderSemanticNode(n, n.state !== undefined ? STATE_COLORS[n.state] : undefined)}
              </g>
            );
          })}
        </g>
      </svg>

      <div class="hud-bottom">
        {returnFlowLabel !== null && (
          <div class="hud-card">
            <button type="button" onClick={onBackToFlow}>
              ← Back to {returnFlowLabel}
            </button>
          </div>
        )}
        <div class="hud-card">
          <button type="button" onClick={() => setTransform((t) => ({ ...t, k: Math.max(0.15, t.k * 0.85) }))}>
            −
          </button>
          <span>{Math.round(transform.k * 100)}%</span>
          <button type="button" onClick={() => setTransform((t) => ({ ...t, k: Math.min(2.6, t.k * 1.18) }))}>
            +
          </button>
          <button type="button" onClick={fitToView}>
            Fit
          </button>
        </div>
        {isEr && (
          <div class="hud-card">
            <span>Wires:</span>
            {(["subtle", "selected", "all"] as const).map((m) => (
              <button key={m} type="button" class={erWires === m ? "active" : ""} onClick={() => setErWires(m)}>
                {m}
              </button>
            ))}
            <button type="button" class={hideUnused ? "active" : ""} onClick={() => setHideUnused((h) => !h)}>
              Hide unused
            </button>
          </div>
        )}
      </div>

      <GraphInspector
        node={selectedNode}
        edge={selectedEdge}
        view={view}
        onClose={() => {
          setSelectedRef(null);
          setSelectedEdgeId(null);
        }}
        onOpenScope={onOpenScope}
        onSelectNode={(ref) => {
          setSelectedRef(ref);
          setSelectedEdgeId(null);
        }}
        onOpenEndpoints={onOpenEndpoints}
      />
    </div>
  );
}
