import {
  boxHeight,
  boxWidth,
  type FlowChartEdge,
  type FlowChartGroup,
  type FlowChartLayout,
  type FlowChartNode,
  makeStepNode,
  SPINE_X,
  wrapText,
} from "./flowchart-nodes.ts";
import { entryBadge } from "./kinds.ts";
import type { MapFlow, MapFlowStep } from "./types.ts";

export type { FlowChartEdge, FlowChartGroup, FlowChartLayout, FlowChartNode, FlowShape } from "./flowchart-nodes.ts";

const GAP_Y = 30;

export function layoutFlowchart(
  flow: MapFlow,
  expandedIds: ReadonlySet<string>,
  fullTrace: boolean,
  flowValues: ReadonlySet<string>,
): FlowChartLayout {
  const nodes: FlowChartNode[] = [];
  const edges: FlowChartEdge[] = [];
  const groups: FlowChartGroup[] = [];

  const badge = entryBadge(flow.trigger, flow.value, flow.source);
  const startLines = wrapText(badge.rest, 34, 2);
  const startW = boxWidth(startLines, 220, 390);
  const startH = boxHeight(startLines, true);
  const startNode: FlowChartNode = {
    id: "start",
    shape: "stadium",
    cls: "fc-start",
    x: SPINE_X - startW / 2,
    y: 28,
    width: startW,
    height: startH,
    lines: startLines,
    sub: badge.badge,
  };
  nodes.push(startNode);

  let bottomY = startNode.y + startNode.height;
  const rawSteps = flow.steps ?? [];
  const summarySteps = fullTrace ? rawSteps : flattenForSummary(rawSteps, false);
  const steps =
    !fullTrace && summarySteps.length === 0 && rawSteps.length > 0 ? flattenForSummary(rawSteps, true) : summarySteps;
  if (steps.length > 0) {
    const seq = layoutSequence(
      steps,
      "s",
      bottomY + GAP_Y,
      0,
      expandedIds,
      fullTrace,
      flowValues,
      nodes,
      edges,
      groups,
    );
    edges.push({ id: `e-start-${seq.firstId}`, x1: SPINE_X, y1: bottomY, x2: SPINE_X, y2: seq.topY });
    bottomY = seq.bottomY;
  }

  const endY = bottomY + GAP_Y;
  nodes.push({
    id: "end",
    shape: "circle",
    cls: "fc-end",
    x: SPINE_X - 20,
    y: endY,
    width: 40,
    height: 40,
    lines: ["End"],
  });
  edges.push({ id: "e-end", x1: SPINE_X, y1: bottomY, x2: SPINE_X, y2: endY });

  let minX = Infinity;
  for (const n of nodes) minX = Math.min(minX, n.x);
  for (const g of groups) minX = Math.min(minX, g.x);
  const shiftX = minX < 32 ? 32 - minX : 0;
  if (shiftX > 0) {
    for (const n of nodes) n.x += shiftX;
    for (const g of groups) g.x += shiftX;
    for (const e of edges) {
      e.x1 += shiftX;
      e.x2 += shiftX;
    }
  }

  let maxRight = SPINE_X + shiftX + 260;
  for (const n of nodes) maxRight = Math.max(maxRight, n.x + n.width + 48);
  for (const g of groups) maxRight = Math.max(maxRight, g.x + g.width + 48);

  return { nodes, edges, groups, width: maxRight, height: endY + 72 };
}

