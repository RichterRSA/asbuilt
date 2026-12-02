export const MAP_FLOWS_SCRIPT = `
function flowKindOf(f) {
  if (f.trigger === "action") return "ACTION";
  if (f.trigger === "route") {
    const p = f.value.includes(" ") ? f.value.slice(f.value.indexOf(" ") + 1) : f.value;
    return p.startsWith("/api") ? "API" : "PAGE";
  }
  return "OTHER";
}

function isBackgroundFlow(f) {
  if (f.trigger === "schedule" || f.trigger === "topic") return true;
  const v = f.value.toLowerCase();
  return v.includes("/api/internal/") || v.includes("webhook") || v.includes("-itn") || v.includes("/ses-events") || v.includes("/drain") || v.includes("/cron");
}

function screenGroupOf(f) {
  const p = f.value.includes(" ") ? f.value.slice(f.value.indexOf(" ") + 1) : f.value;
  if (p.startsWith("/admin") || p.endsWith("/manage") || p === "/analytics") return "Admin & Management";
  if (p.startsWith("/account") || p.startsWith("/dashboard") || p.startsWith("/cart") || p.startsWith("/checkout") || p.startsWith("/payment")) return "Account & Checkout";
  return "Public & Student";
}

function renderFlowsPanel(data, state, onJumpToTable, onJumpToFlow) {
  const panel = document.getElementById("flows-panel");
  if (!panel) return;
  const flows = data.flows || [];
  if (flows.length === 0) {
    panel.innerHTML = '<div style="padding:24px;color:var(--text-muted)">No process flows traced. Run without --design-only to trace flows.</div>';
    return;
  }

  if (!state.flowId || !flows.some((f) => f.id === state.flowId)) state.flowId = flows[0].id;
  const lens = state.flowLens || "screens";

  panel.innerHTML =
    '<div class="flows-list">' +
      '<div class="flows-list-head">' +
        '<input class="ep-filter" id="flow-search" type="search" placeholder="Search screen, entity, function, URL..." value="' + esc(state.flowQuery || "") + '" style="margin-bottom:8px" />' +
        '<div class="lens-tabs">' +
          [["screens", "Screens"], ["entities", "Entities"], ["background", "Webhooks & API"]].map(([id, lbl]) =>
            '<button class="lens-tab' + (lens === id ? " active" : "") + '" data-lens="' + id + '">' + lbl + "</button>"
          ).join("") +
        "</div>" +
      "</div>" +
      '<div class="flows-scroll" id="flows-scroll"></div>' +
    "</div>" +
    '<div class="flows-detail" id="flows-detail"></div>';

  const renderListAndDetail = () => {
    const scrollEl = document.getElementById("flows-scroll");
    const q = (state.flowQuery || "").trim().toLowerCase();
    const curLens = state.flowLens || "screens";

    const flowBtn = (f, extraBadge) => {
      const { badge, rest } = methodBadge(f.value);
      const count = f.steps ? f.steps.length + " steps" : (f.tables.length ? f.tables.length + " tbl" : "");
      return '<button class="flow-item' + (state.flowId === f.id ? " active" : "") + '" data-fid="' + esc(f.id) + '">' +
        '<div class="ep-line">' + badge + "<span>" + esc(rest) + "</span></div>" +
        '<div class="nav-meta">' + esc(extraBadge || count) + "</div>" +
      "</button>";
    };

    const groupHtml = (title, list, open) =>
      '<details class="flow-group"' + (open ? " open" : "") + '><summary><span>' + esc(title) + '</span><span class="nav-meta">' + list.length + '</span></summary><div class="flow-group-items">' +
        list.map((x) => typeof x === "string" ? x : flowBtn(x)).join("") + "</div></details>";

    if (q) {
      const hits = flows.filter((f) =>
        f.value.toLowerCase().includes(q) ||
        f.tables.some((t) => t.table.toLowerCase().includes(q)) ||
        f.externals.some((e) => e.toLowerCase().includes(q)) ||
        (f.steps && f.steps.some((s) => s.label.toLowerCase().includes(q) || (s.detail && s.detail.toLowerCase().includes(q)) || (s.children && s.children.some((c) => c.label.toLowerCase().includes(q)))))
      );
      scrollEl.innerHTML = hits.length > 0
        ? hits.map((f) => flowBtn(f)).join("")
        : '<div class="node-sub" style="padding:12px">No matching processes.</div>';
    } else if (curLens === "screens") {
      const pages = flows.filter((f) => flowKindOf(f) === "PAGE");
      const groups = new Map([["Public & Student", []], ["Account & Checkout", []], ["Admin & Management", []]]);
      for (const p of pages) groups.get(screenGroupOf(p)).push(p);
      scrollEl.innerHTML = [...groups.entries()].filter(([, l]) => l.length > 0).map(([g, l], idx) =>
        groupHtml(g, l, idx === 0 || l.some((f) => f.id === state.flowId))
      ).join("");
    } else if (curLens === "entities") {
      const byTable = new Map();
      for (const f of flows) {
        if (flowKindOf(f) === "PAGE" && f.tables.length === 0) continue;
        for (const t of f.tables) {
          if (!byTable.has(t.table)) byTable.set(t.table, []);
          byTable.get(t.table).push({ f, ops: t.ops });
        }
      }
      const sorted = [...byTable.entries()].sort((a, b) => {
        const aw = a[1].filter((x) => x.ops.includes("write") || x.ops.includes("delete")).length;
        const bw = b[1].filter((x) => x.ops.includes("write") || x.ops.includes("delete")).length;
        return bw - aw || a[0].localeCompare(b[0]);
      });
      scrollEl.innerHTML = sorted.map(([tbl, items]) => {
        const hasActive = items.some((x) => x.f.id === state.flowId);
        const rows = items.sort((a, b) => (b.ops.includes("write") ? 1 : 0) - (a.ops.includes("write") ? 1 : 0) || a.f.value.localeCompare(b.f.value))
          .map((x) => flowBtn(x.f, x.ops.join(",")));
        return groupHtml(tbl, rows, hasActive);
      }).join("");
    } else {
      const bg = flows.filter(isBackgroundFlow);
      const apis = flows.filter((f) => flowKindOf(f) !== "PAGE" && !isBackgroundFlow(f));
      const byPrefix = new Map();
      for (const f of apis) {
        const key = f.domain;
        if (!byPrefix.has(key)) byPrefix.set(key, []);
        byPrefix.get(key).push(f);
      }
      const html = [];
      if (bg.length > 0) html.push(groupHtml("Webhooks, Internal & Jobs", bg, true));
      for (const [k, list] of [...byPrefix.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        html.push(groupHtml(k, list, list.some((f) => f.id === state.flowId)));
      }
      scrollEl.innerHTML = html.join("");
    }

    const activeFlow = flows.find((f) => f.id === state.flowId) || flows[0];
    if (activeFlow) state.flowId = activeFlow.id;
    for (const b of scrollEl.querySelectorAll("[data-fid]")) {
      b.onclick = () => { state.flowId = b.getAttribute("data-fid"); renderListAndDetail(); };
    }
    renderFlowTimeline(activeFlow, onJumpToTable, onJumpToFlow);
  };

  document.getElementById("flow-search").addEventListener("input", (ev) => { state.flowQuery = ev.target.value; renderListAndDetail(); });
  for (const lb of panel.querySelectorAll("[data-lens]")) {
    lb.onclick = () => {
      state.flowLens = lb.getAttribute("data-lens");
      for (const x of panel.querySelectorAll("[data-lens]")) x.classList.toggle("active", x === lb);
      renderListAndDetail();
    };
  }
  renderListAndDetail();
}

function stepBadgeInfo(s) {
  if (s.kind === "guard") return { cls: "step-guard", text: "GUARD" };
  if (s.kind === "validate") return { cls: "step-val", text: "VALIDATE" };
  if (s.kind === "external") return { cls: "step-ext", text: "EXTERNAL" };
  if (s.kind === "ui") return { cls: "step-ui", text: s.target ? "UI → API" : "UI FETCH" };
  if (s.kind === "call") return { cls: "step-call", text: "FN" };
  if (s.op === "delete") return { cls: "step-del", text: "DELETE" };
  if (s.op === "write") return { cls: "step-write", text: "WRITE" };
  return { cls: "step-read", text: "READ" };
}

function renderStepCard(s) {
  const b = stepBadgeInfo(s);
  const clickable = (s.kind === "db" && s.target) ? ' data-flow-table="' + esc(s.target) + '"' : (s.kind === "ui" && s.target ? ' data-flow-jump="' + esc(s.target) + '"' : "");
  const loc = s.file ? s.file.split("/").slice(-2).join("/") + (s.line ? ":" + s.line : "") : "";
  const childrenHtml = s.children && s.children.length > 0
    ? '<div class="step-children">' + s.children.map((c) => renderStepCard(c)).join("") + "</div>"
    : "";
  return '<div class="step-card' + (clickable ? " clickable" : "") + '"' + clickable + ">" +
    '<div class="step-top"><span class="step-kind ' + b.cls + '">' + b.text + '</span>' +
    (s.onError ? '<span class="step-kind step-err">ON ERROR</span>' : "") +
    '<strong class="step-title">' + esc(s.label) + "</strong>" +
    (loc ? '<span class="nav-meta">' + esc(loc) + "</span>" : "") + "</div>" +
    (s.detail ? '<div class="step-detail">' + esc(s.detail) + "</div>" : "") +
    childrenHtml +
  "</div>";
}

function renderFlowTimeline(flow, onJumpToTable, onJumpToFlow) {
  const detail = document.getElementById("flows-detail");
  if (!detail) return;
  if (!flow) { detail.innerHTML = ""; return; }

  const { badge, rest } = methodBadge(flow.value);
  const summaryChips = [
    ...flow.tables.map((t) => '<button class="summary-chip" data-flow-table="' + esc(t.table) + '"><span>' + esc(t.table) + '</span><span class="tag">' + esc(t.ops.join(", ")) + "</span></button>"),
    ...flow.externals.map((e) => '<span class="summary-chip"><span>' + esc(e.replace(/^(external:|service:)/, "")) + '</span><span class="tag">ext</span></span>'),
  ];

  const steps = flow.steps || [];
  const timelineHtml = steps.length > 0
    ? '<div class="timeline">' + steps.map((s, i) =>
        '<div class="step-item"><div class="step-num">' + (i + 1) + "</div>" + renderStepCard(s) + "</div>"
      ).join("") + "</div>"
    : '<div class="node-sub" style="padding:20px">No step-by-step operations traced for this entry point.</div>';

  const authHtml = flow.auth && flow.auth.length > 0
    ? '<span class="auth-pill">Auth: ' + esc(flow.auth.join(", ")) + "</span>"
    : "";

  detail.innerHTML =
    '<div class="flow-header">' +
      '<div><div class="ep-line" style="font-size:15px">' + badge + "<strong>" + esc(rest) + '</strong> <span class="tag">' + esc(flow.domain) + "</span>" + authHtml + "</div>" +
      '<div class="popover-ref">' + esc(flow.file + ":" + flow.line) + "</div></div>" +
      '<div class="node-sub">' + steps.length + " steps · " + flow.tables.length + " tables · " + flow.externals.length + " externals</div>" +
    "</div>" +
    (summaryChips.length > 0 ? '<div class="summary-strip">' + summaryChips.join("") + "</div>" : "") +
    '<div class="timeline-scroll">' + timelineHtml + "</div>";

  for (const el of detail.querySelectorAll("[data-flow-table]")) {
    el.addEventListener("click", (ev) => { ev.stopPropagation(); onJumpToTable(el.getAttribute("data-flow-table")); });
  }
  for (const el of detail.querySelectorAll("[data-flow-jump]")) {
    el.addEventListener("click", (ev) => { ev.stopPropagation(); onJumpToFlow(el.getAttribute("data-flow-jump")); });
  }
}
`;
