import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { type FlowChartNode, layoutFlowchart } from "./flowchart-layout.ts";
import type { MapFlow, MapFlowStep } from "./types.ts";

type Props = {
  flow: MapFlow;
  fullTrace: boolean;
  flowValues: ReadonlySet<string>;
  selectedStep: MapFlowStep | null;
  onSelectStep: (step: MapFlowStep | null) => void;
  onJumpToTable: (table: string, store?: string) => void;
  onJumpToFlow: (value: string) => void;
};

export function FlowchartView({
  flow,
  fullTrace,
  flowValues,
  selectedStep,
  onSelectStep,
  onJumpToTable,
  onJumpToFlow,
}: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [transform, setTransform] = useState({ x: 40, y: 16, k: 1 });
  const panRef = useRef<{ sx: number; sy: number; ox: number; oy: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);

  const layout = useMemo(
    () => layoutFlowchart(flow, expandedIds, fullTrace, flowValues),
    [flow, expandedIds, fullTrace, flowValues],
  );

  const fitToView = () => {
    const el = wrapRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 28;
    const fitW = (rect.width - pad * 2) / layout.width;
    const fitH = (rect.height - pad * 2) / layout.height;
    const k = Math.min(1.05, Math.max(0.75, Math.min(fitW, fitH)));
    setTransform({
      k,
      x: Math.max(16, (rect.width - layout.width * k) / 2),
      y: 16,
    });
  };

  useEffect(() => {
    setExpandedIds(new Set());
  }, [flow.id]);

  useEffect(() => {
    fitToView();
  }, [flow.id, layout.width]);

  const toggleGroup = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleNodeClick = (node: FlowChartNode) => {
    if (suppressClick.current) return;
    if (node.expandableId !== undefined) {
      toggleGroup(node.expandableId);
      return;
    }
    if (node.step !== undefined) onSelectStep(node.step);
  };

  const handleNodeDblClick = (node: FlowChartNode) => {
    const s = node.step;
    if (s === undefined) return;
    if (s.kind === "db" && s.target !== undefined) {
      onJumpToTable(s.target, s.store);
    } else if ((s.kind === "external" || s.kind === "ui") && s.target !== undefined && flowValues.has(s.target)) {
      onJumpToFlow(s.target);
    }
  };

  const zoomBy = (factor: number) => {
    setTransform((t) => ({ ...t, k: Math.min(2.2, Math.max(0.3, t.k * factor)) }));
  };

  return (
    <div class="canvas-wrap" ref={wrapRef}>
      <svg
        class="map-svg"
        onPointerDown={(ev) => {
          if (ev.button !== 0) return;
          panRef.current = { sx: ev.clientX, sy: ev.clientY, ox: transform.x, oy: transform.y, moved: false };
        }}
        onPointerMove={(ev) => {
          const p = panRef.current;
          if (!p) return;
          if (Math.hypot(ev.clientX - p.sx, ev.clientY - p.sy) > 4) p.moved = true;
          if (p.moved) setTransform((t) => ({ ...t, x: p.ox + (ev.clientX - p.sx), y: p.oy + (ev.clientY - p.sy) }));
        }}
        onPointerUp={() => {
          if (panRef.current?.moved) suppressClick.current = true;
          panRef.current = null;
        }}
        onClick={() => {
          if (suppressClick.current) {
            suppressClick.current = false;
            return;
          }
          onSelectStep(null);
        }}
        onWheel={(ev) => {
          ev.preventDefault();
          const rect = wrapRef.current?.getBoundingClientRect();
          if (!rect) return;
          const factor = ev.deltaY < 0 ? 1.1 : 0.9;
          setTransform((t) => {
            const nk = Math.min(2.2, Math.max(0.3, t.k * factor));
            const mx = ev.clientX - rect.left;
            const my = ev.clientY - rect.top;
            return { k: nk, x: mx - ((mx - t.x) / t.k) * nk, y: my - ((my - t.y) / t.k) * nk };
          });
        }}
      >
        <defs>
          <marker id="fc-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="var(--edge)" />
          </marker>
          <marker
            id="fc-arrow-branch"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="5"
            markerHeight="5"
            orient="auto"
          >
            <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="#dc2626" />
          </marker>
        </defs>
        <g transform={`translate(${transform.x},${transform.y}) scale(${transform.k})`}>
          {layout.groups.map((g) => (
            <rect
              key={g.id}
              class={`fc-group-box fc-group-d${g.depth % 3}`}
              x={g.x}
              y={g.y}
              width={g.width}
              height={g.height}
            />
          ))}
          {layout.edges.map((e) => {
            const lblCls =
              e.edgeKind === "yes"
                ? "fc-edge-lbl fc-lbl-yes"
                : e.edgeKind === "no"
                  ? "fc-edge-lbl fc-lbl-no"
                  : "fc-edge-lbl";
            return (
              <g key={e.id}>
                <path
                  class={e.branch ? "fc-edge-branch" : "fc-edge"}
                  d={`M ${e.x1} ${e.y1} L ${e.x2} ${e.y2}`}
                  marker-end={e.branch ? "url(#fc-arrow-branch)" : "url(#fc-arrow)"}
                />
                {e.label !== undefined && (
                  <text
                    class={lblCls}
                    x={e.branch ? (e.x1 + e.x2) / 2 : e.x1 + 10}
                    y={e.branch ? e.y1 - 6 : (e.y1 + e.y2) / 2 + 3}
                    text-anchor={e.branch ? "middle" : "start"}
                  >
                    {e.label}
                  </text>
                )}
              </g>
            );
          })}
          {layout.groups.map((g) => {
            const title = g.collapsibleId !== undefined ? `▾ ${g.label}` : g.label;
            const pillW = Math.min(g.width - 16, Math.max(70, Math.ceil(title.length * 6.8 + 18)));
            return (
              <g key={`${g.id}-hdr`}>
                <rect class="fc-group-pill" x={g.x + 8} y={g.y + 5} width={pillW} height={20} rx={5} />
                <text
                  class="fc-group-head"
                  x={g.x + 15}
                  y={g.y + 18}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    if (g.collapsibleId !== undefined) toggleGroup(g.collapsibleId);
                  }}
                >
                  {title}
                </text>
              </g>
            );
          })}
          {layout.nodes.map((n) => {
            const isSel = selectedStep !== null && n.step === selectedStep && n.shape !== "stop";
            return (
              <g
                key={n.id}
                class={`fc-node ${n.cls}${isSel ? " selected" : ""}`}
                onClick={(ev) => {
                  ev.stopPropagation();
                  handleNodeClick(n);
                }}
                onDblClick={(ev) => {
                  ev.stopPropagation();
                  handleNodeDblClick(n);
                }}
              >
                {renderShape(n)}
                {renderNodeText(n)}
              </g>
            );
          })}
        </g>
      </svg>
      <div class="hud-bottom">
        <div class="hud-card">
          <button type="button" onClick={() => zoomBy(0.85)} title="Zoom out">
            −
          </button>
          <span>{Math.round(transform.k * 100)}%</span>
          <button type="button" onClick={() => zoomBy(1.18)} title="Zoom in">
            +
          </button>
          <button type="button" onClick={fitToView} title="Fit flowchart">
            Fit
          </button>
        </div>
      </div>
    </div>
  );
}

