import { useEffect, useRef, useState } from "preact/hooks";
import { STATE_COLORS, STATE_HELP } from "./kinds.ts";
import type { MapData, Mode, Scope, State } from "./types.ts";

type Props = {
  data: MapData;
  scope: Scope;
  mode: Mode;
  theme: "light" | "dark";
  hiddenStates: ReadonlySet<State>;
  onSelectScope: (scope: Scope) => void;
  onSelectMode: (mode: Mode) => void;
  onToggleState: (st: State) => void;
  onToggleTheme: () => void;
  onResetLayout: () => void;
  onExportSvg: () => void;
  onOpenProblems: () => void;
  onOpenDiffList: () => void;
};

export function TopBar({
  data,
  scope,
  mode,
  theme,
  hiddenStates,
  onSelectScope,
  onSelectMode,
  onToggleState,
  onToggleTheme,
  onResetLayout,
  onExportSvg,
  onOpenProblems,
  onOpenDiffList,
}: Props) {
  const [scopeOpen, setScopeOpen] = useState(false);
  const [scopeQuery, setScopeQuery] = useState("");
  const [diffOpen, setDiffOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const barRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "/" && document.activeElement?.tagName !== "INPUT") {
        ev.preventDefault();
        setScopeOpen(true);
        setMenuOpen(false);
        setDiffOpen(false);
      } else if (ev.key === "Escape") {
        setScopeOpen(false);
        setDiffOpen(false);
        setMenuOpen(false);
      }
    };
    const onClick = (ev: MouseEvent) => {
      if (barRef.current && ev.target instanceof Node && !barRef.current.contains(ev.target)) {
        setScopeOpen(false);
        setDiffOpen(false);
        setMenuOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onClick);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onClick);
    };
  }, []);

  useEffect(() => {
    if (scopeOpen) setTimeout(() => searchRef.current?.focus(), 0);
    else setScopeQuery("");
  }, [scopeOpen]);

  const services = data.views.system.nodes
    .filter((n) => n.kind === "service")
    .map((n) => ({
      id: n.ref.slice("service:".length),
      label: n.label,
    }));
  const datastores = Object.keys(data.views.datastores).map((id) => ({
    id,
    label: data.views.datastores[id]?.title ?? id,
  }));

  const q = scopeQuery.trim().toLowerCase();
  const filteredServices = services.filter(
    (s) => !q || s.label.toLowerCase().includes(q) || s.id.toLowerCase().includes(q),
  );
  const filteredStores = datastores.filter(
    (d) => !q || d.label.toLowerCase().includes(q) || d.id.toLowerCase().includes(q),
  );

  const scopeLabel =
    scope.kind === "system"
      ? data.system
      : scope.kind === "service"
        ? (services.find((s) => s.id === scope.id)?.label ?? scope.id)
        : (datastores.find((d) => d.id === scope.id)?.label ?? scope.id);
  const scopeKindLabel = scope.kind === "system" ? "System" : scope.kind === "service" ? "Service" : "Store";

  const countOf = (st: State) => data.counts?.[st] ?? 0;
  const driftCount = countOf("drift");
  const plannedCount = countOf("planned");
  const problemCount = data.problems?.length ?? 0;
  const hasFlows = (data.flows?.length ?? 0) > 0;

  return (
    <header class="topbar" ref={barRef}>
      <div class="topbar-left">
        <span class="brand">asbuilt</span>
        <div class="scope-wrap">
          <button
            type="button"
            class="scope-btn"
            onClick={() => {
              setScopeOpen((o) => !o);
              setDiffOpen(false);
              setMenuOpen(false);
            }}
          >
            <span class="scope-kind">{scopeKindLabel}</span>
            <span>{scopeLabel}</span>
            <span style={{ color: "var(--text-muted)", fontSize: "10px" }}>▾</span>
          </button>
          {scopeOpen && (
            <div class="dropdown-panel">
              <input
                ref={searchRef}
                class="dropdown-search"
                type="search"
                placeholder="Jump to service or datastore (/)..."
                value={scopeQuery}
                onInput={(ev) => setScopeQuery((ev.target as HTMLInputElement).value)}
              />
              <div class="dropdown-list">
                {(!q || data.system.toLowerCase().includes(q) || "system".includes(q)) && (
                  <button
                    type="button"
                    class={`dropdown-item${scope.kind === "system" ? " active" : ""}`}
                    onClick={() => {
                      onSelectScope({ kind: "system" });
                      setScopeOpen(false);
                    }}
                  >
                    <span>{data.system}</span>
                    <span class="scope-kind">System</span>
                  </button>
                )}
                {filteredServices.length > 0 && <div class="dropdown-sec">Services</div>}
                {filteredServices.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    class={`dropdown-item${scope.kind === "service" && scope.id === s.id ? " active" : ""}`}
                    onClick={() => {
                      onSelectScope({ kind: "service", id: s.id });
                      setScopeOpen(false);
                    }}
                  >
                    <span>{s.label}</span>
                  </button>
                ))}
                {filteredStores.length > 0 && <div class="dropdown-sec">Datastores</div>}
                {filteredStores.map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    class={`dropdown-item${scope.kind === "datastore" && scope.id === d.id ? " active" : ""}`}
                    onClick={() => {
                      onSelectScope({ kind: "datastore", id: d.id });
                      setScopeOpen(false);
                    }}
                  >
                    <span>{d.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      <div class="topbar-center">
        {scope.kind === "datastore" ? (
          <div class="seg">
            <button type="button" class="seg-btn active">
              Schema
            </button>
          </div>
        ) : (
          <div class="seg">
            <button
              type="button"
              class={`seg-btn${mode === "architecture" ? " active" : ""}`}
              onClick={() => onSelectMode("architecture")}
            >
              {scope.kind === "system" ? "Overview" : "Architecture"}
            </button>
            {hasFlows && (
              <button
                type="button"
                class={`seg-btn${mode === "processes" ? " active" : ""}`}
                onClick={() => onSelectMode("processes")}
              >
                Processes
              </button>
            )}
          </div>
        )}
      </div>

      <div class="topbar-right">
        {data.hasDiff && (
          <button
            type="button"
            class={`pill-btn${driftCount > 0 || problemCount > 0 ? " btn warn" : ""}`}
            onClick={() => {
              setDiffOpen((o) => !o);
              setScopeOpen(false);
              setMenuOpen(false);
            }}
          >
            <span
              class="dot"
              style={{
                background: driftCount > 0 ? STATE_COLORS.drift : STATE_COLORS.both,
              }}
            />
            {driftCount > 0 || plannedCount > 0 ? `${driftCount} drift · ${plannedCount} planned` : "In step"}
            {problemCount > 0 ? ` · ${problemCount}!` : ""}
          </button>
        )}
        {diffOpen && data.hasDiff && (
          <div class="dropdown-panel right" style={{ padding: "10px", gap: "6px" }}>
            <div class="dropdown-sec" style={{ padding: "0 2px" }}>
              Filter graph states
            </div>
            {(["drift", "planned", "both", "unchecked", "outside"] as const).map((st) => {
              const c = countOf(st);
              if (c === 0 && st === "outside") return null;
              const off = hiddenStates.has(st);
              return (
                <button
                  key={st}
                  type="button"
                  class={`dropdown-item${off ? " off" : ""}`}
                  style={{ opacity: off ? 0.45 : 1 }}
                  title={STATE_HELP[st]}
                  onClick={() => onToggleState(st)}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                    <span class="dot" style={{ background: STATE_COLORS[st] }} />
                    {st}
                  </span>
                  <span class="tag">{c}</span>
                </button>
              );
            })}
            {driftCount + plannedCount > 0 && (
              <button
                type="button"
                class="btn"
                style={{ marginTop: "4px" }}
                onClick={() => {
                  setDiffOpen(false);
                  onOpenDiffList();
                }}
              >
                Browse drift &amp; planned ({driftCount + plannedCount})
              </button>
            )}
            {problemCount > 0 && (
              <button
                type="button"
                class="btn warn"
                style={{ marginTop: "4px" }}
                onClick={() => {
                  setDiffOpen(false);
                  onOpenProblems();
                }}
              >
                View problems ({problemCount})
              </button>
            )}
          </div>
        )}

        <button
          type="button"
          class="btn"
          aria-label="More actions"
          onClick={() => {
            setMenuOpen((o) => !o);
            setScopeOpen(false);
            setDiffOpen(false);
          }}
        >
          ⋯
        </button>
        {menuOpen && (
          <div class="dropdown-panel right" style={{ padding: "6px" }}>
            <button
              type="button"
              class="dropdown-item"
              onClick={() => {
                onToggleTheme();
                setMenuOpen(false);
              }}
            >
              <span>Theme: {theme === "dark" ? "Dark" : "Light"}</span>
            </button>
            {mode !== "processes" && (
              <>
                <button
                  type="button"
                  class="dropdown-item"
                  onClick={() => {
                    onResetLayout();
                    setMenuOpen(false);
                  }}
                >
                  <span>Reset layout</span>
                </button>
                <button
                  type="button"
                  class="dropdown-item"
                  onClick={() => {
                    onExportSvg();
                    setMenuOpen(false);
                  }}
                >
                  <span>Export SVG</span>
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </header>
  );
}
