export const MAP_CSS = `
:root {
  --bg: #f6f7f9;
  --surface: #ffffff;
  --surface-muted: #f0f2f6;
  --border: #d8dee6;
  --text: #141923;
  --text-muted: #5a6578;
  --grid-dot: #d6dce6;
  --shadow: 0 4px 16px rgba(15, 23, 42, 0.1);
  --accent-service: #2563eb;
  --accent-datastore: #7c3aed;
  --accent-external: #475569;
  --accent-component: #0d9488;
  --accent-collection: #9333ea;
  --accent-table: #7c3aed;
  --state-both: #16a34a;
  --state-planned: #2563eb;
  --state-drift: #d97706;
  --state-unchecked: #94a3b8;
  --state-outside: #64748b;
  --edge: #94a3b8;
  --edge-active: #2563eb;
  --pill-bg: #eef2f7;
  --row-hl: rgba(37, 99, 235, 0.12);
}

[data-theme="dark"] {
  --bg: #0f131a;
  --surface: #171d27;
  --surface-muted: #1e2633;
  --border: #2c3749;
  --text: #e6ebf2;
  --text-muted: #93a1b5;
  --grid-dot: #232c3b;
  --shadow: 0 6px 24px rgba(0, 0, 0, 0.45);
  --accent-service: #60a5fa;
  --accent-datastore: #a78bfa;
  --accent-external: #94a3b8;
  --accent-component: #2dd4bf;
  --accent-collection: #c084fc;
  --accent-table: #a78bfa;
  --state-both: #4ade80;
  --state-planned: #60a5fa;
  --state-drift: #fbbf24;
  --state-unchecked: #64748b;
  --state-outside: #94a3b8;
  --edge: #4b5a70;
  --edge-active: #60a5fa;
  --pill-bg: #232c3b;
  --row-hl: rgba(96, 165, 250, 0.16);
}

* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--text); }
.app { display: flex; flex-direction: column; height: 100vh; width: 100vw; }

.topbar {
  display: flex; align-items: center; gap: 10px; padding: 8px 14px;
  background: var(--surface); border-bottom: 1px solid var(--border);
  z-index: 10; flex-shrink: 0; flex-wrap: wrap;
}
.brand { font-weight: 700; font-size: 13px; letter-spacing: 0.02em; color: var(--text-muted); }
.view-tabs { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.view-tab {
  border: 1px solid var(--border); background: var(--bg); color: var(--text-muted);
  font-size: 12px; font-weight: 600; padding: 4px 10px; border-radius: 6px; cursor: pointer;
}
.view-tab:hover { color: var(--text); background: var(--surface-muted); }
.view-tab.active { background: var(--accent-service); border-color: var(--accent-service); color: #ffffff; }
.spacer { flex: 1; }

.search {
  width: 195px; padding: 5px 10px; border-radius: 6px; border: 1px solid var(--border);
  background: var(--bg); color: var(--text); font-size: 13px; outline: none;
}
.search:focus { border-color: var(--accent-service); }

.pills { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.pill-btn {
  display: inline-flex; align-items: center; gap: 5px; padding: 4px 8px; border-radius: 999px;
  border: 1px solid var(--border); background: var(--surface); color: var(--text);
  font-size: 11px; font-weight: 600; cursor: pointer;
}
.pill-btn.off { opacity: 0.42; }
.pill-btn.on { border-color: var(--accent-service); color: var(--accent-service); background: var(--pill-bg); }
.dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; }

.btn {
  padding: 5px 10px; border-radius: 6px; border: 1px solid var(--border);
  background: var(--surface); color: var(--text); font-size: 12px; font-weight: 500; cursor: pointer;
}
.btn:hover { background: var(--surface-muted); }
.btn.warn { border-color: var(--state-drift); color: var(--state-drift); }

.workspace { position: relative; flex: 1; display: flex; overflow: hidden; }
.canvas-wrap {
  position: relative; flex: 1; overflow: hidden;
  background-image: radial-gradient(var(--grid-dot) 1.1px, transparent 1.1px);
  background-size: 20px 20px;
}
svg#map-svg { width: 100%; height: 100%; display: block; cursor: grab; user-select: none; }
svg#map-svg.panning { cursor: grabbing; }

.node { cursor: pointer; transition: opacity 0.14s ease; }
.node-card { fill: var(--surface); stroke: var(--border); stroke-width: 1.5; rx: 10; filter: drop-shadow(0 2px 5px rgba(15, 23, 42, 0.08)); }
.node.boundary .node-card { fill: var(--surface-muted); stroke-dasharray: 5 4; }
.node.kind-external .node-card { stroke-dasharray: 6 3; }
.node.state-planned .node-card { stroke: var(--state-planned); stroke-dasharray: 5 4; }
.node.state-drift .node-card { stroke: var(--state-drift); stroke-width: 2; }
.node.state-unchecked .node-card { stroke: var(--state-unchecked); stroke-dasharray: 2 3; }
.node.state-outside .node-card { stroke: var(--state-outside); stroke-dasharray: 6 3; }
.node.active .node-card { stroke: var(--accent-service); stroke-width: 2.2; filter: drop-shadow(0 5px 14px rgba(37, 99, 235, 0.22)); }
.node.dimmed { opacity: 0.16; }

.node-accent { rx: 3; }
.kind-service .node-accent { fill: var(--accent-service); }
.kind-datastore .node-accent { fill: var(--accent-datastore); }
.kind-external .node-accent { fill: var(--accent-external); }
.kind-component .node-accent { fill: var(--accent-component); }
.kind-domain .node-accent { fill: var(--accent-component); }
.kind-collection .node-accent { fill: var(--accent-collection); }
.kind-table .node-accent { fill: var(--accent-table); }

.node-title { font-size: 13.5px; font-weight: 650; fill: var(--text); }
.node-sub { font-size: 11px; fill: var(--text-muted); }
.node-badge-bg { fill: var(--pill-bg); rx: 5; }
.node-badge-text { font-size: 10.5px; font-weight: 600; fill: var(--text-muted); }
.node-drill { font-size: 10.5px; font-weight: 600; fill: var(--accent-service); }

.table-header { fill: var(--surface-muted); }
.table-sep { stroke: var(--border); stroke-width: 1; }
.table-row-bg { fill: transparent; }
.table-row-bg.row-active { fill: var(--row-hl); }
.table-col-name { font-size: 11px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; fill: var(--text); }
.table-col-type { font-size: 10px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; fill: var(--text-muted); text-anchor: end; }
.table-key-pk { font-size: 9px; font-weight: 700; fill: var(--state-drift); }
.table-key-fk { font-size: 9px; font-weight: 700; fill: var(--accent-service); }

.edge { cursor: pointer; transition: opacity 0.14s ease; }
.edge-path { fill: none; stroke: var(--edge); stroke-width: 1.6; }
.edge.state-planned .edge-path { stroke: var(--state-planned); stroke-dasharray: 5 4; }
.edge.state-drift .edge-path { stroke: var(--state-drift); stroke-width: 2.1; }
.edge.state-unchecked .edge-path { stroke: var(--state-unchecked); stroke-dasharray: 2 3; }
.edge.state-outside .edge-path { stroke: var(--state-outside); stroke-dasharray: 6 3; }
.edge.active .edge-path { stroke: var(--edge-active); stroke-width: 2.3; opacity: 1; }
.edge.dimmed { opacity: 0.12; }
.edge.er-subtle .edge-path { opacity: 0.2; }
.edge.er-subtle.active .edge-path { opacity: 1; }
.edge.er-hidden { display: none; }
.edge-hit { fill: none; stroke: transparent; stroke-width: 14; }
.edge-pill-bg { fill: var(--surface); stroke: var(--border); stroke-width: 1; rx: 8; }
.edge-pill-text { font-size: 10px; font-weight: 600; fill: var(--text-muted); text-anchor: middle; dominant-baseline: central; }
.port-dot { fill: var(--edge); opacity: 0.7; }
.edge.active .port-dot { fill: var(--edge-active); opacity: 1; }

.hud-bottom { position: absolute; left: 14px; bottom: 14px; display: flex; align-items: center; gap: 8px; pointer-events: none; }
.hud-card {
  pointer-events: auto; display: flex; align-items: center; gap: 6px; padding: 5px 10px;
  background: var(--surface); border: 1px solid var(--border); border-radius: 8px;
  box-shadow: var(--shadow); font-size: 11.5px; color: var(--text-muted);
}
.hud-card button { border: none; background: none; color: var(--text); font-weight: 700; cursor: pointer; padding: 2px 6px; border-radius: 4px; }
.hud-card button:hover { background: var(--surface-muted); }

.popover {
  position: absolute; top: 14px; right: 14px; width: 316px; max-height: calc(100% - 28px);
  background: var(--surface); border: 1px solid var(--border); border-radius: 12px;
  box-shadow: var(--shadow); display: flex; flex-direction: column; overflow: hidden; z-index: 15;
}
.popover.hidden { display: none; }
.popover-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; padding: 12px 14px; border-bottom: 1px solid var(--border); }
.popover-title { font-size: 14.5px; font-weight: 700; margin: 0; }
.popover-ref { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: var(--text-muted); margin-top: 2px; word-break: break-all; }
.popover-body { padding: 12px 14px; overflow-y: auto; display: flex; flex-direction: column; gap: 12px; font-size: 12.5px; }

.sec-label { font-size: 10.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-muted); margin-bottom: 5px; }
.about-text { margin: 0; line-height: 1.45; }
.mono-list { display: flex; flex-direction: column; gap: 4px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; }
.item-row { padding: 6px 8px; border: 1px solid var(--border); border-radius: 7px; background: var(--bg); display: flex; flex-direction: column; gap: 3px; }
.tag { display: inline-block; padding: 1px 6px; border-radius: 999px; font-size: 10.5px; font-weight: 600; background: var(--pill-bg); color: var(--text-muted); }
.tag.both { color: var(--state-both); }
.tag.planned { color: var(--state-planned); }
.tag.drift { color: var(--state-drift); }
.link-row { cursor: pointer; text-align: left; width: 100%; border: 1px solid var(--border); background: var(--bg); color: var(--text); padding: 5px 8px; border-radius: 7px; font-size: 12px; display: flex; justify-content: space-between; gap: 6px; }
.link-row:hover { border-color: var(--accent-service); }

.modal-backdrop { position: fixed; inset: 0; background: rgba(15, 23, 42, 0.48); display: flex; align-items: center; justify-content: center; z-index: 30; padding: 24px; }
.modal-backdrop.hidden { display: none; }
.modal { width: min(760px, 100%); max-height: 82vh; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; box-shadow: var(--shadow); display: flex; flex-direction: column; overflow: hidden; }
.modal-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; padding: 14px 16px; border-bottom: 1px solid var(--border); }
.modal-body { padding: 14px 16px; overflow-y: auto; display: flex; flex-direction: column; gap: 10px; }
.ep-toolbar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.ep-filter { flex: 1; min-width: 180px; padding: 6px 10px; border-radius: 6px; border: 1px solid var(--border); background: var(--bg); color: var(--text); font-size: 12.5px; }
.ep-group { border: 1px solid var(--border); border-radius: 7px; background: var(--bg); }
.ep-group summary { cursor: pointer; padding: 6px 10px; font-size: 12px; font-weight: 650; display: flex; justify-content: space-between; }
.ep-items { padding: 4px 10px 8px; display: flex; flex-direction: column; gap: 4px; }
.ep-line { display: flex; align-items: center; gap: 6px; font-size: 11.5px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; }
.mbadge { padding: 1px 5px; border-radius: 4px; font-size: 10px; font-weight: 700; flex-shrink: 0; }
.m-GET { background: #dcfce7; color: #166534; }
.m-POST { background: #dbeafe; color: #1e40af; }
.m-PUT, .m-PATCH { background: #fef3c7; color: #92400e; }
.m-DELETE { background: #fee2e2; color: #991b1b; }
.m-OTHER { background: var(--pill-bg); color: var(--text-muted); }
.hidden { display: none !important; }
.flows-panel { flex: 1; display: flex; overflow: hidden; background: var(--bg); }
.flows-list { width: 330px; background: var(--surface); border-right: 1px solid var(--border); display: flex; flex-direction: column; flex-shrink: 0; }
.flows-list-head { padding: 10px 12px; border-bottom: 1px solid var(--border); }
.flows-scroll { flex: 1; overflow-y: auto; padding: 6px 10px 16px; display: flex; flex-direction: column; gap: 6px; }
.lens-tabs { display: flex; gap: 4px; }
.lens-tab { flex: 1; padding: 5px 6px; border-radius: 6px; border: 1px solid var(--border); background: var(--bg); color: var(--text-muted); font-size: 11.5px; font-weight: 600; cursor: pointer; text-align: center; }
.lens-tab.active { background: var(--accent-service); border-color: var(--accent-service); color: #ffffff; }
.flow-group { border: 1px solid var(--border); border-radius: 7px; background: var(--bg); }
.flow-group summary { cursor: pointer; padding: 6px 9px; font-size: 12px; font-weight: 650; display: flex; justify-content: space-between; align-items: center; }
.flow-group-items { padding: 2px 6px 6px; display: flex; flex-direction: column; gap: 3px; }
.nav-head { font-size: 10.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-muted); padding: 4px 6px; }
.flow-item { display: flex; align-items: center; justify-content: space-between; gap: 6px; width: 100%; border: 1px solid transparent; background: none; color: var(--text); padding: 6px 8px; border-radius: 6px; cursor: pointer; text-align: left; }
.flow-item:hover { background: var(--surface-muted); }
.flow-item.active { background: var(--pill-bg); border-color: var(--accent-service); }
.nav-meta { font-size: 10.5px; color: var(--text-muted); flex-shrink: 0; }
.flows-detail { flex: 1; display: flex; flex-direction: column; overflow: hidden; background: var(--bg); }
.flow-header { padding: 14px 20px; background: var(--surface); border-bottom: 1px solid var(--border); display: flex; justify-content: space-between; align-items: center; gap: 12px; }
.summary-strip { display: flex; flex-wrap: wrap; gap: 6px; padding: 10px 20px; background: var(--surface-muted); border-bottom: 1px solid var(--border); }
.summary-chip { display: inline-flex; align-items: center; gap: 5px; padding: 3px 8px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface); color: var(--text); font-size: 11.5px; font-weight: 600; cursor: pointer; }
.summary-chip:hover { border-color: var(--accent-service); }
.timeline-scroll { flex: 1; overflow-y: auto; padding: 20px 24px; }
.timeline { display: flex; flex-direction: column; gap: 10px; max-width: 780px; position: relative; padding-left: 14px; border-left: 2px solid var(--border); }
.step-item { display: flex; align-items: flex-start; gap: 10px; position: relative; }
.step-num { width: 22px; height: 22px; border-radius: 50%; background: var(--surface); border: 2px solid var(--border); font-size: 11px; font-weight: 700; display: flex; align-items: center; justify-content: center; flex-shrink: 0; margin-left: -26px; margin-top: 8px; color: var(--text-muted); }
.step-card { flex: 1; background: var(--surface); border: 1px solid var(--border); border-radius: 9px; padding: 9px 12px; display: flex; flex-direction: column; gap: 4px; }
.step-card.clickable { cursor: pointer; }
.step-card.clickable:hover { border-color: var(--accent-service); }
.step-top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.step-title { font-size: 13px; flex: 1; }
.step-detail { font-size: 11.5px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--text-muted); }
.step-children { margin-top: 6px; padding-left: 10px; border-left: 2px solid var(--border); display: flex; flex-direction: column; gap: 6px; }
.step-kind { padding: 1px 6px; border-radius: 4px; font-size: 10px; font-weight: 700; letter-spacing: 0.03em; }
.step-read { background: #dcfce7; color: #166534; }
.step-write { background: #dbeafe; color: #1e40af; }
.step-del { background: #fee2e2; color: #991b1b; }
.step-guard, .step-val { background: #fef3c7; color: #92400e; }
.step-ext { background: #f3e8ff; color: #6b21a8; }
.step-ui { background: #e0f2fe; color: #075985; }
.step-call { background: var(--pill-bg); color: var(--text-muted); }
.step-err { background: #fee2e2; color: #991b1b; }
.auth-pill { padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; background: #fef3c7; color: #92400e; }
.node.table-unused .node-card { opacity: 0.62; }
.enum-box { padding: 6px 8px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); font-size: 11.5px; line-height: 1.4; margin-bottom: 4px; }
`;
