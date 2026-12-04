import type { MapEdge, MapNode, MapPoint, MapView, ServiceBlind } from "./types.ts";

export function isServiceBlindBannerWorthy(b: ServiceBlind): boolean {
  return (
    (b.lines >= 150 && b.coverage < 0.5) ||
    (b.roots?.length ?? 0) > 0 ||
    (b.unreadCode?.length ?? 0) > 0 ||
    (b.unreadCalls?.some((c) => (c.callers ?? 0) >= 5) ?? false)
  );
}

export function formatViewerEdgePill(e: MapEdge): string | undefined {
  const fwdCount = (e.routes?.length ?? 0) + (e.calls?.length ?? 0);
  if (e.bidirectional !== true || e.reverse === undefined) {
    if (e.via !== undefined) return fwdCount > 0 ? `${e.via} · ${fwdCount}` : e.via;
    return fwdCount > 0 ? `${fwdCount}` : undefined;
  }
  const revCount = (e.reverse.routes?.length ?? 0) + (e.reverse.calls?.length ?? 0);
  const count = fwdCount + revCount;
  if (e.via !== undefined && e.reverse.via !== undefined && e.via !== e.reverse.via) {
    return `${e.via} ↔ ${e.reverse.via}`;
  }
  const via = e.via ?? e.reverse.via;
  if (via !== undefined) return count > 0 ? `${via} · ${count} ↔` : `${via} ↔`;
  return count > 0 ? `${count} ↔` : "↔";
}

export function renderArrowMarkers() {
  return (
    <defs>
      <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
        <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="var(--edge)" />
      </marker>
      <marker id="arrow-active" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
        <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="var(--edge-active)" />
      </marker>
      <marker
        id="arrow-start"
        viewBox="0 0 10 10"
        refX="9"
        refY="5"
        markerWidth="6"
        markerHeight="6"
        orient="auto-start-reverse"
      >
        <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="var(--edge)" />
      </marker>
      <marker
        id="arrow-start-active"
        viewBox="0 0 10 10"
        refX="9"
        refY="5"
        markerWidth="6"
        markerHeight="6"
        orient="auto-start-reverse"
      >
        <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="var(--edge-active)" />
      </marker>
    </defs>
  );
}

export function computeRepoBoxes(
  view: MapView,
  viewId: string,
  viewOverrides: Record<string, MapPoint> | undefined,
): { repo: string; x: number; y: number; width: number; height: number }[] {
  if (view.groups !== undefined && view.groups.length > 0 && viewOverrides === undefined) {
    return view.groups.map((g) => ({ repo: g.label, x: g.x, y: g.y, width: g.width, height: g.height }));
  }
  if (viewId !== "system") return [];
  const byRepo = new Map<string, { minX: number; minY: number; maxX: number; maxY: number }>();
  for (const n of view.nodes) {
    if (n.repo === undefined) continue;
    const p = viewOverrides?.[n.ref] ?? { x: n.x, y: n.y };
    const cur = byRepo.get(n.repo);
    if (cur === undefined) {
      byRepo.set(n.repo, { minX: p.x, minY: p.y, maxX: p.x + n.width, maxY: p.y + n.height });
    } else {
      cur.minX = Math.min(cur.minX, p.x);
      cur.minY = Math.min(cur.minY, p.y);
      cur.maxX = Math.max(cur.maxX, p.x + n.width);
      cur.maxY = Math.max(cur.maxY, p.y + n.height);
    }
  }
  if (byRepo.size < 2) return [];
  return [...byRepo.entries()].map(([repo, b]) => ({
    repo,
    x: b.minX - 24,
    y: b.minY - 34,
    width: b.maxX - b.minX + 48,
    height: b.maxY - b.minY + 58,
  }));
}