function renderShape(n: FlowChartNode) {
  const { x, y, width: w, height: h, shape } = n;
  if (shape === "stadium" || shape === "stop") {
    return <rect class="fc-shape" x={x} y={y} width={w} height={h} rx={h / 2} />;
  }
  if (shape === "circle") {
    return <circle class="fc-shape" cx={x + w / 2} cy={y + h / 2} r={w / 2} />;
  }
  if (shape === "diamond") {
    const cx = x + w / 2;
    const cy = y + h / 2;
    return <polygon class="fc-shape" points={`${cx},${y} ${x + w},${cy} ${cx},${y + h} ${x},${cy}`} />;
  }
  if (shape === "cylinder") {
    const ry = 7;
    return (
      <g>
        <path
          class="fc-shape"
          d={`M ${x} ${y + ry} L ${x} ${y + h - ry} A ${w / 2} ${ry} 0 0 0 ${x + w} ${y + h - ry} L ${x + w} ${y + ry} Z`}
        />
        <ellipse class="fc-shape" cx={x + w / 2} cy={y + ry} rx={w / 2} ry={ry} />
      </g>
    );
  }
  if (shape === "external") {
    return (
      <g>
        <rect class="fc-shape" x={x} y={y} width={w} height={h} rx={6} />
        <rect class="fc-shape" x={x + 5} y={y} width={w - 10} height={h} fill="none" />
      </g>
    );
  }
  if (shape === "ui") {
    const s = 12;
    return <polygon class="fc-shape" points={`${x + s},${y} ${x + w},${y} ${x + w - s},${y + h} ${x},${y + h}`} />;
  }
  return <rect class="fc-shape" x={x} y={y} width={w} height={h} rx={8} />;
}

function renderNodeText(n: FlowChartNode) {
  const cx = n.x + n.width / 2;
  const cy = n.y + n.height / 2 + (n.shape === "cylinder" ? 3 : 0);
  const hasSub = n.sub !== undefined;
  const lineH = 14;
  const startY = cy - ((n.lines.length - 1) * lineH) / 2 - (hasSub ? 6 : 0);
  return (
    <g>
      {n.lines.map((line, i) => (
        <text key={line + i} class="fc-label" x={cx} y={startY + i * lineH}>
          {line}
        </text>
      ))}
      {n.sub !== undefined && (
        <text class="fc-sub" x={cx} y={startY + n.lines.length * lineH + 2}>
          {n.sub}
        </text>
      )}
    </g>
  );
}