function layoutSequence(
  steps: readonly MapFlowStep[],
  prefix: string,
  startY: number,
  depth: number,
  expandedIds: ReadonlySet<string>,
  fullTrace: boolean,
  flowValues: ReadonlySet<string>,
  nodes: FlowChartNode[],
  edges: FlowChartEdge[],
  groups: FlowChartGroup[],
): { topY: number; bottomY: number; firstId: string; lastId: string; maxHalfW: number } {
  let y = startY;
  let prevBottomY: number | undefined;
  let prevId = "";
  let prevContEdge: { label: string; kind: "yes" | "no" | "normal" } | undefined;
  let firstId = "";
  let topY = startY;
  let maxHalfW = 140;

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (step === undefined) continue;

    if (step.onError === true && prevBottomY !== undefined) {
      const errSteps: MapFlowStep[] = [step];
      while (i + 1 < steps.length && steps[i + 1]?.onError === true) {
        const nextErr = steps[i + 1];
        if (nextErr !== undefined) errSteps.push(nextErr);
        i++;
      }
      const errLabel = errSteps.length === 1 ? (errSteps[0]?.label ?? "error") : `${errSteps.length} error steps`;
      const errLines = wrapText(errLabel, 26, 2);
      const errW = boxWidth(errLines, 160, 260);
      const errH = boxHeight(errLines, false);
      const prevNode = nodes[nodes.length - 1];
      const anchorY = prevNode !== undefined ? prevNode.y + prevNode.height / 2 : prevBottomY;
      const anchorRight = prevNode !== undefined ? prevNode.x + prevNode.width : SPINE_X + 120;
      const errX = anchorRight + 54;
      const errId = `${prefix}-err-${i}`;
      nodes.push({
        id: errId,
        shape: "stop",
        cls: "fc-stop",
        x: errX,
        y: anchorY - errH / 2,
        width: errW,
        height: errH,
        lines: errLines,
        step,
      });
      edges.push({
        id: `e-${errId}`,
        x1: anchorRight,
        y1: anchorY,
        x2: errX,
        y2: anchorY,
        branch: true,
        edgeKind: "no",
        label: "on error",
      });
      maxHalfW = Math.max(maxHalfW, errX + errW - SPINE_X + 12);
      continue;
    }

    const id = `${prefix}-${i}`;
    const children = step.children ?? [];
    const hasChildren = children.length > 0;
    const isExpanded = hasChildren && (fullTrace || expandedIds.has(id) || step.folded !== true);

    if (isExpanded) {
      const hdrH = 28;
      const padB = 16;
      const childTop = y + hdrH + 12;
      // Reserve slot before recursing so outer groups paint behind inner groups.
      const groupIdx = groups.length;
      groups.push({ id: `grp-${id}`, x: 0, y, width: 0, height: 0, label: step.label, depth });
      const inner = layoutSequence(
        children,
        id,
        childTop,
        depth + 1,
        expandedIds,
        fullTrace,
        flowValues,
        nodes,
        edges,
        groups,
      );
      const labelHalfW = Math.ceil((step.label.length * 6.8 + 56) / 2);
      const halfW = Math.max(inner.maxHalfW + 22, labelHalfW);
      maxHalfW = Math.max(maxHalfW, halfW);
      const groupH = inner.bottomY - y + padB;
      groups[groupIdx] = {
        id: `grp-${id}`,
        x: SPINE_X - halfW,
        y,
        width: halfW * 2,
        height: groupH,
        label: step.label,
        depth,
        ...(step.folded === true ? { collapsibleId: id } : {}),
      };

      if (prevBottomY !== undefined) {
        edges.push({
          id: `e-${prevId}-${inner.firstId}`,
          x1: SPINE_X,
          y1: prevBottomY,
          x2: SPINE_X,
          y2: inner.topY,
          ...(prevContEdge !== undefined ? { label: prevContEdge.label, edgeKind: prevContEdge.kind } : {}),
        });
      } else {
        topY = inner.topY;
      }
      if (i === 0) firstId = inner.firstId;
      prevBottomY = y + groupH;
      prevId = inner.lastId;
      prevContEdge = undefined;
      y = prevBottomY + GAP_Y;
      continue;
    }

    const { node, decision } = makeStepNode(id, step, y, flowValues);
    nodes.push(node);
    maxHalfW = Math.max(maxHalfW, node.width / 2 + 12);

    if (decision !== undefined) {
      const stopId = `${id}-stop`;
      const stopW = Math.max(68, decision.stopText.length * 7.2 + 24);
      const stopX = node.x + node.width + 48;
      const stopY = node.y + node.height / 2 - 15;
      nodes.push({
        id: stopId,
        shape: "stop",
        cls: "fc-stop",
        x: stopX,
        y: stopY,
        width: stopW,
        height: 30,
        lines: [decision.stopText],
        step,
      });
      edges.push({
        id: `e-${id}-stop`,
        x1: node.x + node.width,
        y1: node.y + node.height / 2,
        x2: stopX,
        y2: node.y + node.height / 2,
        branch: true,
        edgeKind: decision.stopLabel === "yes" ? "yes" : "no",
        label: decision.stopLabel,
      });
      maxHalfW = Math.max(maxHalfW, stopX + stopW - SPINE_X + 12);
    }

    if (prevBottomY !== undefined) {
      edges.push({
        id: `e-${prevId}-${id}`,
        x1: SPINE_X,
        y1: prevBottomY,
        x2: SPINE_X,
        y2: node.y,
        ...(prevContEdge !== undefined ? { label: prevContEdge.label, edgeKind: prevContEdge.kind } : {}),
      });
    } else {
      topY = node.y;
    }
    if (i === 0) firstId = id;
    prevBottomY = node.y + node.height;
    prevId = id;
    prevContEdge =
      decision !== undefined
        ? {
            label: decision.contLabel,
            kind: decision.contLabel === "yes" ? "yes" : decision.contLabel === "no" ? "no" : "normal",
          }
        : undefined;
    y = prevBottomY + GAP_Y;
  }

  return { topY, bottomY: prevBottomY ?? startY, firstId, lastId: prevId, maxHalfW };
}

/**
 * In Summary mode, drop folded prep/shared plumbing and pure DB reads, unwrap non-error helper calls onto the main
 * spine, and preserve `onError` branches so the flowchart shows writes, externals, stops, handoffs, and errors.
 */
function flattenForSummary(steps: readonly MapFlowStep[], keepReads: boolean): MapFlowStep[] {
  const out: MapFlowStep[] = [];
  for (const s of steps) {
    if (s.folded === true && (s.foldReason === "prep" || s.foldReason === "shared")) {
      continue;
    }
    if (!keepReads && s.kind === "db" && (s.op === "read" || s.op === undefined)) {
      continue;
    }
    if (s.kind === "call") {
      if (s.onError === true) {
        out.push(s);
        continue;
      }
      if (s.children !== undefined && s.children.length > 0) {
        out.push(...flattenForSummary(s.children, keepReads));
      }
      continue;
    }
    out.push(s);
  }
  return out;
}
