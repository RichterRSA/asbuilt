import type { MapFlowStep } from "./types.ts";

export type FlowShape =
  | "stadium"
  | "circle"
  | "diamond"
  | "cylinder"
  | "external"
  | "ui"
  | "subprocess"
  | "stop"
  | "box";

export type FlowChartNode = {
  id: string;
  shape: FlowShape;
  cls: string;
  x: number;
  y: number;
  width: number;
  height: number;
  lines: string[];
  sub?: string;
  step?: MapFlowStep;
  expandableId?: string;
};

export type FlowChartEdge = {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  branch?: boolean;
  edgeKind?: "normal" | "yes" | "no";
  label?: string;
};

export type FlowChartGroup = {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
  depth: number;
  collapsibleId?: string;
};

export type FlowChartLayout = {
  nodes: FlowChartNode[];
  edges: FlowChartEdge[];
  groups: FlowChartGroup[];
  width: number;
  height: number;
};

export type DecisionInfo = { question: string; contLabel: string; stopLabel: string; stopText: string };

export const SPINE_X = 280;

export function parseDecision(step: MapFlowStep): DecisionInfo {
  const httpMatch = /\bHTTP (4\d\d)\b/.exec(step.detail ?? "");
  const stopText = httpMatch?.[1] !== undefined ? `Stop (${httpMatch[1]})` : "Stop";
  const lbl = step.label;
  if (lbl.startsWith("Stop unless ")) {
    return { question: `${lbl.slice("Stop unless ".length)}?`, contLabel: "yes", stopLabel: "no", stopText };
  }
  if (lbl.startsWith("Require ")) {
    return { question: `${lbl.slice("Require ".length)}?`, contLabel: "yes", stopLabel: "no", stopText };
  }
  if (lbl.startsWith("Assert ")) {
    return { question: `${lbl.slice("Assert ".length)}?`, contLabel: "yes", stopLabel: "no", stopText };
  }
  if (lbl.startsWith("Stop if ")) {
    return { question: `${lbl.slice("Stop if ".length)}?`, contLabel: "no", stopLabel: "yes", stopText };
  }
  return { question: lbl, contLabel: "pass", stopLabel: "fail", stopText };
}

export function makeStepNode(
  id: string,
  step: MapFlowStep,
  y: number,
  flowValues: ReadonlySet<string>,
): { node: FlowChartNode; decision?: DecisionInfo } {
  if (step.folded === true) {
    const count = step.children?.length ?? 0;
    const parts: string[] = [];
    if (count > 0) parts.push(`+ ${count} ${count === 1 ? "step" : "steps"}`);
    if (step.sharedFlowCount !== undefined) parts.push(`shared · ${step.sharedFlowCount}`);
    else if (step.foldReason !== undefined) parts.push(step.foldReason);
    const lines = wrapText(step.label, 34, 3);
    const width = boxWidth(lines, 220, 390);
    const height = boxHeight(lines, parts.length > 0);
    return {
      node: {
        id,
        shape: "subprocess",
        cls: "fc-folded",
        x: SPINE_X - width / 2,
        y,
        width,
        height,
        lines,
        ...(parts.length > 0 ? { sub: parts.join(" · ") } : {}),
        step,
        ...(count > 0 ? { expandableId: id } : {}),
      },
    };
  }

  if (step.kind === "guard" || step.kind === "validate") {
    const decision = parseDecision(step);
    const lines = wrapText(decision.question, 28, 3);
    const maxLen = Math.max(...lines.map((l) => l.length), 8);
    const width = Math.min(440, Math.max(220, Math.ceil(maxLen * 9.8 + 70)));
    const height = Math.max(78, lines.length * 22 + 44);
    return {
      decision,
      node: {
        id,
        shape: "diamond",
        cls: step.kind === "guard" ? "fc-guard" : "fc-validate",
        x: SPINE_X - width / 2,
        y,
        width,
        height,
        lines,
        step,
      },
    };
  }

  if (step.kind === "db") {
    const opCls = step.op === "delete" ? "fc-db-delete" : step.op === "write" ? "fc-db-write" : "fc-db-read";
    const lines = wrapText(step.label, 34, 3);
    const sub = step.handlesErrors === true ? "handles errors" : undefined;
    const width = boxWidth(lines, 210, 390);
    const height = boxHeight(lines, sub !== undefined) + 8;
    return {
      node: {
        id,
        shape: "cylinder",
        cls: opCls,
        x: SPINE_X - width / 2,
        y,
        width,
        height,
        lines,
        ...(sub !== undefined ? { sub } : {}),
        step,
      },
    };
  }

  if (step.kind === "external") {
    const linked = step.target !== undefined && flowValues.has(step.target);
    const subParts: string[] = [];
    if (linked) {
      const targetSvc = step.detail !== undefined && !step.detail.includes(" ") ? step.detail : undefined;
      subParts.push(targetSvc !== undefined ? `continues in ${targetSvc} →` : "cross-repo →");
    }
    if (step.handlesErrors === true) subParts.push("handles errors");
    const sub = subParts.length > 0 ? subParts.join(" · ") : undefined;
    const lines = wrapText(step.label, 34, 3);
    const width = boxWidth(lines, sub !== undefined ? 260 : 220, 390);
    const height = boxHeight(lines, sub !== undefined);
    return {
      node: {
        id,
        shape: "external",
        cls: linked ? "fc-external fc-handoff" : "fc-external",
        x: SPINE_X - width / 2,
        y,
        width,
        height,
        lines,
        ...(sub !== undefined ? { sub } : {}),
        step,
      },
    };
  }

  if (step.kind === "ui") {
    const lines = wrapText(step.label, 32, 3);
    const width = boxWidth(lines, 210, 390) + 18;
    const height = boxHeight(lines, false);
    return { node: { id, shape: "ui", cls: "fc-ui", x: SPINE_X - width / 2, y, width, height, lines, step } };
  }

  const lines = wrapText(step.label, 34, 3);
  const width = boxWidth(lines, 210, 390);
  const height = boxHeight(lines, false);
  return { node: { id, shape: "box", cls: "", x: SPINE_X - width / 2, y, width, height, lines, step } };
}

export function boxWidth(lines: readonly string[], minW: number, maxW: number): number {
  const maxLen = Math.max(...lines.map((l) => l.length), 8);
  return Math.min(maxW, Math.max(minW, Math.ceil(maxLen * 7.2 + 44)));
}

export function boxHeight(lines: readonly string[], hasSub: boolean): number {
  return Math.max(46, lines.length * 16 + (hasSub ? 18 : 0) + 20);
}

export function wrapText(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let cur = "";
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === undefined) continue;
    if (cur.length === 0) {
      cur = w;
    } else if (cur.length + 1 + w.length <= maxChars) {
      cur += ` ${w}`;
    } else if (lines.length < maxLines - 1) {
      lines.push(cur);
      cur = w;
    } else {
      cur += ` ${words.slice(i).join(" ")}`;
      break;
    }
  }
  if (cur.length > 0 && lines.length < maxLines) lines.push(cur);
  const last = lines[lines.length - 1];
  if (last !== undefined && last.length > maxChars) {
    lines[lines.length - 1] = `${last.slice(0, maxChars - 1)}…`;
  }
  return lines.length > 0 ? lines : [text];
}