function wrapLabel(text: string, maxChars: number, maxLines: number): string[] {
  const tokens = text
    .trim()
    .split(/(?<=[_/-])|\s+/)
    .filter((t) => t.length > 0);
  const lines: string[] = [];
  let cur = "";
  const pushOrSplit = (tok: string) => {
    if (tok.length <= maxChars) {
      cur = tok;
      return;
    }
    let rest = tok;
    while (rest.length > maxChars && lines.length < maxLines - 1) {
      lines.push(rest.slice(0, maxChars));
      rest = rest.slice(maxChars);
    }
    cur = rest;
  };
  for (const tok of tokens) {
    const sep = cur.length > 0 && !/[_/-]$/.test(cur) ? " " : "";
    if (cur.length === 0) {
      pushOrSplit(tok);
    } else if (cur.length + sep.length + tok.length <= maxChars) {
      cur += `${sep}${tok}`;
    } else if (lines.length < maxLines - 1) {
      lines.push(cur);
      pushOrSplit(tok);
    } else {
      cur += `${sep}${tok}`;
    }
  }
  if (cur.length > 0 && lines.length < maxLines) lines.push(cur);
  const last = lines[lines.length - 1];
  if (last !== undefined && last.length > maxChars) {
    lines[lines.length - 1] = `${last.slice(0, Math.max(1, maxChars - 1))}…`;
  }
  return lines.length > 0 ? lines : [text];
}

export function renderSemanticNode(n: MapNode, stateColor: string | undefined) {
  const w = n.width;
  const h = n.height;
  const maxTitleChars = Math.max(14, Math.floor((w - 38) / 7.8));
  const titleLines = wrapLabel(n.label, maxTitleChars, 2);
  const twoLines = titleLines.length > 1;
  const subText =
    n.sublabel !== undefined ? wrapLabel(n.sublabel, Math.max(18, Math.floor((w - 34) / 6.5)), 1)[0] : undefined;

  if (n.kind === "datastore" || n.kind === "collection") {
    const ry = 8;
    const bodyD = `M 0 ${ry} L 0 ${h - ry} A ${w / 2} ${ry} 0 0 0 ${w} ${h - ry} L ${w} ${ry} Z`;
    const titleY = twoLines ? h / 2 - 12 : h / 2 - 2;
    const subY = twoLines ? h / 2 + 21 : h / 2 + 15;
    return (
      <g>
        <path class="node-card node-shape-datastore" d={bodyD} />
        <ellipse class="node-card node-shape-datastore" cx={w / 2} cy={ry} rx={w / 2} ry={ry} />
        {stateColor !== undefined && <circle cx={w - 14} cy={22} r={4.5} fill={stateColor} />}
        <text class="node-title" x={w / 2} y={titleY} text-anchor="middle">
          {titleLines.map((line, i) => (
            <tspan key={line} x={w / 2} dy={i === 0 ? 0 : 16}>
              {line}
            </tspan>
          ))}
        </text>
        {subText !== undefined && (
          <text class="node-sub" x={w / 2} y={subY} text-anchor="middle">
            {subText}
          </text>
        )}
        {n.drillable === true && (
          <text class="node-drill" x={w / 2} y={h - 10} text-anchor="middle">
            Open schema →
          </text>
        )}
      </g>
    );
  }

  if (n.kind === "external") {
    const titleY = twoLines ? h / 2 - 12 : h / 2 - 4;
    const subY = twoLines ? h / 2 + 20 : h / 2 + 14;
    return (
      <g>
        <rect class="node-card node-shape-external" width={w} height={h} rx={8} />
        <rect class="node-shape-external-inner" x={5} y={5} width={w - 10} height={h - 10} rx={5} fill="none" />
        {stateColor !== undefined && <circle cx={w - 15} cy={16} r={4.5} fill={stateColor} />}
        <text class="node-title" x={w / 2} y={titleY} text-anchor="middle">
          {titleLines.map((line, i) => (
            <tspan key={line} x={w / 2} dy={i === 0 ? 0 : 16}>
              {line}
            </tspan>
          ))}
        </text>
        {subText !== undefined && (
          <text class="node-sub" x={w / 2} y={subY} text-anchor="middle">
            {subText}
          </text>
        )}
      </g>
    );
  }

  if (n.kind === "service") {
    const titleY = twoLines ? h / 2 - 16 : h / 2 - 8;
    const subY = twoLines ? h / 2 + 17 : h / 2 + 10;
    const blindLabel =
      n.blind !== undefined && isServiceBlindBannerWorthy(n.blind)
        ? n.blind.lines > 0
          ? `⚠ ${Math.round(n.blind.coverage * 100)}%`
          : "⚠ blind"
        : null;
    const blindW = blindLabel !== null ? blindLabel.length * 6.2 + 10 : 0;
    return (
      <g>
        <rect class="node-card node-shape-service" width={w} height={h} rx={18} />
        {stateColor !== undefined && <circle cx={w - 16} cy={16} r={4.5} fill={stateColor} />}
        {blindLabel !== null && (
          <g transform="translate(10, 8)">
            <rect class="node-blind-bg" width={blindW} height={16} />
            <text class="node-blind-text" x={blindW / 2} y={11.5} text-anchor="middle">
              {blindLabel}
            </text>
          </g>
        )}
        <text class="node-title" x={w / 2} y={titleY} text-anchor="middle">
          {titleLines.map((line, i) => (
            <tspan key={line} x={w / 2} dy={i === 0 ? 0 : 16}>
              {line}
            </tspan>
          ))}
        </text>
        {subText !== undefined && (
          <text class="node-sub" x={w / 2} y={subY} text-anchor="middle">
            {subText}
          </text>
        )}
        {n.drillable === true && (
          <text class="node-drill" x={w / 2} y={h - 12} text-anchor="middle">
            Open →
          </text>
        )}
      </g>
    );
  }

  return (
    <g>
      <rect class="node-card node-shape-component" width={w} height={h} />
      <rect class="node-accent" x={0} y={8} width={4} height={Math.max(12, h - 16)} />
      {stateColor !== undefined && <circle cx={w - 14} cy={15} r={4.5} fill={stateColor} />}
      <text class="node-title" x={14} y={24}>
        {titleLines.map((line, i) => (
          <tspan key={line} x={14} dy={i === 0 ? 0 : 16}>
            {line}
          </tspan>
        ))}
      </text>
      {subText !== undefined && (
        <text class="node-sub" x={14} y={twoLines ? 56 : 40}>
          {subText}
        </text>
      )}
      {n.drillable === true && (
        <text class="node-drill" x={w - 14} y={h - 12} text-anchor="end">
          Open →
        </text>
      )}
    </g>
  );
}

