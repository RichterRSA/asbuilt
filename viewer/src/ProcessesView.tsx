import { useMemo, useState } from "preact/hooks";
import { FlowchartView } from "./FlowchartView.tsx";
import { StepInspector } from "./Inspector.tsx";
import {
  actionOwnerOf,
  type EntryKind,
  entryBadge,
  entryKindOf,
  KIND_LABELS,
  KIND_ORDER,
  shortName,
  tableLabel,
} from "./kinds.ts";
import type { MapFlow, MapFlowStep, ServiceBlind } from "./types.ts";

type Props = {
  flows: readonly MapFlow[];
  serviceId: string;
  blind?: ServiceBlind | undefined;
  selectedFlowId: string | null;
  fullTrace: boolean;
  onSelectFlow: (id: string) => void;
  onToggleFullTrace: (full: boolean) => void;
  onJumpToTable: (table: string, store?: string) => void;
  onJumpToFlow: (value: string) => void;
};

export function ProcessesView({
  flows,
  serviceId,
  blind,
  selectedFlowId,
  fullTrace,
  onSelectFlow,
  onToggleFullTrace,
  onJumpToTable,
  onJumpToFlow,
}: Props) {
  const [query, setQuery] = useState("");
  const [lens, setLens] = useState<"entry" | "tables">("entry");
  const [selectedStep, setSelectedStep] = useState<MapFlowStep | null>(null);
  const [tablesOpen, setTablesOpen] = useState(false);

  const flowValues = useMemo(() => new Set(flows.map((f) => f.value)), [flows]);

  const serviceFlows = useMemo(() => {
    const rank = (f: MapFlow) => KIND_ORDER.indexOf(entryKindOf(f.trigger, f.value, f.source));
    return flows
      .filter((f) => f.service === serviceId)
      .sort((a, b) => rank(a) - rank(b) || shortName(a.value).localeCompare(shortName(b.value)));
  }, [flows, serviceId]);

  const filteredFlows = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q === "") return serviceFlows;
    return serviceFlows.filter(
      (f) =>
        f.value.toLowerCase().includes(q) ||
        f.tables.some((t) => t.table.toLowerCase().includes(q)) ||
        f.externals.some((e) => e.toLowerCase().includes(q)) ||
        (f.steps?.some((s) => stepMatches(s, q)) ?? false),
    );
  }, [serviceFlows, query]);

  const activeFlow =
    filteredFlows.find((f) => f.id === selectedFlowId) ??
    serviceFlows.find((f) => f.id === selectedFlowId) ??
    filteredFlows[0] ??
    serviceFlows[0] ??
    null;

  const byKind = useMemo(() => {
    const map = new Map<EntryKind, MapFlow[]>();
    for (const f of filteredFlows) {
      const k = entryKindOf(f.trigger, f.value, f.source);
      const list = map.get(k) ?? [];
      list.push(f);
      map.set(k, list);
    }
    return [...map.entries()];
  }, [filteredFlows]);

  const byTable = useMemo(() => {
    const map = new Map<string, MapFlow[]>();
    for (const f of filteredFlows) {
      for (const t of f.tables) {
        const name = tableLabel(t.table);
        const list = map.get(name) ?? [];
        list.push(f);
        map.set(name, list);
      }
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [filteredFlows]);

  if (serviceFlows.length === 0) {
    return (
      <div style={{ padding: "28px", color: "var(--text-muted)", maxWidth: "680px" }}>
        <div>
          No traced processes for service <strong>{serviceId}</strong>.
        </div>
        {blind !== undefined && (
          <div class="mono-box" style={{ marginTop: "12px", display: "flex", flexDirection: "column", gap: "6px" }}>
            <strong style={{ color: "var(--text)" }}>What asbuilt couldn&apos;t see</strong>
            {(blind.roots ?? []).map((r) => (
              <div key={r.file}>
                <code>{r.file}</code> reaches {r.files} files ({r.lines} lines), none is an entry point asbuilt knows.
              </div>
            ))}
            {(blind.unreadCode ?? []).map((u) => (
              <div key={u.language}>
                {u.lines} lines of {u.language} ({u.files} files) that no extractor reads.
              </div>
            ))}
            {(blind.unreadCalls ?? []).slice(0, 5).map((c, i) => (
              <div key={`${c.file}-${c.line}-${i}`}>
                {c.file}:{c.line} {c.detail} ({c.reason ?? "unread"}
                {c.callers ? `, reached from ${c.callers} calls` : ""})
              </div>
            ))}
            {blind.unresolvedImports !== undefined && (
              <div>
                {blind.unresolvedImports.count} unresolved imports (e.g. {blind.unresolvedImports.examples.join(", ")}).
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  const badge = activeFlow !== null ? entryBadge(activeFlow.trigger, activeFlow.value, activeFlow.source) : null;

  return (
    <div class="processes-wrap">
      <aside class="proc-sidebar">
        <div class="proc-side-head">
          {blind !== undefined && (
            <div class="mono-box" style={{ fontSize: "11px", marginBottom: "6px" }}>
              ⚠ {Math.round(blind.coverage * 100)}% of {blind.lines} lines reachable from entry points
            </div>
          )}
          <input
            class="proc-search"
            type="search"
            placeholder="Filter processes or tables..."
            value={query}
            onInput={(ev) => setQuery((ev.target as HTMLInputElement).value)}
          />
          <div class="seg" style={{ width: "100%" }}>
            <button
              type="button"
              class={`seg-btn${lens === "entry" ? " active" : ""}`}
              style={{ flex: 1 }}
              onClick={() => setLens("entry")}
            >
              Entry points
            </button>
            <button
              type="button"
              class={`seg-btn${lens === "tables" ? " active" : ""}`}
              style={{ flex: 1 }}
              onClick={() => setLens("tables")}
            >
              By table
            </button>
          </div>
        </div>

        <div class="proc-scroll">
          {filteredFlows.length === 0 ? (
            <div style={{ padding: "12px", color: "var(--text-muted)", fontSize: "12px" }}>No matching processes.</div>
          ) : lens === "entry" ? (
            byKind.map(([kind, list], idx) => (
              <details
                key={kind}
                class="proc-group"
                open={idx === 0 || query !== "" || list.some((f) => f.id === activeFlow?.id)}
              >
                <summary>
                  <span>{KIND_LABELS[kind].title}</span>
                </summary>
                <div class="proc-group-items">
                  {kind === "action"
                    ? groupActionsByOwner(list).map(([owner, items], oIdx) => (
                        <details
                          key={owner}
                          class="proc-subgroup"
                          open={oIdx === 0 || query !== "" || items.some((f) => f.id === activeFlow?.id)}
                        >
                          <summary>{owner}</summary>
                          <div class="proc-group-items">
                            {items.map((f) => {
                              const b = entryBadge(f.trigger, f.value, f.source);
                              return (
                                <button
                                  key={f.id}
                                  type="button"
                                  class={`proc-item${activeFlow?.id === f.id ? " active" : ""}`}
                                  onClick={() => {
                                    onSelectFlow(f.id);
                                    setSelectedStep(null);
                                  }}
                                >
                                  <span class={`mbadge ${b.cls}`}>{b.badge}</span>
                                  <span>{b.rest}</span>
                                </button>
                              );
                            })}
                          </div>
                        </details>
                      ))
                    : list.map((f) => {
                        const b = entryBadge(f.trigger, f.value, f.source);
                        return (
                          <button
                            key={f.id}
                            type="button"
                            class={`proc-item${activeFlow?.id === f.id ? " active" : ""}`}
                            onClick={() => {
                              onSelectFlow(f.id);
                              setSelectedStep(null);
                            }}
                          >
                            <span class={`mbadge ${b.cls}`}>{b.badge}</span>
                            <span>{b.rest}</span>
                          </button>
                        );
                      })}
                </div>
              </details>
            ))
          ) : (
            byTable.map(([tbl, list]) => (
              <details key={tbl} class="proc-group" open={query !== "" || list.some((f) => f.id === activeFlow?.id)}>
                <summary>
                  <span>{tbl}</span>
                </summary>
                <div class="proc-group-items">
                  {list.map((f) => {
                    const b = entryBadge(f.trigger, f.value, f.source);
                    return (
                      <button
                        key={`${tbl}-${f.id}`}
                        type="button"
                        class={`proc-item${activeFlow?.id === f.id ? " active" : ""}`}
                        onClick={() => {
                          onSelectFlow(f.id);
                          setSelectedStep(null);
                        }}
                      >
                        <span class={`mbadge ${b.cls}`}>{b.badge}</span>
                        <span>{b.rest}</span>
                      </button>
                    );
                  })}
                </div>
              </details>
            ))
          )}
        </div>
      </aside>

      <main class="proc-main">
        {activeFlow !== null && badge !== null && (
          <>
            <div class="proc-header">
              <div class="proc-header-title">
                <span class={`mbadge ${badge.cls}`}>{badge.badge}</span>
                <span>{badge.rest}</span>
              </div>
              <div class="proc-header-actions" style={{ position: "relative" }}>
                {activeFlow.tables.length > 0 && (
                  <button type="button" class="btn" onClick={() => setTablesOpen((o) => !o)}>
                    Tables ({activeFlow.tables.length})
                  </button>
                )}
                {tablesOpen && (
                  <div class="dropdown-panel right" style={{ padding: "8px", gap: "4px", top: "calc(100% + 6px)" }}>
                    <div class="dropdown-sec" style={{ padding: "0 2px" }}>
                      Touched tables
                    </div>
                    {activeFlow.tables.map((t) => (
                      <button
                        key={`${t.store ?? ""}-${t.table}`}
                        type="button"
                        class="link-row"
                        onClick={() => {
                          setTablesOpen(false);
                          onJumpToTable(t.table, t.store);
                        }}
                      >
                        <span>{tableLabel(t.table)}</span>
                        <span class="tag">{t.ops.join(", ")}</span>
                      </button>
                    ))}
                  </div>
                )}
                <div class="seg">
                  <button
                    type="button"
                    class={`seg-btn${!fullTrace ? " active" : ""}`}
                    onClick={() => onToggleFullTrace(false)}
                  >
                    Summary
                  </button>
                  <button
                    type="button"
                    class={`seg-btn${fullTrace ? " active" : ""}`}
                    onClick={() => onToggleFullTrace(true)}
                  >
                    Full
                  </button>
                </div>
              </div>
            </div>

            <div class="workspace">
              <FlowchartView
                flow={activeFlow}
                fullTrace={fullTrace}
                flowValues={flowValues}
                selectedStep={selectedStep}
                onSelectStep={setSelectedStep}
                onJumpToTable={onJumpToTable}
                onJumpToFlow={onJumpToFlow}
              />
              {selectedStep !== null && (
                <StepInspector
                  step={selectedStep}
                  flowValues={flowValues}
                  onClose={() => setSelectedStep(null)}
                  onJumpToTable={onJumpToTable}
                  onJumpToFlow={onJumpToFlow}
                />
              )}
            </div>
          </>
        )}
      </main>
    </div>
  );
}

function groupActionsByOwner(flows: readonly MapFlow[]): [string, MapFlow[]][] {
  const byOwner = new Map<string, MapFlow[]>();
  for (const f of flows) {
    const owner = actionOwnerOf(f.file);
    const list = byOwner.get(owner) ?? [];
    list.push(f);
    byOwner.set(owner, list);
  }
  return [...byOwner.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

function stepMatches(s: MapFlowStep, q: string): boolean {
  if (s.label.toLowerCase().includes(q)) return true;
  if (s.detail?.toLowerCase().includes(q)) return true;
  return s.children?.some((c) => stepMatches(c, q)) ?? false;
}
