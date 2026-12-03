import { tableLabel } from "./kinds.ts";
import type { MapEdge, MapFlowStep, MapNode, MapView } from "./types.ts";

type StepInspectorProps = {
  step: MapFlowStep;
  flowValues: ReadonlySet<string>;
  onClose: () => void;
  onJumpToTable: (table: string, store?: string) => void;
  onJumpToFlow: (value: string) => void;
};

export function StepInspector({ step, flowValues, onClose, onJumpToTable, onJumpToFlow }: StepInspectorProps) {
  const badge = step.kind === "db" ? (step.op ?? "read").toUpperCase() : step.kind.toUpperCase();
  const canJumpFlow =
    (step.kind === "external" || step.kind === "ui") && step.target !== undefined && flowValues.has(step.target);

  return (
    <aside class="inspector">
      <div class="inspector-head">
        <div>
          <h3 class="inspector-title">{step.label}</h3>
          <div class="inspector-ref">
            {badge}
            {step.file !== undefined ? ` · ${step.file}${step.line !== undefined ? `:${step.line}` : ""}` : ""}
          </div>
        </div>
        <button type="button" class="btn" onClick={onClose}>
          ✕
        </button>
      </div>
      <div class="inspector-body">
        {step.detail !== undefined && (
          <div>
            <div class="sec-label">Details</div>
            <div class="mono-box">{step.detail}</div>
          </div>
        )}
        {step.target !== undefined && (
          <div>
            <div class="sec-label">Target</div>
            <div class="mono-box">
              {step.kind === "db" ? tableLabel(step.target) : step.target}
              {step.store !== undefined ? ` (${step.store})` : ""}
            </div>
          </div>
        )}
        {step.kind === "db" && step.target !== undefined && (
          <button type="button" class="link-row" onClick={() => onJumpToTable(step.target ?? "", step.store)}>
            <span>Open table in schema</span>
            <span>→</span>
          </button>
        )}
        {canJumpFlow && step.target !== undefined && (
          <button type="button" class="link-row" onClick={() => onJumpToFlow(step.target ?? "")}>
            <span>Open target flow</span>
            <span>→</span>
          </button>
        )}
        {step.children !== undefined && step.children.length > 0 && (
          <div>
            <div class="sec-label">Sub-steps ({step.children.length})</div>
            <div class="mono-box">
              {step.children.map((c, i) => (
                <div key={`${c.label}-${i}`}>
                  {c.kind}: {c.label}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}

type GraphInspectorProps = {
  node: MapNode | null;
  edge: MapEdge | null;
  view: MapView;
  onClose: () => void;
  onOpenScope: (ref: string) => void;
  onSelectNode: (ref: string) => void;
  onOpenEndpoints: (node: MapNode) => void;
};

export function GraphInspector({
  node,
  edge,
  view,
  onClose,
  onOpenScope,
  onSelectNode,
  onOpenEndpoints,
}: GraphInspectorProps) {
  if (node === null && edge === null) return null;

  if (edge !== null) {
    return (
      <aside class="inspector">
        <div class="inspector-head">
          <div>
            <h3 class="inspector-title">
              {edge.from.split("/").pop()} → {edge.to.split("/").pop()}
            </h3>
            <div class="inspector-ref">
              {edge.via !== undefined ? `via ${edge.via}` : "relation"}
              {edge.state !== undefined ? ` · ${edge.state}` : ""}
            </div>
          </div>
          <button type="button" class="btn" onClick={onClose}>
            ✕
          </button>
        </div>
        <div class="inspector-body">
          {edge.about !== undefined && <p style={{ margin: 0, lineHeight: 1.45 }}>{edge.about}</p>}
          {edge.routes !== undefined && edge.routes.length > 0 && (
            <div>
              <div class="sec-label">Routes ({edge.routes.length})</div>
              <div class="mono-box">{edge.routes.join("\n")}</div>
            </div>
          )}
          {edge.calls !== undefined && edge.calls.length > 0 && (
            <div>
              <div class="sec-label">Calls ({edge.calls.length})</div>
              <div class="mono-box">{edge.calls.join("\n")}</div>
            </div>
          )}
        </div>
      </aside>
    );
  }

  if (node === null) return null;
  const connected = view.edges.filter((e) => e.from === node.ref || e.to === node.ref);

  return (
    <aside class="inspector">
      <div class="inspector-head">
        <div>
          <h3 class="inspector-title">{node.label}</h3>
          <div class="inspector-ref">
            {node.ref}
            {node.state !== undefined ? ` · ${node.state}` : ""}
          </div>
        </div>
        <button type="button" class="btn" onClick={onClose}>
          ✕
        </button>
      </div>
      <div class="inspector-body">
        {node.about !== undefined && <p style={{ margin: 0, lineHeight: 1.45 }}>{node.about}</p>}
        {node.drillable === true && (node.kind === "service" || node.kind === "datastore") && (
          <button type="button" class="link-row" onClick={() => onOpenScope(node.ref)}>
            <span>Open {node.kind === "service" ? "service" : "schema"}</span>
            <span>→</span>
          </button>
        )}
        {node.endpoints !== undefined && node.endpoints.length > 0 && (
          <button type="button" class="link-row" onClick={() => onOpenEndpoints(node)}>
            <span>Endpoints</span>
            <span class="tag">{node.endpoints.length}</span>
          </button>
        )}
        {node.fields !== undefined && node.fields.length > 0 && (
          <div>
            <div class="sec-label">Columns ({node.fields.length})</div>
            <div class="mono-box">
              {node.fields.map((f) => (
                <div key={f.name}>
                  {f.pk ? "PK " : f.fk !== undefined ? "FK " : ""}
                  {f.name}: {f.type}
                </div>
              ))}
            </div>
          </div>
        )}
        {node.collections !== undefined && node.collections.length > 0 && (
          <div>
            <div class="sec-label">Collections ({node.collections.length})</div>
            <div class="mono-box">
              {node.collections.map((c) => (
                <div key={c.ref}>{tableLabel(c.name)}</div>
              ))}
            </div>
          </div>
        )}
        {connected.length > 0 && (
          <div>
            <div class="sec-label">Connections ({connected.length})</div>
            <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
              {connected.slice(0, 12).map((e) => {
                const otherRef = e.from === node.ref ? e.to : e.from;
                const dir = e.from === node.ref ? "→" : "←";
                return (
                  <button key={e.id} type="button" class="link-row" onClick={() => onSelectNode(otherRef)}>
                    <span>
                      {dir} {otherRef.split("/").pop()}
                    </span>
                    {e.via !== undefined && <span class="tag">{e.via}</span>}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
