export const MAP_DRAWER_SCRIPT = `
function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function methodBadge(val) {
  const m = (val || "").split(" ")[0];
  const cls = ["GET", "POST", "PUT", "PATCH", "DELETE"].includes(m) ? "m-" + m : "m-OTHER";
  const rest = cls === "m-OTHER" ? val : val.slice(m.length + 1);
  return { badge: '<span class="mbadge ' + cls + '">' + esc(cls === "m-OTHER" ? "ACTION" : m) + "</span>", method: cls === "m-OTHER" ? "ACTION" : m, rest };
}

function renderViewTabs(data, state, switchView) {
  const el = document.getElementById("view-tabs");
  if (!el) return;
  const tabs = [{ id: "system", label: (data.system || "System") + " (overview)" }];
  if (data.flows && data.flows.length > 0) tabs.push({ id: "processes", label: "Processes (" + data.flows.length + ")" });
  for (const id of Object.keys(data.views.services || {})) {
    const v = data.views.services[id];
    tabs.push({ id: "service:" + id, label: "svc: " + (v.title || id) });
  }
  for (const id of Object.keys(data.views.datastores || {})) {
    const v = data.views.datastores[id];
    tabs.push({ id: "datastore:" + id, label: "db: " + (v.title || id) });
  }
  el.innerHTML = tabs.map((t) => '<button class="view-tab' + (state.viewId === t.id ? " active" : "") + '" data-tab="' + esc(t.id) + '">' + esc(t.label) + "</button>").join("");
  for (const b of el.querySelectorAll("[data-tab]")) {
    b.onclick = () => switchView(b.getAttribute("data-tab"));
  }
}

function renderErControls(view, state, rerender) {
  const el = document.getElementById("er-controls");
  if (!el) return;
  const isEr = state.viewId.startsWith("datastore:") && view.nodes.some((n) => n.kind === "table");
  if (!isEr) {
    el.style.display = "none";
    el.innerHTML = "";
    return;
  }
  el.style.display = "flex";
  const hubRefs = [...new Set(view.edges.filter((e) => e.hub).map((e) => e.to.split("/").pop()))];
  const btns = [];
  if (state.returnFlowId) btns.push('<button class="pill-btn on" id="er-back-flow">← Back to process</button>');
  btns.push('<button class="pill-btn on" id="er-wires">Wires: ' + esc(state.erWires) + "</button>");
  if (hubRefs.length > 0) {
    btns.push('<button class="pill-btn' + (state.muteHubs ? " on" : "") + '" id="er-mute-hubs">' + (state.muteHubs ? "Hubs muted (" + esc(hubRefs.join(", ")) + ")" : "Mute hubs (" + esc(hubRefs.join(", ")) + ")") + "</button>");
  }
  const unusedCount = view.nodes.filter((n) => n.kind === "table" && !n.impact).length;
  if (unusedCount > 0) {
    btns.push('<button class="pill-btn' + (state.hideUnusedTables ? " on" : "") + '" id="er-hide-unused">' + (state.hideUnusedTables ? "Unused hidden (" + unusedCount + ")" : "Hide unused (" + unusedCount + ")") + "</button>");
  }
  if (state.focusNeighborhood) {
    btns.push('<button class="pill-btn on" id="er-exit-focus">Exit focus</button>');
  }
  el.innerHTML = btns.join("");
  document.getElementById("er-wires").onclick = () => {
    const order = ["subtle", "all", "selected"];
    state.erWires = order[(order.indexOf(state.erWires) + 1) % order.length];
    rerender(false);
  };
  const muteBtn = document.getElementById("er-mute-hubs");
  if (muteBtn) muteBtn.onclick = () => { state.muteHubs = !state.muteHubs; rerender(false); };
  const unusedBtn = document.getElementById("er-hide-unused");
  if (unusedBtn) unusedBtn.onclick = () => { state.hideUnusedTables = !state.hideUnusedTables; rerender(false); };
  const exitBtn = document.getElementById("er-exit-focus");
  if (exitBtn) exitBtn.onclick = () => { state.focusNeighborhood = false; rerender(true); };
  const backBtn = document.getElementById("er-back-flow");
  if (backBtn) backBtn.onclick = () => { const fid = state.returnFlowId; state.returnFlowId = null; rerender("back:" + fid); };
}

function buildNodePopoverHtml(node, view, currentViewId, focusNeighborhood, data) {
  const parts = [];
  if (node.drillable && node.ref.startsWith("service:") && currentViewId !== node.ref) {
    parts.push('<button class="btn" id="popover-open-view" data-target="' + esc(node.ref) + '" style="width:100%;font-weight:600;border-color:var(--accent-service);color:var(--accent-service)">Open service internals →</button>');
  } else if (node.drillable && node.ref.startsWith("datastore:") && currentViewId !== node.ref) {
    parts.push('<button class="btn" id="popover-open-view" data-target="' + esc(node.ref) + '" style="width:100%;font-weight:600;border-color:var(--accent-datastore);color:var(--accent-datastore)">Open database schema →</button>');
  }
  if (node.kind === "domain") {
    parts.push('<button class="btn" id="popover-open-domain-flows" data-domain="' + esc(node.label) + '" style="width:100%;font-weight:600;border-color:var(--accent-service);color:var(--accent-service)">View domain processes →</button>');
  }
  if (node.kind === "table" && currentViewId.startsWith("datastore:")) {
    parts.push('<button class="btn" id="popover-focus-nb" style="width:100%;font-weight:600">' + (focusNeighborhood ? "Show all tables" : "Focus neighborhood") + "</button>");
  }
  if (node.about) parts.push('<div><div class="sec-label">About</div><p class="about-text">' + esc(node.about) + "</p></div>");
  if (node.paths && node.paths.length > 0) parts.push('<div><div class="sec-label">Paths</div><div class="mono-list">' + node.paths.map((p) => "<div>" + esc(p) + "</div>").join("") + "</div></div>");
  if (node.detect && node.detect.length > 0) parts.push('<div><div class="sec-label">Detect</div><div class="mono-list">' + node.detect.map((d) => "<div>" + esc(d) + "</div>").join("") + "</div></div>");
  if (node.fields && data && data.enums) {
    const usedEnums = [...new Set(node.fields.map((f) => f.type.replace(/[?[]]/g, "")).filter((t) => data.enums[t]))];
    if (usedEnums.length > 0) {
      parts.push('<div><div class="sec-label">Enums</div>' + usedEnums.map((e) => '<div class="enum-box"><strong>' + esc(e) + ":</strong> " + esc(data.enums[e].join(" | ")) + "</div>").join("") + "</div>");
    }
  }
  if (node.impact) {
    const imp = node.impact;
    const rows = [
      ["Writes", imp.writes],
      ["Reads", imp.reads],
      ["Deletes", imp.deletes],
    ].filter(([, list]) => list && list.length > 0);
    if (rows.length > 0) {
      parts.push('<div><div class="sec-label">Used by Processes</div>' + rows.map(([lbl, list]) => {
        const head = list.slice(0, 6).map((val) => '<button class="link-row" data-jump-flow="' + esc(val) + '"><span>' + esc(val) + '</span><span class="tag">flow →</span></button>').join("");
        const rest = list.length > 6 ? '<details style="margin-top:4px"><summary class="node-sub" style="cursor:pointer">Show all (' + list.length + ')</summary><div style="display:flex;flex-direction:column;gap:4px;margin-top:4px">' + list.slice(6).map((val) => '<button class="link-row" data-jump-flow="' + esc(val) + '"><span>' + esc(val) + '</span><span class="tag">flow →</span></button>').join("") + "</div></details>" : "";
        return '<div style="margin-bottom:6px"><div class="node-sub" style="margin-bottom:3px">' + esc(lbl) + " (" + list.length + ")</div>" + head + rest + "</div>";
      }).join("") + "</div>");
    }
  }
  if (node.endpoints && node.endpoints.length > 0) {
    parts.push('<button class="btn" id="popover-open-eps" style="width:100%;font-weight:600">Browse ' + node.endpoints.length + " endpoints →</button>");
  }
  if (node.collections && node.collections.length > 0) {
    const cnt = (node.counts && node.counts.collections) || node.collections.length;
    parts.push('<div class="node-sub">' + cnt + " tables / collections in datastore</div>");
  }
  if (node.evidence && node.evidence.length > 0) parts.push('<div><div class="sec-label">Evidence</div><div class="mono-list">' + node.evidence.slice(0, 8).map((e) => "<div>" + esc(e.file + ":" + e.line) + "</div>").join("") + "</div></div>");
  const conns = view.edges.filter((e) => e.from === node.ref || e.to === node.ref);
  if (conns.length > 0) {
    parts.push('<div><div class="sec-label">Related (' + conns.length + ')</div><div style="display:flex;flex-direction:column;gap:4px">' + conns.slice(0, 12).map((e) => {
      const other = e.from === node.ref ? e.to : e.from;
      const dir = e.from === node.ref ? "→" : "←";
      const label = e.relations ? e.relations[0] : (e.tables ? e.tables.length + " tables" : (e.calls ? e.calls.length + " calls" : (e.via || "")));
      return '<button class="link-row" data-jump="' + esc(other) + '"><span>' + dir + " " + esc(other.split("/").pop()) + '</span><span class="tag">' + esc(label) + "</span></button>";
    }).join("") + "</div></div>");
  }
  return parts.join("");
}

function buildEdgePopoverHtml(edge, currentViewId) {
  const parts = [];
  const meaning = currentViewId.startsWith("datastore:")
    ? "Foreign key reference (source FK → target PK)"
    : "Dependency / call direction (caller → target)";
  parts.push('<div class="node-sub">' + esc(meaning) + "</div>");
  if (edge.about) parts.push('<div><div class="sec-label">About</div><p class="about-text">' + esc(edge.about) + "</p></div>");
  if (edge.relations && edge.relations.length > 0) {
    parts.push('<div><div class="sec-label">Foreign Key</div><div class="mono-list">' + edge.relations.map((r) => '<div class="item-row">' + esc(r) + "</div>").join("") + "</div></div>");
  }
  if (edge.calls && edge.calls.length > 0) {
    parts.push('<div><div class="sec-label">API Calls (' + edge.calls.length + ')</div><div class="mono-list">' + edge.calls.map((c) => '<div class="item-row">' + esc(c) + "</div>").join("") + "</div></div>");
  }
  if (edge.routes && edge.routes.length > 0) {
    parts.push('<div><div class="sec-label">Target Routes (' + edge.routes.length + ")</div>" + edge.routes.slice(0, 25).map((r) => {
      const { badge, rest } = methodBadge(r);
      return '<div class="ep-line" style="margin-bottom:4px">' + badge + "<span>" + esc(rest) + "</span></div>";
    }).join("") + "</div>");
  }
  if (edge.tables && edge.tables.length > 0) {
    parts.push('<div><div class="sec-label">Tables Accessed (' + edge.tables.length + ')</div><div class="mono-list">' + edge.tables.map((t) => '<div class="item-row">' + esc(t) + "</div>").join("") + "</div></div>");
  }
  if (edge.evidence && edge.evidence.length > 0) {
    parts.push('<div><div class="sec-label">Evidence</div><div class="mono-list">' + edge.evidence.slice(0, 8).map((e) => "<div>" + esc(e.file + ":" + e.line) + "</div>").join("") + "</div></div>");
  }
  return parts.join("") || '<div class="node-sub">No additional details.</div>';
}

function openEndpointsModal(title, endpoints) {
  const modal = document.getElementById("ep-modal");
  const titleEl = document.getElementById("ep-modal-title");
  const subEl = document.getElementById("ep-modal-sub");
  const bodyEl = document.getElementById("ep-modal-body");
  if (!modal || !bodyEl) return;

  titleEl.textContent = title + " — Endpoints";
  subEl.textContent = endpoints.length + " endpoints";

  const groups = new Map();
  for (const ep of endpoints) {
    const { rest } = methodBadge(ep.value);
    const segs = rest.startsWith("/") ? rest.split("/").filter(Boolean) : [];
    const prefix = segs.length === 0 ? "Other" : segs[0] === "api" && segs[1] ? "/api/" + segs[1] : segs[0] === "api" ? "/api" : "Pages";
    if (!groups.has(prefix)) groups.set(prefix, []);
    groups.get(prefix).push(ep);
  }
  const sorted = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]));

  bodyEl.innerHTML = '<div class="ep-toolbar"><input class="ep-filter" id="ep-modal-filter" type="search" placeholder="Filter by path or method..." />' +
    ["ALL", "GET", "POST", "PUT", "PATCH", "DELETE", "ACTION"].map((m, i) => '<button class="pill-btn' + (i === 0 ? " on" : "") + '" data-ep-m="' + m + '">' + m + "</button>").join("") +
    '</div><div id="ep-modal-list" style="display:flex;flex-direction:column;gap:8px">' +
    sorted.map(([prefix, list], idx) => {
      return '<details class="ep-group"' + (sorted.length <= 4 || idx === 0 ? " open" : "") + '><summary><span>' + esc(prefix) + '</span><span class="tag">' + list.length + '</span></summary><div class="ep-items">' +
        list.map((ep) => {
          const { badge, method, rest } = methodBadge(ep.value);
          return '<div class="ep-line" data-ep="' + esc(ep.value.toLowerCase()) + '" data-m="' + esc(method) + '">' + badge + "<span>" + esc(rest) + "</span>" + (ep.state ? '<span class="tag ' + esc(ep.state) + '">' + esc(ep.state) + "</span>" : "") + "</div>";
        }).join("") + "</div></details>";
    }).join("") + "</div>";

  modal.classList.remove("hidden");
  let activeMethod = "ALL";
  const applyFilter = () => {
    const q = (document.getElementById("ep-modal-filter").value || "").trim().toLowerCase();
    for (const row of bodyEl.querySelectorAll("[data-ep]")) {
      const mOk = activeMethod === "ALL" || row.getAttribute("data-m") === activeMethod;
      const qOk = !q || row.getAttribute("data-ep").includes(q);
      row.style.display = mOk && qOk ? "flex" : "none";
    }
    if (q || activeMethod !== "ALL") {
      for (const grp of bodyEl.querySelectorAll(".ep-group")) grp.open = true;
    }
  };
  document.getElementById("ep-modal-filter").addEventListener("input", applyFilter);
  for (const mb of bodyEl.querySelectorAll("[data-ep-m]")) {
    mb.onclick = () => {
      activeMethod = mb.getAttribute("data-ep-m");
      for (const x of bodyEl.querySelectorAll("[data-ep-m]")) x.classList.toggle("on", x === mb);
      applyFilter();
    };
  }
}
`;
