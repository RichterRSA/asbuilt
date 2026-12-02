export const MAP_SCRIPT = `
(() => {
  const data = JSON.parse(document.getElementById("asbuilt-data").textContent || "{}");
  const svg = document.getElementById("map-svg");
  const searchEl = document.getElementById("search");
  const statePillsEl = document.getElementById("state-pills");
  const problemsBtn = document.getElementById("btn-problems");
  const popoverEl = document.getElementById("popover");
  const popoverTitleEl = document.getElementById("popover-title");
  const popoverRefEl = document.getElementById("popover-ref");
  const popoverBodyEl = document.getElementById("popover-body");
  const epModalEl = document.getElementById("ep-modal");
  const canvasWrapEl = document.querySelector(".canvas-wrap");
  const flowsPanelEl = document.getElementById("flows-panel");
  const zoomLabelEl = document.getElementById("zoom-label");
  const legendEl = document.getElementById("hud-legend");

  const STATE_COLORS = {
    both: "var(--state-both)",
    planned: "var(--state-planned)",
    drift: "var(--state-drift)",
    unchecked: "var(--state-unchecked)",
    outside: "var(--state-outside)",
  };

  const state = {
    viewId: "system",
    selectedRef: null,
    selectedEdgeId: null,
    hoveredRef: null,
    query: "",
    hiddenStates: new Set(),
    overrides: {},
    transform: { x: 0, y: 0, k: 1 },
    drag: null,
    pan: null,
    suppressNextClick: false,
    erWires: "subtle",
    muteHubs: false,
    hideUnusedTables: false,
    focusNeighborhood: false,
    flowId: null,
    flowQuery: "",
    flowLens: "screens",
    returnFlowId: null,
  };

  if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
    document.documentElement.dataset.theme = "dark";
  }

  function currentView() {
    if (state.viewId === "domains") return data.views.domains || data.views.system;
    if (state.viewId.startsWith("service:")) return (data.views.services && data.views.services[state.viewId.slice(8)]) || data.views.system;
    if (state.viewId.startsWith("datastore:")) return (data.views.datastores && data.views.datastores[state.viewId.slice(10)]) || data.views.system;
    return data.views.system;
  }

  function isErView(view) {
    return state.viewId.startsWith("datastore:") && view.nodes.some((n) => n.kind === "table");
  }

  function nodePos(node) {
    const ov = (state.overrides[state.viewId] || {})[node.ref];
    return ov ? { x: ov.x, y: ov.y } : { x: node.x, y: node.y };
  }

  function svgEl(tag, attrs, text) {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v !== undefined && v !== null) el.setAttribute(k, String(v));
    }
    if (text !== undefined) el.textContent = String(text);
    return el;
  }

  function truncate(s, max) {
    return s.length > max ? s.slice(0, max - 1) + "…" : s;
  }

  function matchesQuery(node) {
    if (!state.query) return true;
    const q = state.query.toLowerCase();
    if (node.label.toLowerCase().includes(q) || node.ref.toLowerCase().includes(q)) return true;
    if (node.about && node.about.toLowerCase().includes(q)) return true;
    if (node.endpoints && node.endpoints.some((e) => e.value.toLowerCase().includes(q))) return true;
    if (node.collections && node.collections.some((c) => c.name.toLowerCase().includes(q))) return true;
    if (node.fields && node.fields.some((f) => f.name.toLowerCase().includes(q))) return true;
    return false;
  }

  function stateVisible(st) {
    return !st || !state.hiddenStates.has(st);
  }

  function renderToolbar() {
    renderViewTabs(data, state, switchView);
    if (data.hasDiff && statePillsEl.childElementCount === 0) {
      for (const st of ["drift", "planned", "both", "unchecked", "outside"]) {
        const count = (data.counts && data.counts[st]) || 0;
        if (count === 0 && st === "outside") continue;
        const btn = document.createElement("button");
        btn.className = "pill-btn";
        btn.innerHTML = '<span class="dot" style="background:' + STATE_COLORS[st] + '"></span>' + st + " " + count;
        btn.onclick = () => {
          if (state.hiddenStates.has(st)) state.hiddenStates.delete(st);
          else state.hiddenStates.add(st);
          btn.classList.toggle("off", state.hiddenStates.has(st));
          renderGraph();
        };
        statePillsEl.appendChild(btn);
      }
    }
    if (data.problems && data.problems.length > 0) {
      problemsBtn.style.display = "inline-flex";
      problemsBtn.textContent = "Problems (" + data.problems.length + ")";
    }
    if (legendEl) {
      legendEl.textContent = isErView(currentView()) ? "A.fk → B.pk : FK references PK" : "A → B : calls / uses";
    }
    renderErControls(currentView(), state, (action) => {
      if (typeof action === "string" && action.startsWith("back:")) {
        state.flowId = action.slice(5);
        switchView("processes");
        return;
      }
      renderToolbar();
      renderGraph();
      if (action === true) fitToView();
    });
  }

  function edgeLabel(edge) {
    if (edge.fromField !== undefined) return "";
    if (edge.calls && edge.calls.length > 0) {
      return edge.calls.length === 1 && edge.calls[0].length <= 24 ? edge.calls[0] : (edge.via || "http") + " · " + edge.calls.length + " calls";
    }
    if (edge.routes && edge.routes.length > 0) return (edge.via || "http") + " · " + edge.routes.length + " routes";
    if (edge.tables && edge.tables.length > 0) return (edge.via || "driver") + " · " + edge.tables.length + " tables";
    return edge.via || "";
  }

  function fieldRowOffsetY(node, fieldName) {
    if (!fieldName || !node.fields) return node.height / 2;
    const idx = node.fields.findIndex((f) => f.name === fieldName);
    return idx < 0 ? node.height / 2 : 46 + idx * 20;
  }

  function edgePathD(fromNode, toNode, edge) {
    const fp = nodePos(fromNode);
    const tp = nodePos(toNode);
    const y1 = fp.y + fieldRowOffsetY(fromNode, edge.fromField);
    const y2 = tp.y + fieldRowOffsetY(toNode, edge.toField);
    const fLeft = fp.x, fRight = fp.x + fromNode.width;
    const tLeft = tp.x, tRight = tp.x + toNode.width;

    if (tLeft >= fRight - 10) {
      const dx = Math.max(44, (tLeft - fRight) * 0.45);
      return { d: "M " + fRight + " " + y1 + " C " + (fRight + dx) + " " + y1 + ", " + (tLeft - dx) + " " + y2 + ", " + tLeft + " " + y2, x1: fRight, y1, x2: tLeft, y2, mx: (fRight + tLeft) / 2, my: (y1 + y2) / 2 };
    }
    if (edge.fromField !== undefined && fLeft >= tRight - 10) {
      const dx = Math.max(44, (fLeft - tRight) * 0.45);
      return { d: "M " + fLeft + " " + y1 + " C " + (fLeft - dx) + " " + y1 + ", " + (tRight + dx) + " " + y2 + ", " + tRight + " " + y2, x1: fLeft, y1, x2: tRight, y2, mx: (fLeft + tRight) / 2, my: (y1 + y2) / 2 };
    }
    if (edge.fromField !== undefined) {
      const bow = Math.max(fRight, tRight) + 56;
      return { d: "M " + fRight + " " + y1 + " C " + bow + " " + y1 + ", " + bow + " " + y2 + ", " + tRight + " " + y2, x1: fRight, y1, x2: tRight, y2, mx: bow, my: (y1 + y2) / 2 };
    }
    const lift = Math.min(fp.y, tp.y) - 56;
    const sx = fp.x + fromNode.width / 2;
    const tx = tp.x + toNode.width / 2;
    return { d: "M " + sx + " " + fp.y + " C " + sx + " " + lift + ", " + tx + " " + lift + ", " + tx + " " + tp.y, x1: sx, y1: fp.y, x2: tx, y2: tp.y, mx: (sx + tx) / 2, my: lift + 14 };
  }

  function markerFor(st, active) {
    if (active) return "url(#arrow-active)";
    if (st === "drift") return "url(#arrow-drift)";
    if (st === "planned") return "url(#arrow-planned)";
    return "url(#arrow)";
  }

  function applyTransform() {
    const vp = svg.querySelector("#viewport");
    if (vp) vp.setAttribute("transform", "translate(" + state.transform.x + "," + state.transform.y + ") scale(" + state.transform.k + ")");
    zoomLabelEl.textContent = Math.round(state.transform.k * 100) + "%";
  }

  function renderTableNode(g, node) {
    g.appendChild(svgEl("rect", { class: "table-header", x: 1, y: 1, width: node.width - 2, height: 34, rx: 9 }));
    g.appendChild(svgEl("rect", { class: "node-accent", x: 1, y: 6, width: 5, height: 24 }));
    g.appendChild(svgEl("text", { class: "node-title", x: 14, y: 23 }, truncate(node.label, 22)));
    g.appendChild(svgEl("text", { class: "node-sub", x: node.width - 12, y: 22, "text-anchor": "end" }, node.fields.length + " col"));
    g.appendChild(svgEl("line", { class: "table-sep", x1: 0, y1: 35, x2: node.width, y2: 35 }));
    node.fields.forEach((f, idx) => {
      const topY = 36 + idx * 20;
      const textY = topY + 14;
      g.appendChild(svgEl("rect", { class: "table-row-bg", "data-row": node.ref + "::" + f.name, x: 2, y: topY, width: node.width - 4, height: 20, rx: 3 }));
      if (f.pk) g.appendChild(svgEl("text", { class: "table-key-pk", x: 10, y: textY }, "PK"));
      else if (f.fk) g.appendChild(svgEl("text", { class: "table-key-fk", x: 10, y: textY }, "FK"));
      g.appendChild(svgEl("text", { class: "table-col-name", x: 30, y: textY }, truncate(f.name, 16)));
      g.appendChild(svgEl("text", { class: "table-col-type", x: node.width - 10, y: textY }, truncate(f.type, 12)));
    });
  }

  function computeFocus(view) {
    const focusRef = state.hoveredRef || state.selectedRef;
    const neighborSet = new Set();
    const activeEdgeIds = new Set();
    const activeRows = new Set();
    if (focusRef) {
      neighborSet.add(focusRef);
      for (const e of view.edges) {
        if (e.from === focusRef || e.to === focusRef) {
          neighborSet.add(e.from); neighborSet.add(e.to); activeEdgeIds.add(e.id);
          if (e.fromField) activeRows.add(e.from + "::" + e.fromField);
          if (e.toField) activeRows.add(e.to + "::" + e.toField);
        }
      }
    }
    if (state.selectedEdgeId) {
      const sel = view.edges.find((e) => e.id === state.selectedEdgeId);
      if (sel) {
        activeEdgeIds.add(sel.id); neighborSet.add(sel.from); neighborSet.add(sel.to);
        if (sel.fromField) activeRows.add(sel.from + "::" + sel.fromField);
        if (sel.toField) activeRows.add(sel.to + "::" + sel.toField);
      }
    }
    return { focusRef, neighborSet, activeEdgeIds, activeRows };
  }

  function renderGraph() {
    const view = currentView();
    const nodeMap = new Map(view.nodes.map((n) => [n.ref, n]));
    const { focusRef, neighborSet, activeEdgeIds, activeRows } = computeFocus(view);
    const er = isErView(view);
    const isolate = state.focusNeighborhood && state.selectedRef && neighborSet.size > 0;
    const hiddenTables = new Set();
    if (er && state.hideUnusedTables) {
      for (const n of view.nodes) {
        if (n.kind === "table" && !n.impact && n.ref !== state.selectedRef) hiddenTables.add(n.ref);
      }
    }

    svg.innerHTML = "";
    const defs = svgEl("defs");
    for (const [id, color] of [["arrow", "var(--edge)"], ["arrow-active", "var(--edge-active)"], ["arrow-drift", "var(--state-drift)"], ["arrow-planned", "var(--state-planned)"]]) {
      const m = svgEl("marker", { id, viewBox: "0 0 10 10", refX: 8, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" });
      m.appendChild(svgEl("path", { d: "M 0 1.5 L 8.5 5 L 0 8.5 z", fill: color }));
      defs.appendChild(m);
    }
    svg.appendChild(defs);

    const vp = svgEl("g", { id: "viewport" });
    svg.appendChild(vp);
    const edgesG = svgEl("g", { id: "edges-layer" });
    const nodesG = svgEl("g", { id: "nodes-layer" });
    vp.appendChild(edgesG);
    vp.appendChild(nodesG);

    for (const edge of view.edges) {
      const fromNode = nodeMap.get(edge.from);
      const toNode = nodeMap.get(edge.to);
      if (!fromNode || !toNode) continue;
      if (isolate && !activeEdgeIds.has(edge.id)) continue;
      if (hiddenTables.has(edge.from) || hiddenTables.has(edge.to)) continue;
      const isActive = activeEdgeIds.has(edge.id);
      const visible = stateVisible(edge.state) && stateVisible(fromNode.state) && stateVisible(toNode.state);
      const dimmed = !visible || (focusRef && !isActive) || (state.selectedEdgeId && !isActive);

      const cls = ["edge"];
      if (edge.state) cls.push("state-" + edge.state);
      if (isActive) cls.push("active");
      if (dimmed) cls.push("dimmed");
      if (er) {
        if ((state.muteHubs && edge.hub && !isActive) || (state.erWires === "selected" && !isActive)) cls.push("er-hidden");
        else if (state.erWires === "subtle") cls.push("er-subtle");
      }

      const g = svgEl("g", { class: cls.join(" "), "data-edge": edge.id, "data-hub": edge.hub ? "1" : "" });
      const geom = edgePathD(fromNode, toNode, edge);
      g.appendChild(svgEl("path", { class: "edge-hit", d: geom.d }));
      g.appendChild(svgEl("path", { class: "edge-path", d: geom.d, "marker-end": markerFor(edge.state, isActive) }));
      if (edge.fromField !== undefined) {
        g.appendChild(svgEl("circle", { class: "port-dot", cx: geom.x1, cy: geom.y1, r: 3 }));
        g.appendChild(svgEl("circle", { class: "port-dot", cx: geom.x2, cy: geom.y2, r: 3 }));
      }
      const lbl = edgeLabel(edge);
      if (lbl) {
        const w = Math.max(34, lbl.length * 6.4 + 16);
        g.appendChild(svgEl("rect", { class: "edge-pill-bg", x: geom.mx - w / 2, y: geom.my - 9, width: w, height: 18 }));
        g.appendChild(svgEl("text", { class: "edge-pill-text", x: geom.mx, y: geom.my }, lbl));
      }
      g.addEventListener("click", (ev) => {
        ev.stopPropagation();
        state.selectedRef = null; state.selectedEdgeId = edge.id;
        renderGraph(); renderEdgePopover(edge);
      });
      edgesG.appendChild(g);
    }

    for (const node of view.nodes) {
      if (isolate && !neighborSet.has(node.ref)) continue;
      if (hiddenTables.has(node.ref)) continue;
      const pos = nodePos(node);
      const visible = stateVisible(node.state) && matchesQuery(node);
      const cls = ["node", "kind-" + node.kind];
      if (node.boundary) cls.push("boundary");
      if (node.kind === "table" && !node.impact) cls.push("table-unused");
      if (node.state) cls.push("state-" + node.state);
      if (state.selectedRef === node.ref) cls.push("active");
      if (!visible || (neighborSet.size > 0 && !neighborSet.has(node.ref))) cls.push("dimmed");

      const g = svgEl("g", { class: cls.join(" "), "data-ref": node.ref, transform: "translate(" + pos.x + "," + pos.y + ")" });
      g.appendChild(svgEl("rect", { class: "node-card", width: node.width, height: node.height }));

      if (node.kind === "table" && node.fields && node.fields.length > 0) {
        renderTableNode(g, node);
      } else {
        g.appendChild(svgEl("rect", { class: "node-accent", x: 1, y: 8, width: 5, height: node.height - 16 }));
        if (node.state) g.appendChild(svgEl("circle", { cx: node.width - 14, cy: 16, r: 4.5, fill: STATE_COLORS[node.state] || "var(--text-muted)" }));
        g.appendChild(svgEl("text", { class: "node-title", x: 16, y: 26 }, truncate(node.label, 24)));
        if (node.sublabel) g.appendChild(svgEl("text", { class: "node-sub", x: 16, y: 43 }, truncate(node.sublabel, 28)));
        const badges = [];
        if (node.counts && node.counts.components) badges.push(node.counts.components + " comp");
        if (node.counts && node.counts.endpoints) badges.push(node.counts.endpoints + " ep");
        if (node.counts && node.counts.collections) badges.push(node.counts.collections + " tbl");
        if (node.counts && node.counts.drift) badges.push(node.counts.drift + " drift");
        let bx = 16;
        for (const b of badges.slice(0, 3)) {
          const bw = b.length * 6.2 + 12;
          g.appendChild(svgEl("rect", { class: "node-badge-bg", x: bx, y: node.height - 26, width: bw, height: 18 }));
          g.appendChild(svgEl("text", { class: "node-badge-text", x: bx + 6, y: node.height - 13.5 }, b));
          bx += bw + 6;
        }
        if (node.drillable) g.appendChild(svgEl("text", { class: "node-drill", x: node.width - 12, y: node.height - 13.5, "text-anchor": "end" }, "Open →"));
      }

      g.addEventListener("pointerenter", () => { if (!state.drag) { state.hoveredRef = node.ref; updateHighlightOnly(); } });
      g.addEventListener("pointerleave", () => { if (!state.drag) { state.hoveredRef = null; updateHighlightOnly(); } });
      g.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0) return;
        ev.stopPropagation();
        const p = nodePos(node);
        state.drag = { ref: node.ref, startX: ev.clientX, startY: ev.clientY, origX: p.x, origY: p.y, moved: false };
      });
      g.addEventListener("click", (ev) => ev.stopPropagation());
      g.addEventListener("dblclick", (ev) => {
        ev.stopPropagation();
        if (node.drillable && (node.ref.startsWith("service:") || node.ref.startsWith("datastore:"))) switchView(node.ref);
      });
      nodesG.appendChild(g);
    }
    for (const r of svg.querySelectorAll(".table-row-bg")) {
      r.classList.toggle("row-active", activeRows.has(r.getAttribute("data-row")));
    }
    applyTransform();
  }

  function updateHighlightOnly() {
    const view = currentView();
    const { focusRef, neighborSet, activeEdgeIds, activeRows } = computeFocus(view);
    const er = isErView(view);
    const nodeMap = new Map(view.nodes.map((n) => [n.ref, n]));
    for (const el of svg.querySelectorAll(".node")) {
      const ref = el.getAttribute("data-ref");
      const node = nodeMap.get(ref);
      const visible = node ? stateVisible(node.state) && matchesQuery(node) : true;
      el.classList.toggle("dimmed", !visible || (neighborSet.size > 0 && !neighborSet.has(ref)));
    }
    for (const el of svg.querySelectorAll(".edge")) {
      const active = activeEdgeIds.has(el.getAttribute("data-edge"));
      const isHub = el.getAttribute("data-hub") === "1";
      el.classList.toggle("active", active);
      el.classList.toggle("dimmed", Boolean((focusRef && !active) || (state.selectedEdgeId && !active)));
      if (er) el.classList.toggle("er-hidden", (state.muteHubs && isHub && !active) || (state.erWires === "selected" && !active));
    }
    for (const r of svg.querySelectorAll(".table-row-bg")) {
      r.classList.toggle("row-active", activeRows.has(r.getAttribute("data-row")));
    }
  }

  function switchView(nextViewId) {
    state.viewId = nextViewId; state.selectedRef = null; state.selectedEdgeId = null; state.hoveredRef = null; state.focusNeighborhood = false;
    popoverEl.classList.add("hidden");
    const isFlows = nextViewId === "processes";
    if (canvasWrapEl) canvasWrapEl.classList.toggle("hidden", isFlows);
    if (flowsPanelEl) flowsPanelEl.classList.toggle("hidden", !isFlows);
    for (const id of ["search", "btn-fit", "btn-reset", "btn-export"]) {
      const el = document.getElementById(id);
      if (el) el.classList.toggle("hidden", isFlows);
    }
    renderToolbar();
    if (isFlows) {
      renderFlowsPanel(
        data,
        state,
        (tableName) => {
          const dbIds = Object.keys(data.views.datastores || {});
          if (dbIds.length === 0) return;
          const dbId = dbIds[0];
          state.returnFlowId = state.flowId;
          switchView("datastore:" + dbId);
          selectAndCenter("collection:" + dbId + "/" + tableName);
        },
        (targetValue) => {
          const hit = (data.flows || []).find((f) => f.value === targetValue);
          if (!hit) return;
          state.flowId = hit.id;
          state.flowQuery = "";
          state.flowLens = "background";
          switchView("processes");
        },
      );
    } else {
      renderGraph(); fitToView();
    }
  }

  function selectAndCenter(ref) {
    const node = currentView().nodes.find((n) => n.ref === ref);
    if (!node) return;
    state.selectedRef = node.ref; state.selectedEdgeId = null;
    const p = nodePos(node);
    const rect = svg.getBoundingClientRect();
    state.transform.x = rect.width / 2 - (p.x + node.width / 2) * state.transform.k;
    state.transform.y = rect.height / 2 - (p.y + node.height / 2) * state.transform.k;
    renderToolbar(); renderGraph(); renderNodePopover(node);
  }

  function fitToView() {
    const view = currentView();
    if (view.nodes.length === 0) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of view.nodes) {
      const p = nodePos(n);
      minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x + n.width); maxY = Math.max(maxY, p.y + n.height);
    }
    const rect = svg.getBoundingClientRect();
    const pad = 48;
    const gw = Math.max(1, maxX - minX);
    const gh = Math.max(1, maxY - minY);
    const k = Math.min(1.25, Math.max(0.18, Math.min((rect.width - pad * 2) / gw, (rect.height - pad * 2) / gh)));
    state.transform = { k, x: (rect.width - gw * k) / 2 - minX * k, y: (rect.height - gh * k) / 2 - minY * k };
    applyTransform();
  }

  function renderNodePopover(node) {
    popoverEl.classList.remove("hidden");
    popoverTitleEl.textContent = node.label;
    popoverRefEl.textContent = node.ref + (node.state ? " · " + node.state : "");
    popoverBodyEl.innerHTML = buildNodePopoverHtml(node, currentView(), state.viewId, state.focusNeighborhood, data);
    const openBtn = document.getElementById("popover-open-view");
    if (openBtn) openBtn.onclick = () => switchView(openBtn.getAttribute("data-target"));
    const domFlowBtn = document.getElementById("popover-open-domain-flows");
    if (domFlowBtn) domFlowBtn.onclick = () => { state.flowDomain = domFlowBtn.getAttribute("data-domain") || "ALL"; state.flowQuery = ""; state.flowKind = "ALL"; state.flowMethod = "ALL"; state.flowId = null; switchView("processes"); };
    const focusBtn = document.getElementById("popover-focus-nb");
    if (focusBtn) focusBtn.onclick = () => { state.focusNeighborhood = !state.focusNeighborhood; renderToolbar(); renderGraph(); renderNodePopover(node); };
    const epsBtn = document.getElementById("popover-open-eps");
    if (epsBtn && node.endpoints) epsBtn.onclick = () => openEndpointsModal(node.label, node.endpoints);
    for (const btn of popoverBodyEl.querySelectorAll("[data-jump]")) btn.onclick = () => selectAndCenter(btn.getAttribute("data-jump"));
    for (const btn of popoverBodyEl.querySelectorAll("[data-jump-flow]")) {
      btn.onclick = () => {
        const val = btn.getAttribute("data-jump-flow");
        const hit = (data.flows || []).find((f) => f.value === val);
        if (hit) {
          state.flowId = hit.id;
          state.flowQuery = "";
          state.flowLens = flowKindOf(hit) === "PAGE" ? "screens" : "background";
          switchView("processes");
        }
      };
    }
  }

  function renderEdgePopover(edge) {
    popoverEl.classList.remove("hidden");
    popoverTitleEl.textContent = edge.from.split("/").pop() + " → " + edge.to.split("/").pop();
    popoverRefEl.textContent = (edge.via ? "via " + edge.via : "relation") + (edge.state ? " · " + edge.state : "");
    popoverBodyEl.innerHTML = buildEdgePopoverHtml(edge, state.viewId);
  }

  window.addEventListener("pointermove", (ev) => {
    if (state.drag) {
      const dx = (ev.clientX - state.drag.startX) / state.transform.k;
      const dy = (ev.clientY - state.drag.startY) / state.transform.k;
      if (Math.hypot(ev.clientX - state.drag.startX, ev.clientY - state.drag.startY) > 4) state.drag.moved = true;
      if (state.drag.moved) {
        if (!state.overrides[state.viewId]) state.overrides[state.viewId] = {};
        state.overrides[state.viewId][state.drag.ref] = { x: state.drag.origX + dx, y: state.drag.origY + dy };
        renderGraph();
      }
      return;
    }
    if (state.pan) {
      if (Math.hypot(ev.clientX - state.pan.startX, ev.clientY - state.pan.startY) > 4) state.pan.moved = true;
      state.transform.x = state.pan.origX + (ev.clientX - state.pan.startX);
      state.transform.y = state.pan.origY + (ev.clientY - state.pan.startY);
      applyTransform();
    }
  });
  window.addEventListener("pointerup", () => {
    if (state.drag) {
      const d = state.drag; state.drag = null;
      if (!d.moved) {
        const node = currentView().nodes.find((n) => n.ref === d.ref);
        if (node) { state.selectedRef = node.ref; state.selectedEdgeId = null; renderGraph(); renderNodePopover(node); }
      }
    }
    if (state.pan) { const moved = state.pan.moved; state.pan = null; svg.classList.remove("panning"); if (moved) state.suppressNextClick = true; }
  });
  svg.addEventListener("pointerdown", (ev) => { if (ev.button === 0) { state.pan = { startX: ev.clientX, startY: ev.clientY, origX: state.transform.x, origY: state.transform.y, moved: false }; svg.classList.add("panning"); } });
  svg.addEventListener("click", () => {
    if (state.suppressNextClick) { state.suppressNextClick = false; return; }
    state.selectedRef = null; state.selectedEdgeId = null; popoverEl.classList.add("hidden"); renderGraph();
  });
  svg.addEventListener("wheel", (ev) => {
    ev.preventDefault();
    const rect = svg.getBoundingClientRect();
    const mx = ev.clientX - rect.left, my = ev.clientY - rect.top;
    const nextK = Math.min(3, Math.max(0.15, state.transform.k * (ev.deltaY < 0 ? 1.12 : 0.89)));
    const ratio = nextK / state.transform.k;
    state.transform = { k: nextK, x: mx - (mx - state.transform.x) * ratio, y: my - (my - state.transform.y) * ratio };
    applyTransform();
  }, { passive: false });

  searchEl.addEventListener("input", () => { state.query = searchEl.value.trim(); updateHighlightOnly(); });
  searchEl.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && state.query) {
      const hit = currentView().nodes.find((n) => matchesQuery(n));
      if (hit) selectAndCenter(hit.ref);
    }
  });
  document.getElementById("btn-fit").onclick = fitToView;
  document.getElementById("btn-reset").onclick = () => { delete state.overrides[state.viewId]; renderGraph(); fitToView(); };
  document.getElementById("btn-theme").onclick = () => { document.documentElement.dataset.theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark"; };
  document.getElementById("btn-export").onclick = () => {
    const clone = svg.cloneNode(true);
    const style = document.createElementNS("http://www.w3.org/2000/svg", "style");
    style.textContent = document.querySelector("style").textContent;
    clone.insertBefore(style, clone.firstChild);
    const blob = new Blob([new XMLSerializer().serializeToString(clone)], { type: "image/svg+xml" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = (data.system || "asbuilt") + "-" + state.viewId.replace(/:/g, "-") + ".svg"; a.click(); URL.revokeObjectURL(a.href);
  };
  document.getElementById("zoom-in").onclick = () => { state.transform.k = Math.min(3, state.transform.k * 1.2); applyTransform(); };
  document.getElementById("zoom-out").onclick = () => { state.transform.k = Math.max(0.15, state.transform.k / 1.2); applyTransform(); };
  document.getElementById("popover-close").onclick = () => { popoverEl.classList.add("hidden"); state.selectedRef = null; state.selectedEdgeId = null; renderGraph(); };
  document.getElementById("ep-modal-close").onclick = () => epModalEl.classList.add("hidden");
  epModalEl.addEventListener("click", (ev) => { if (ev.target === epModalEl) epModalEl.classList.add("hidden"); });
  problemsBtn.onclick = () => {
    popoverEl.classList.remove("hidden"); popoverTitleEl.textContent = "Diff Problems"; popoverRefEl.textContent = (data.problems || []).length + " reported";
    popoverBodyEl.innerHTML = (data.problems || []).map((p) => '<div class="item-row"><div>' + esc(p.message) + "</div>" + (p.file ? '<div class="popover-ref">' + esc(p.file + (p.line ? ":" + p.line : "")) + "</div>" : "") + "</div>").join("");
  };
  window.addEventListener("keydown", (ev) => {
    const active = document.activeElement;
    if (active === searchEl || (active && active.id === "flow-search")) { if (ev.key === "Escape") active.blur(); return; }
    if (ev.key === "/") {
      ev.preventDefault();
      if (state.viewId === "processes") { const fs = document.getElementById("flow-search"); if (fs) fs.focus(); }
      else searchEl.focus();
    }
    else if (ev.key === "f" || ev.key === "0") fitToView();
    else if (ev.key === "Escape") {
      if (!epModalEl.classList.contains("hidden")) epModalEl.classList.add("hidden");
      else if (!popoverEl.classList.contains("hidden")) { popoverEl.classList.add("hidden"); state.selectedRef = null; state.selectedEdgeId = null; renderGraph(); }
      else if (state.focusNeighborhood) { state.focusNeighborhood = false; renderToolbar(); renderGraph(); }
      else if (state.viewId !== "system") switchView("system");
    }
  });

  renderToolbar(); renderGraph(); fitToView();
})();
`;
