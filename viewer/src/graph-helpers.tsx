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
