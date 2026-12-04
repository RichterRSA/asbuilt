import { useEffect, useMemo, useState } from "preact/hooks";
import { DiffModal, type DiffTarget } from "./DiffModal.tsx";
import { GraphView } from "./GraphView.tsx";
import { isServiceBlindBannerWorthy } from "./graph-helpers.tsx";
import { entryBadge } from "./kinds.ts";
import { ProcessesView } from "./ProcessesView.tsx";
import { TopBar } from "./TopBar.tsx";
import type { MapData, MapNode, Mode, Scope, State } from "./types.ts";

export function App({ data }: { data: MapData }) {
  const [scope, setScope] = useState<Scope>({ kind: "system" });
  const [mode, setMode] = useState<Mode>("architecture");
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light",
  );
  const [hiddenStates, setHiddenStates] = useState<Set<State>>(() => new Set());
  const [selectedFlowId, setSelectedFlowId] = useState<string | null>(null);
  const [fullTrace, setFullTrace] = useState(false);
  const [focusRef, setFocusRef] = useState<string | null>(null);
  const [focusEdgeId, setFocusEdgeId] = useState<string | null>(null);
  const [returnFlow, setReturnFlow] = useState<{ serviceId: string; flowId: string; label: string } | null>(null);
  const [resetSignal, setResetSignal] = useState(0);
  const [exportSignal, setExportSignal] = useState(0);
  const [epModalNode, setEpModalNode] = useState<MapNode | null>(null);
  const [problemsOpen, setProblemsOpen] = useState(false);
  const [diffListOpen, setDiffListOpen] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const firstFlowService = useMemo(() => data.flows?.[0]?.service ?? null, [data.flows]);

  const handleSelectScope = (next: Scope) => {
    setScope(next);
    setFocusRef(null);
    setFocusEdgeId(null);
    setReturnFlow(null);
    if (next.kind === "datastore") {
      setMode("schema");
    } else if (mode === "schema") {
      setMode("architecture");
    }
  };

  const handleSelectMode = (next: Mode) => {
    setFocusRef(null);
    setFocusEdgeId(null);
    setReturnFlow(null);
    if (next === "processes" && scope.kind === "system" && firstFlowService !== null) {
      setScope({ kind: "service", id: firstFlowService });
    }
    setMode(next);
  };

  const handleOpenScopeRef = (ref: string) => {
    if (ref.startsWith("service:")) {
      const id = ref.slice("service:".length);
      if (data.views.services[id] !== undefined) {
        handleSelectScope({ kind: "service", id });
        return;
      }
      if (data.flows?.some((f) => f.service === id)) {
        setScope({ kind: "service", id });
        setMode("processes");
        return;
      }
    }
    if (ref.startsWith("datastore:")) {
      const id = ref.slice("datastore:".length);
      if (data.views.datastores[id] !== undefined) {
        handleSelectScope({ kind: "datastore", id });
      }
    }
  };

  const handleJumpToTable = (tableName: string, store?: string) => {
    const stores = data.views.datastores;
    const has = (id: string) => stores[id]?.nodes.some((n) => n.ref === `collection:${id}/${tableName}`) ?? false;
    const dbId = store !== undefined && stores[store] !== undefined ? store : Object.keys(stores).find(has);
    const curFlow = (data.flows ?? []).find((f) => f.id === selectedFlowId) ?? (data.flows ?? [])[0];
    if (curFlow !== undefined) {
      const b = entryBadge(curFlow.trigger, curFlow.value, curFlow.source);
      setReturnFlow({ serviceId: curFlow.service, flowId: curFlow.id, label: b.rest });
    }
    if (dbId === undefined) {
      if (store === undefined) return;
      setScope({ kind: "system" });
      setMode("architecture");
      setFocusRef(`datastore:${store}`);
      return;
    }
    setScope({ kind: "datastore", id: dbId });
    setMode("schema");
    setFocusRef(`collection:${dbId}/${tableName}`);
  };

  const handleJumpToFlow = (targetValue: string) => {
    const hit = (data.flows ?? []).find((f) => f.value === targetValue);
    if (hit === undefined) return;
    setScope({ kind: "service", id: hit.service });
    setSelectedFlowId(hit.id);
    setMode("processes");
    setReturnFlow(null);
  };

  const handleNavigateDiff = (target: DiffTarget) => {
    setReturnFlow(null);
    if (target.kind === "flow") {
      setScope({ kind: "service", id: target.serviceId });
      setSelectedFlowId(target.flowId);
      setMode("processes");
      setFocusRef(null);
      setFocusEdgeId(null);
      return;
    }
    setScope(target.scope);
    setMode(target.scope.kind === "datastore" ? "schema" : "architecture");
    setFocusRef(target.ref ?? null);
    setFocusEdgeId(target.edgeId ?? null);
  };

  const toggleState = (st: State) => {
    setHiddenStates((prev) => {
      const next = new Set(prev);
      if (next.has(st)) next.delete(st);
      else next.add(st);
      return next;
    });
  };

  const activeView = (() => {
    if (scope.kind === "datastore") {
      return { id: `datastore:${scope.id}`, view: data.views.datastores[scope.id] ?? data.views.system, isEr: true };
    }
    if (scope.kind === "service" && mode !== "processes") {
      const svcView = data.views.services[scope.id];
      if (svcView !== undefined) return { id: `service:${scope.id}`, view: svcView, isEr: false };
    }
    return { id: "system", view: data.views.system, isEr: false };
  })();

  const activeProcessService = scope.kind === "service" ? scope.id : (firstFlowService ?? "");
  const blindEntries = useMemo(
    () => Object.entries(data.blind ?? {}).filter(([, b]) => isServiceBlindBannerWorthy(b)),
    [data.blind],
  );

  return (
    <div class="app">
      <TopBar
        data={data}
        scope={scope}
        mode={mode}
        theme={theme}
        hiddenStates={hiddenStates}
        onSelectScope={handleSelectScope}
        onSelectMode={handleSelectMode}
        onToggleState={toggleState}
        onToggleTheme={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
        onResetLayout={() => setResetSignal((n) => n + 1)}
        onExportSvg={() => setExportSignal((n) => n + 1)}
        onOpenProblems={() => setProblemsOpen(true)}
        onOpenDiffList={() => setDiffListOpen(true)}
      />
      {!bannerDismissed && blindEntries.length > 0 && (
        <div class="blind-banner">
          <div>
            <strong>What asbuilt couldn&apos;t see:</strong>{" "}
            <span class="blind-banner-links">
              {blindEntries.map(([id, b]) => (
                <button key={id} type="button" class="blind-chip" onClick={() => handleOpenScopeRef(`service:${id}`)}>
                  {id} ({b.lines > 0 ? `${Math.round(b.coverage * 100)}%` : "unread"})
                </button>
              ))}
            </span>
          </div>
          <button type="button" class="btn" onClick={() => setBannerDismissed(true)}>
            ✕
          </button>
        </div>
      )}
      <div class="workspace">
        {mode === "processes" && scope.kind !== "datastore" ? (
          <ProcessesView
            flows={data.flows ?? []}
            serviceId={activeProcessService}
            blind={data.blind?.[activeProcessService]}
            selectedFlowId={selectedFlowId}
            fullTrace={fullTrace}
            onSelectFlow={setSelectedFlowId}
            onToggleFullTrace={setFullTrace}
            onJumpToTable={handleJumpToTable}
            onJumpToFlow={handleJumpToFlow}
          />
        ) : (
          <GraphView
            view={activeView.view}
            viewId={activeView.id}
            isEr={activeView.isEr}
            hiddenStates={hiddenStates}
            focusRef={focusRef}
            focusEdgeId={focusEdgeId}
            resetSignal={resetSignal}
            exportSignal={exportSignal}
            returnFlowLabel={returnFlow?.label ?? null}
            onBackToFlow={() => {
              if (returnFlow === null) return;
              setScope({ kind: "service", id: returnFlow.serviceId });
              setSelectedFlowId(returnFlow.flowId);
              setMode("processes");
              setReturnFlow(null);
            }}
            onOpenScope={handleOpenScopeRef}
            onOpenEndpoints={(node) => setEpModalNode(node)}
          />
        )}
      </div>

      {epModalNode !== null && (
        <div class="modal-backdrop" onClick={() => setEpModalNode(null)}>
          <div class="modal" onClick={(ev) => ev.stopPropagation()}>
            <div class="modal-head">
              <strong>{epModalNode.label} · Endpoints</strong>
              <button type="button" class="btn" onClick={() => setEpModalNode(null)}>
                ✕
              </button>
            </div>
            <div class="modal-body">
              {(epModalNode.endpoints ?? []).map((ep) => {
                const b = entryBadge(ep.trigger, ep.value, ep.source);
                return (
                  <div key={ep.ref} class="mono-box" style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <span class={`mbadge ${b.cls}`}>{b.badge}</span>
                    <span style={{ flex: 1 }}>{b.rest}</span>
                    {ep.state !== undefined && <span class="tag">{ep.state}</span>}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {problemsOpen && (
        <div class="modal-backdrop" onClick={() => setProblemsOpen(false)}>
          <div class="modal" onClick={(ev) => ev.stopPropagation()}>
            <div class="modal-head">
              <strong>Problems ({data.problems?.length ?? 0})</strong>
              <button type="button" class="btn" onClick={() => setProblemsOpen(false)}>
                ✕
              </button>
            </div>
            <div class="modal-body">
              {(data.problems ?? []).map((p, i) => (
                <div key={`${p.message}-${i}`} class="mono-box">
                  {p.file !== undefined && (
                    <div style={{ color: "var(--text-muted)", marginBottom: "2px" }}>
                      {p.file}
                      {p.line !== undefined ? `:${p.line}` : ""}
                    </div>
                  )}
                  <div>{p.message}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
      {diffListOpen && <DiffModal data={data} onClose={() => setDiffListOpen(false)} onNavigate={handleNavigateDiff} />}
    </div>
  );
}