export function renderTableContent(n: MapNode) {
  const fields = n.fields ?? [];
  const headerLabel = wrapLabel(n.label, Math.max(14, Math.floor((n.width - 28) / 7.8)), 1)[0] ?? n.label;
  return (
    <g>
      <rect class="node-card" width={n.width} height={n.height} />
      <rect class="node-accent" x={0} y={8} width={4} height={Math.max(12, n.height - 16)} />
      <rect class="table-header" x={4} y={1} width={n.width - 5} height={32} rx={8} />
      <line class="table-sep" x1={1} y1={33} x2={n.width - 1} y2={33} />
      <text class="node-title" x={14} y={21}>
        {headerLabel}
      </text>
      {fields.slice(0, 14).map((f, idx) => {
        const y = 36 + idx * 20;
        return (
          <g key={f.name}>
            {f.pk === true && (
              <text class="table-key-pk" x={12} y={y + 13}>
                PK
              </text>
            )}
            {f.pk !== true && f.fk !== undefined && (
              <text class="table-key-fk" x={12} y={y + 13}>
                FK
              </text>
            )}
            <text class="table-col-name" x={32} y={y + 13}>
              {f.name}
            </text>
            <text class="table-col-type" x={n.width - 12} y={y + 13}>
              {f.type}
            </text>
          </g>
        );
      })}
    </g>
  );
}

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
