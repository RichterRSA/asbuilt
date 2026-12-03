import { useMemo, useState } from "preact/hooks";
import { STATE_COLORS } from "./kinds.ts";
import type { Evidence, MapData, MapView, Scope } from "./types.ts";

export type DiffTarget =
  | { kind: "graph"; scope: Scope; ref?: string; edgeId?: string }
  | { kind: "flow"; serviceId: string; flowId: string };

export type DiffEntry = {
  key: string;
  state: "drift" | "planned";
  category: "Nodes" | "Connections" | "Endpoints" | "Collections";
  label: string;
  context: string;
  evidence?: string;
  target: DiffTarget;
};

type Props = {
  data: MapData;
  onClose: () => void;
  onNavigate: (target: DiffTarget) => void;
};

const CATEGORIES: readonly DiffEntry["category"][] = ["Nodes", "Connections", "Endpoints", "Collections"];

function firstEvidence(ev: readonly Evidence[] | undefined): string | undefined {
  const first = ev?.[0];
  if (first === undefined) return undefined;
  return `${first.file}:${first.line}`;
}

function collectViewDiffs(
  view: MapView,
  scope: Scope,
  context: string,
  out: Map<string, DiffEntry>,
  nodeCat: "Nodes" | "Collections" = "Nodes",
): void {
  const labelOf = new Map(view.nodes.map((n) => [n.ref, n.label]));
  for (const n of view.nodes) {
    if (n.state !== "drift" && n.state !== "planned") continue;
    const key = `${n.state}\u0000${nodeCat}\u0000${n.ref}`;
    if (out.has(key)) continue;
    const ev = firstEvidence(n.evidence);
    out.set(key, {
      key,
      state: n.state,
      category: nodeCat,
      label: n.label,
      context,
      ...(ev !== undefined ? { evidence: ev } : {}),
      target: { kind: "graph", scope, ref: n.ref },
    });
  }
  for (const e of view.edges) {
    if (e.state !== "drift" && e.state !== "planned") continue;
    const fromLbl = labelOf.get(e.from) ?? e.from;
    const toLbl = labelOf.get(e.to) ?? e.to;
    const key = `${e.state}\u0000Connections\u0000${context}\u0000${e.from}\u0000${e.to}`;
    if (out.has(key)) continue;
    const ev = firstEvidence(e.evidence);
    out.set(key, {
      key,
      state: e.state,
      category: "Connections",
      label: `${fromLbl} → ${toLbl}`,
      context: e.via !== undefined ? `${context} · ${e.via}` : context,
      ...(ev !== undefined ? { evidence: ev } : {}),
      target: { kind: "graph", scope, edgeId: e.id },
    });
  }
}

export function collectDiffEntries(data: MapData): DiffEntry[] {
  const entries = new Map<string, DiffEntry>();
  const flows = data.flows ?? [];

  collectViewDiffs(data.views.system, { kind: "system" }, "System overview", entries);

  for (const [svcId, svcView] of Object.entries(data.views.services)) {
    collectViewDiffs(svcView, { kind: "service", id: svcId }, `Service · ${svcId}`, entries);
  }

  for (const [dsId, dsView] of Object.entries(data.views.datastores)) {
    collectViewDiffs(dsView, { kind: "datastore", id: dsId }, `Store · ${dsId}`, entries, "Collections");
  }

  for (const n of data.views.system.nodes) {
    if (n.kind === "service") {
      const svcId = n.ref.slice("service:".length);
      for (const ep of n.endpoints ?? []) {
        if (ep.state !== "drift" && ep.state !== "planned") continue;
        const key = `${ep.state}\u0000Endpoints\u0000${svcId}\u0000${ep.value}`;
        if (entries.has(key)) continue;
        const flow = flows.find((f) => f.service === svcId && f.value === ep.value);
        const ev = firstEvidence(ep.evidence);
        entries.set(key, {
          key,
          state: ep.state,
          category: "Endpoints",
          label: ep.value,
          context: n.label,
          ...(ev !== undefined ? { evidence: ev } : {}),
          target:
            flow !== undefined
              ? { kind: "flow", serviceId: svcId, flowId: flow.id }
              : { kind: "graph", scope: { kind: "system" }, ref: n.ref },
        });
      }
    } else if (n.kind === "datastore") {
      const dsId = n.ref.slice("datastore:".length);
      const hasDsView = data.views.datastores[dsId] !== undefined;
      for (const col of n.collections ?? []) {
        if (col.state !== "drift" && col.state !== "planned") continue;
        const key = `${col.state}\u0000Collections\u0000${col.ref}`;
        if (entries.has(key)) continue;
        const ev = firstEvidence(col.evidence);
        entries.set(key, {
          key,
          state: col.state,
          category: "Collections",
          label: col.name,
          context: `Store · ${n.label}`,
          ...(ev !== undefined ? { evidence: ev } : {}),
          target: hasDsView
            ? { kind: "graph", scope: { kind: "datastore", id: dsId }, ref: col.ref }
            : { kind: "graph", scope: { kind: "system" }, ref: n.ref },
        });
      }
    }
  }

  return [...entries.values()].sort(
    (a, b) => (a.state === b.state ? 0 : a.state === "drift" ? -1 : 1) || a.label.localeCompare(b.label),
  );
}

