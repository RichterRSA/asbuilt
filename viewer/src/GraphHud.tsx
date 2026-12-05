import type { Transform } from "./viewport.ts";

export type ErWires = "subtle" | "selected" | "all";

type Props = {
  transform: Transform;
  setTransform: (update: (t: Transform) => Transform) => void;
  onFit: () => void;
  returnFlowLabel: string | null;
  onBackToFlow: () => void;
  isEr: boolean;
  erWires: ErWires;
  setErWires: (wires: ErWires) => void;
  hideUnused: boolean;
  toggleHideUnused: () => void;
};

/** The controls under the graph: back to a flow, zoom and fit, and in an ER view, which wires and tables show. */
export function GraphHud(props: Props) {
  const { transform, setTransform, isEr, erWires, setErWires, hideUnused, returnFlowLabel } = props;
  return (
    <div class="hud-bottom">
      {returnFlowLabel !== null && (
        <div class="hud-card">
          <button type="button" onClick={props.onBackToFlow}>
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
        <button type="button" onClick={props.onFit}>
          Fit
        </button>
      </div>
      {isEr && (
        <div class="hud-card">
          <span>Wires:</span>
          {(["subtle", "selected", "all"] satisfies ErWires[]).map((m) => (
            <button key={m} type="button" class={erWires === m ? "active" : ""} onClick={() => setErWires(m)}>
              {m}
            </button>
          ))}
          <button type="button" class={hideUnused ? "active" : ""} onClick={props.toggleHideUnused}>
            Hide unused
          </button>
        </div>
      )}
    </div>
  );
}
