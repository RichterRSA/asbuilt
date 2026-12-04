import type { Design } from "../design/check.ts";
import type { Diff } from "../scan/diff.ts";
import { layoutView } from "./layout.ts";
import { layoutElkView } from "./layout-elk.ts";
import { layoutErView } from "./layout-er.ts";
import { buildMapData, type MapBuildOptions, type MapData, type MapView } from "./model.ts";
import { VIEWER_CSS, VIEWER_JS } from "./viewer-bundle.ts";

/** Renders a self-contained, interactive HTML architecture map synchronously using the built-in layered layout. */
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
  return renderHtml({
    ...raw,
    views: { system: layoutView(raw.views.system), services, datastores },
  });
}

/**
 * Renders a self-contained HTML architecture map asynchronously using ELK (`elkjs`) for compact,
 * orthogonal-routed system and service views.
 */
export async function renderMapAsync(design: Design, diffOrOptions?: Diff | MapBuildOptions): Promise<string> {
  const raw = buildMapData(design, diffOrOptions);
  const services: Record<string, MapView> = {};
  for (const [id, view] of Object.entries(raw.views.services)) {
    services[id] = await layoutElkView(view);
  }
  const datastores: Record<string, MapView> = {};
  for (const [id, view] of Object.entries(raw.views.datastores)) {
    datastores[id] = view.edges.length > 0 ? await layoutElkView(view) : layoutErView(view);
  }
  return renderHtml({
    ...raw,
    views: { system: await layoutElkView(raw.views.system), services, datastores },
  });
}

function renderHtml(data: MapData): string {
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
<style>${VIEWER_CSS}</style>
</head>
<body>
<div id="root"></div>
<script id="asbuilt-data" type="application/json">${json}</script>
<script>${VIEWER_JS}</script>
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