export function DiffModal({ data, onClose, onNavigate }: Props) {
  const [filter, setFilter] = useState<"all" | "drift" | "planned">("all");
  const [query, setQuery] = useState("");
  const allEntries = useMemo(() => collectDiffEntries(data), [data]);

  const q = query.trim().toLowerCase();
  const visible = allEntries.filter((e) => {
    if (filter !== "all" && e.state !== filter) return false;
    if (!q) return true;
    return (
      e.label.toLowerCase().includes(q) ||
      e.context.toLowerCase().includes(q) ||
      (e.evidence?.toLowerCase().includes(q) ?? false)
    );
  });

  const driftTotal = allEntries.filter((e) => e.state === "drift").length;
  const plannedTotal = allEntries.filter((e) => e.state === "planned").length;

  return (
    <div class="modal-backdrop" onClick={onClose}>
      <div class="modal" onClick={(ev) => ev.stopPropagation()}>
        <div class="modal-head">
          <strong>Drift &amp; Planned ({allEntries.length})</strong>
          <button type="button" class="btn" onClick={onClose}>
            ✕
          </button>
        </div>
        <div style={{ padding: "10px 14px 0", display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
          <div class="seg">
            {(
              [
                ["all", `All (${allEntries.length})`],
                ["drift", `Drift (${driftTotal})`],
                ["planned", `Planned (${plannedTotal})`],
              ] as const
            ).map(([id, text]) => (
              <button
                key={id}
                type="button"
                class={`seg-btn${filter === id ? " active" : ""}`}
                onClick={() => setFilter(id)}
              >
                {text}
              </button>
            ))}
          </div>
          <input
            class="dropdown-search"
            style={{ flex: 1, minWidth: "160px" }}
            type="search"
            placeholder="Filter by name, store, or file…"
            value={query}
            onInput={(ev) => setQuery((ev.target as HTMLInputElement).value)}
          />
        </div>
        <div class="modal-body">
          {visible.length === 0 && (
            <div style={{ color: "var(--text-muted)", fontSize: "13px", padding: "12px 4px" }}>
              No matching drift or planned items.
            </div>
          )}
          {CATEGORIES.map((cat) => {
            const items = visible.filter((e) => e.category === cat);
            if (items.length === 0) return null;
            return (
              <div key={cat} style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                <div class="dropdown-sec" style={{ padding: "4px 2px 0" }}>
                  {cat} ({items.length})
                </div>
                {items.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    class="mono-box"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "8px",
                      textAlign: "left",
                      cursor: "pointer",
                      width: "100%",
                    }}
                    onClick={() => {
                      onNavigate(item.target);
                      onClose();
                    }}
                  >
                    <span class="dot" style={{ background: STATE_COLORS[item.state], flexShrink: 0 }} />
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 600, color: "var(--text)" }}>{item.label}</div>
                      <div style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                        {item.context}
                        {item.evidence !== undefined ? ` · ${item.evidence}` : ""}
                      </div>
                    </span>
                    <span class="tag">{item.state}</span>
                    <span style={{ color: "var(--text-muted)" }}>→</span>
                  </button>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
