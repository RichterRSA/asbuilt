import type { Design } from "../design/check.ts";
import type { Diff } from "../scan/diff.ts";
import { MAP_SCRIPT } from "./client.ts";
import { MAP_DRAWER_SCRIPT } from "./client-drawer.ts";
import { MAP_FLOWS_SCRIPT } from "./client-flows.ts";
import { layoutView } from "./layout.ts";
import { layoutErView } from "./layout-er.ts";
import { buildMapData, type MapBuildOptions, type MapView } from "./model.ts";
import { MAP_CSS } from "./styles.ts";

/** Renders a self-contained, interactive HTML architecture map from a design and optional scan/diff/schemas. */
export function renderMap(design: Design, diffOrOptions?: Diff | MapBuildOptions): string {
  const raw = buildMapData(design, diffOrOptions);
  const services: Record<string, MapView> = {};
  for (const [id, view] of Object.entries(raw.views.services)) {
    services[id] = layoutView(view);
  }
  const datastores: Record<string, MapView> = {};
  for (const [id, view] of Object.entries(raw.views.datastores)) {
    datastores[id] = layoutErView(view);
  }
  const data = {
    ...raw,
    views: {
      system: layoutView(raw.views.system),
      services,
      datastores,
    },
  };

  const json = JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
  const title = escapeHtml(`${data.system} — asbuilt map`);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title}</title>
<style>${MAP_CSS}</style>
</head>
<body>
<div class="app">
  <header class="topbar">
    <span class="brand">asbuilt</span>
    <nav id="view-tabs" class="view-tabs" aria-label="Views"></nav>
    <div class="spacer"></div>
    <input id="search" class="search" type="search" placeholder="Filter / jump (/)" aria-label="Filter or jump to node" />
    <div id="er-controls" class="pills" style="display:none"></div>
    <div id="state-pills" class="pills"></div>
    <button id="btn-problems" class="btn warn" type="button" style="display:none">Problems</button>
    <button id="btn-fit" class="btn" type="button" title="Fit to screen (f)">Fit</button>
    <button id="btn-reset" class="btn" type="button">Reset layout</button>
    <button id="btn-theme" class="btn" type="button">Theme</button>
    <button id="btn-export" class="btn" type="button">Export SVG</button>
  </header>
  <div class="workspace">
    <div class="canvas-wrap">
      <svg id="map-svg" xmlns="http://www.w3.org/2000/svg"></svg>
      <div class="hud-bottom">
        <div class="hud-card">
          <button id="zoom-out" type="button" title="Zoom out">−</button>
          <span id="zoom-label">100%</span>
          <button id="zoom-in" type="button" title="Zoom in">+</button>
        </div>
        <div class="hud-card" id="hud-legend">A → B : calls / uses</div>
      </div>
      <aside id="popover" class="popover hidden" aria-label="Inspector">
        <div class="popover-head">
          <div>
            <h2 id="popover-title" class="popover-title"></h2>
            <div id="popover-ref" class="popover-ref"></div>
          </div>
          <button id="popover-close" class="btn" type="button" aria-label="Close">✕</button>
        </div>
        <div id="popover-body" class="popover-body"></div>
      </aside>
    </div>
    <div id="flows-panel" class="flows-panel hidden"></div>
  </div>
  <div id="ep-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true">
    <div class="modal">
      <div class="modal-head">
        <div>
          <h2 id="ep-modal-title" class="popover-title"></h2>
          <div id="ep-modal-sub" class="popover-ref"></div>
        </div>
        <button id="ep-modal-close" class="btn" type="button" aria-label="Close">✕</button>
      </div>
      <div id="ep-modal-body" class="modal-body"></div>
    </div>
  </div>
</div>
<script id="asbuilt-data" type="application/json">${json}</script>
<script>${MAP_DRAWER_SCRIPT}\n${MAP_FLOWS_SCRIPT}\n${MAP_SCRIPT}</script>
</body>
</html>
`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
